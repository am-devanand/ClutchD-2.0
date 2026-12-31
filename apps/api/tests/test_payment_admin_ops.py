"""Tests for M4 hardened refund attestation & IST settlement-date reconciliation."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.models import AuditLog, Booking, OutboxEvent, Payment, RoleAssignment, User, Vehicle
from app.services.auth import issue_session
from app.services.payments import TOPIC_REFUND_REQUIRED
from tests.conftest import auth_header


async def _admin_headers(db_session) -> dict[str, str]:
    admin = User(
        email=f"pay-admin-{uuid.uuid4().hex[:6]}@clutchd.test",
        full_name="Pay Admin",
        password_hash=hash_password("StrongPassword!123"),
        is_active=True,
        mfa_enabled=True,
    )
    admin.roles.append(RoleAssignment(role="admin"))
    db_session.add(admin)
    await db_session.flush()
    access, _refresh, _csrf, _ttl = await issue_session(
        db_session,
        admin,
        user_agent="pytest",
        ip_address="127.0.0.1",
        mfa_verified=True,
    )
    await db_session.commit()
    return auth_header(access)


async def _make_booking(db_session) -> Booking:
    user = User(
        email=f"pay-cust-{uuid.uuid4().hex[:6]}@clutchd.test",
        full_name="Pay Customer",
        password_hash=hash_password("StrongPassword!123"),
        is_active=True,
    )
    db_session.add(user)
    await db_session.flush()
    vehicle = Vehicle(
        owner_user_id=user.id,
        make="Hyundai",
        model="i20",
        plate_normalized=f"TN37AA{uuid.uuid4().int % 9000 + 1000}",
    )
    db_session.add(vehicle)
    await db_session.flush()
    booking = Booking(
        customer_id=user.id,
        vehicle_id=vehicle.id,
        status="completed",
        issue_tag="engine",
        location_lat=11.0168,
        location_lon=76.9558,
        total_paise=150_000,
    )
    db_session.add(booking)
    await db_session.flush()
    return booking


@pytest.mark.asyncio
async def test_admin_refund_attestation_uniqueness_and_audit(app_client, db_session) -> None:
    admin_headers = await _admin_headers(db_session)
    b1 = await _make_booking(db_session)
    b2 = await _make_booking(db_session)
    b3 = await _make_booking(db_session)

    captured = Payment(
        booking_id=b1.id,
        method="razorpay",
        status="captured",
        amount_paise=150_000,
        currency="INR",
        idempotency_key=f"ref-cap-{uuid.uuid4().hex[:8]}",
    )
    captured_two = Payment(
        booking_id=b2.id,
        method="razorpay",
        status="captured",
        amount_paise=150_000,
        currency="INR",
        idempotency_key=f"ref-cap2-{uuid.uuid4().hex[:8]}",
    )
    pending = Payment(
        booking_id=b3.id,
        method="razorpay",
        status="pending",
        amount_paise=150_000,
        currency="INR",
        idempotency_key=f"ref-pen-{uuid.uuid4().hex[:8]}",
    )
    db_session.add_all([captured, captured_two, pending])
    await db_session.commit()

    # Pending payment cannot be refunded.
    bad = await app_client.post(
        f"/api/v1/admin/payments/{pending.id}/refund",
        json={"reason": "Customer asked"},
        headers=admin_headers,
    )
    assert bad.status_code == 409
    assert bad.json()["error"]["code"] == "invalid_payment_state"

    # Without refund_reference -> queues refund_pending + deduplicated outbox event.
    req = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={"reason": "Duplicate charge reported"},
        headers=admin_headers,
    )
    assert req.status_code == 200, req.text
    assert req.json()["status"] == "refund_pending"
    assert req.json()["outcome"] == "refund_pending"
    assert req.json()["manual_reconciliation_required"] is True

    idem = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={"reason": "Duplicate charge reported"},
        headers=admin_headers,
    )
    assert idem.status_code == 200
    assert idem.json()["outcome"] == "already_refund_pending"

    outbox_rows = list(
        (
            await db_session.execute(
                select(OutboxEvent).where(
                    OutboxEvent.topic == TOPIC_REFUND_REQUIRED,
                    OutboxEvent.dedupe_key == f"refund_req:{captured.id}",
                )
            )
        ).scalars()
    )
    assert len(outbox_rows) == 1

    # Arbitrary refund_reference WITHOUT attestation_confirmed -> rejected (422).
    unconfirmed = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={
            "reason": "Manual bank transfer",
            "refund_reference": "rfnd_TEST123456",
            "attestation_confirmed": False,
        },
        headers=admin_headers,
    )
    assert unconfirmed.status_code == 422
    assert unconfirmed.json()["error"]["code"] == "refund_attestation_required"

    # With explicit manual attestation -> records refunded as manual_attestation.
    done = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={
            "reason": "Verified refund in Razorpay dashboard",
            "refund_reference": "  rfnd_TEST123456  ",
            "attestation_confirmed": True,
        },
        headers=admin_headers,
    )
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["status"] == "refunded"
    assert body["outcome"] == "refund_manually_attested"
    assert body["refund_source"] == "manual_attestation"
    assert body["refund_reference"] == "rfnd_TEST123456"
    assert body["manual_reconciliation_required"] is False
    assert body["refunded_at"] is not None

    # Same normalized reference on a second payment -> rejected (409).
    dup = await app_client.post(
        f"/api/v1/admin/payments/{captured_two.id}/refund",
        json={
            "reason": "Trying to reuse ref",
            "refund_reference": "RFND_test123456",
            "attestation_confirmed": True,
        },
        headers=admin_headers,
    )
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "duplicate_refund_reference"

    audits = list(
        (
            await db_session.execute(
                select(AuditLog).where(
                    AuditLog.entity_type == "payment",
                    AuditLog.entity_id == str(captured.id),
                )
            )
        ).scalars()
    )
    assert {a.action for a in audits} == {
        "payment.refund_requested",
        "payment.refund_manually_attested",
    }


@pytest.mark.asyncio
async def test_daily_payment_summary_uses_settlement_and_refund_dates(
    app_client, db_session
) -> None:
    admin_headers = await _admin_headers(db_session)
    b1 = await _make_booking(db_session)
    b2 = await _make_booking(db_session)
    b3 = await _make_booking(db_session)
    b4 = await _make_booking(db_session)

    # Created on 2026-12-30 IST, but CAPTURED on 2026-12-31 01:30 IST -> belongs in 2026-12-31.
    p_captured_today = Payment(
        booking_id=b1.id,
        method="razorpay",
        status="captured",
        amount_paise=200_000,
        gateway_amount_paise=200_000,
        currency="INR",
        idempotency_key=f"sum-1-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 30, 10, 0, tzinfo=UTC),
        captured_at=datetime(2026, 12, 30, 20, 0, tzinfo=UTC),
    )
    # Created & captured on 2026-12-31 IST with gateway mismatch.
    p_mismatch = Payment(
        booking_id=b2.id,
        method="cash",
        status="captured",
        amount_paise=100_000,
        gateway_amount_paise=95_000,
        manual_reconciliation_required=True,
        currency="INR",
        idempotency_key=f"sum-2-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 31, 4, 0, tzinfo=UTC),
        captured_at=datetime(2026, 12, 31, 5, 0, tzinfo=UTC),
    )
    # Created on 2026-12-29, REFUNDED on 2026-12-31 IST -> belongs in 2026-12-31 refunded.
    p_refunded_today = Payment(
        booking_id=b3.id,
        method="razorpay",
        status="refunded",
        amount_paise=80_000,
        currency="INR",
        idempotency_key=f"sum-3-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 29, 10, 0, tzinfo=UTC),
        captured_at=datetime(2026, 12, 29, 11, 0, tzinfo=UTC),
        refunded_at=datetime(2026, 12, 31, 2, 0, tzinfo=UTC),
    )
    # Created & captured on 2026-12-30 IST -> excluded from 2026-12-31.
    p_prev_day = Payment(
        booking_id=b4.id,
        method="qr",
        status="captured",
        amount_paise=50_000,
        currency="INR",
        idempotency_key=f"sum-4-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 30, 10, 0, tzinfo=UTC),
        captured_at=datetime(2026, 12, 30, 10, 30, tzinfo=UTC),
    )
    db_session.add_all([p_captured_today, p_mismatch, p_refunded_today, p_prev_day])
    await db_session.commit()

    res = await app_client.get(
        "/api/v1/admin/payments/daily-summary?date=2026-12-31",
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["date"] == "2026-12-31"
    assert body["timezone"] == "Asia/Kolkata"
    assert body["aggregation_semantics"] == {
        "captured": "captured_at",
        "refunded": "refunded_at",
        "other_statuses": "created_at",
    }
    assert body["total_payments"] == 3
    assert body["by_status"]["captured"] == {"count": 2, "amount_paise": 300_000}
    assert body["by_status"]["refunded"] == {"count": 1, "amount_paise": 80_000}
    assert body["by_method_captured"] == {
        "razorpay": {"count": 1, "amount_paise": 200_000},
        "cash": {"count": 1, "amount_paise": 100_000},
    }
    assert body["manual_reconciliation_count"] == 1
    assert body["gateway_amount_mismatch_count"] == 1
    assert body["captured_without_timestamp_count"] == 0
