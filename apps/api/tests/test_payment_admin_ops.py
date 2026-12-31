"""Tests for M4 admin refund workflow & IST daily settlement reconciliation summary."""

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
async def test_admin_refund_workflow_and_audit(app_client, db_session) -> None:
    admin_headers = await _admin_headers(db_session)
    b1 = await _make_booking(db_session)
    b2 = await _make_booking(db_session)

    captured = Payment(
        booking_id=b1.id,
        method="razorpay",
        status="captured",
        amount_paise=150_000,
        currency="INR",
        idempotency_key=f"ref-cap-{uuid.uuid4().hex[:8]}",
    )
    pending = Payment(
        booking_id=b2.id,
        method="razorpay",
        status="pending",
        amount_paise=150_000,
        currency="INR",
        idempotency_key=f"ref-pen-{uuid.uuid4().hex[:8]}",
    )
    db_session.add_all([captured, pending])
    await db_session.commit()

    # Pending payment cannot be refunded.
    bad = await app_client.post(
        f"/api/v1/admin/payments/{pending.id}/refund",
        json={"reason": "Customer asked"},
        headers=admin_headers,
    )
    assert bad.status_code == 409
    assert bad.json()["error"]["code"] == "invalid_payment_state"

    # Without gateway_refund_id -> queues refund_pending + outbox instruction.
    req = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={"reason": "Duplicate charge reported"},
        headers=admin_headers,
    )
    assert req.status_code == 200, req.text
    assert req.json()["status"] == "refund_pending"
    assert req.json()["outcome"] == "refund_pending"
    assert req.json()["manual_reconciliation_required"] is True

    # Calling again without reference is idempotent.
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

    # With actual gateway_refund_id -> records refunded and audits.
    done = await app_client.post(
        f"/api/v1/admin/payments/{captured.id}/refund",
        json={
            "reason": "Refund settled in Razorpay dashboard",
            "gateway_refund_id": "rfnd_TEST123456",
        },
        headers=admin_headers,
    )
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "refunded"
    assert done.json()["outcome"] == "refunded"
    assert done.json()["manual_reconciliation_required"] is False
    assert done.json()["refunded_at"] is not None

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
        "payment.refund_recorded",
    }


@pytest.mark.asyncio
async def test_daily_payment_summary_ist_window(app_client, db_session) -> None:
    admin_headers = await _admin_headers(db_session)
    b1 = await _make_booking(db_session)
    b2 = await _make_booking(db_session)
    b3 = await _make_booking(db_session)

    # 2026-12-30 20:00 UTC == 2026-12-31 01:30 IST (belongs to 2026-12-31 IST).
    p_in_ist = Payment(
        booking_id=b1.id,
        method="razorpay",
        status="captured",
        amount_paise=200_000,
        gateway_amount_paise=200_000,
        currency="INR",
        idempotency_key=f"sum-1-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 30, 20, 0, tzinfo=UTC),
    )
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
    )
    # 2026-12-30 10:00 UTC == 2026-12-30 15:30 IST (outside 2026-12-31 IST).
    p_prev_day = Payment(
        booking_id=b3.id,
        method="qr",
        status="captured",
        amount_paise=50_000,
        currency="INR",
        idempotency_key=f"sum-3-{uuid.uuid4().hex[:8]}",
        created_at=datetime(2026, 12, 30, 10, 0, tzinfo=UTC),
    )
    db_session.add_all([p_in_ist, p_mismatch, p_prev_day])
    await db_session.commit()

    res = await app_client.get(
        "/api/v1/admin/payments/daily-summary?date=2026-12-31",
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["date"] == "2026-12-31"
    assert body["timezone"] == "Asia/Kolkata"
    assert body["total_payments"] == 2
    assert body["by_status"]["captured"] == {"count": 2, "amount_paise": 300_000}
    assert body["by_method_captured"] == {
        "razorpay": {"count": 1, "amount_paise": 200_000},
        "cash": {"count": 1, "amount_paise": 100_000},
    }
    assert body["manual_reconciliation_count"] == 1
    assert body["gateway_amount_mismatch_count"] == 1
