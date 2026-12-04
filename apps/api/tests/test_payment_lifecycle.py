"""Freebuff remediation: payment intent lifecycle, QR settlement, KYC and
server-derived invoice capability.

These run against SQLite through the ASGI app. True concurrent races remain in
``test_payments_postgres_concurrency.py`` because SQLite serialises writers.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select

from app.models import (
    AuditLog,
    OutboxEvent,
    Provider,
    ProviderKYCDocument,
    ProviderMember,
    User,
)
from tests.conftest import auth_header, register
from tests.test_booking_flow import onboard_provider
from tests.test_payment_integrity import (
    _clone_payment_pending_booking,
    _count_outbox,
    _install_webhook_secret,
    _payment,
    _payment_status,
    _webhook_body,
    _webhook_headers,
    payment_ready_booking,
)


async def _create_intent(app_client, ctx: dict, method: str):
    return await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": method},
        headers=auth_header(ctx["customer_token"]),
    )


async def _cancel(app_client, ctx: dict, payment_id: str):
    return await app_client.post(
        f"/api/v1/payments/{payment_id}/cancel",
        headers=auth_header(ctx["customer_token"]),
    )


# ── H2: abandoned intent lifecycle ─────────────────────────────────────────


@pytest.mark.asyncio
async def test_dismissed_razorpay_then_cash_after_cancel(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "dismisscash")
    razorpay = await _create_intent(app_client, ctx, "razorpay")
    assert razorpay.status_code == 201, razorpay.text
    payment_id = razorpay.json()["payment_id"]

    # Switching methods while the old intent is still active is rejected with a
    # clear conflict; it must be cancellable rather than a permanent lock.
    conflict = await _create_intent(app_client, ctx, "cash")
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"]["code"] == "payment_method_conflict"

    cancelled = await _cancel(app_client, ctx, payment_id)
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"

    cash = await _create_intent(app_client, ctx, "cash")
    assert cash.status_code == 201, cash.text
    assert cash.json()["method"] == "cash"
    assert cash.json()["payment_id"] != payment_id


@pytest.mark.asyncio
async def test_dismissed_razorpay_can_retry_razorpay(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "dismissretry")
    first = await _create_intent(app_client, ctx, "razorpay")
    assert first.status_code == 201, first.text
    first_id = first.json()["payment_id"]

    cancelled = await _cancel(app_client, ctx, first_id)
    assert cancelled.status_code == 200, cancelled.text

    second = await _create_intent(app_client, ctx, "razorpay")
    assert second.status_code == 201, second.text
    assert second.json()["payment_id"] != first_id
    assert second.json()["gateway_order_id"] != first.json()["gateway_order_id"]


@pytest.mark.asyncio
async def test_pending_intent_is_reused_after_reload(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "reloadreuse")
    first = await _create_intent(app_client, ctx, "razorpay")
    assert first.status_code == 201, first.text

    # A reload/resume issues another create call. The same active intent is
    # returned with the stored order/key/amount/currency, so the customer is
    # never stuck with an orphaned attempt and no second Razorpay order is
    # minted just to resume.
    resumed = await _create_intent(app_client, ctx, "razorpay")
    assert resumed.status_code == 201, resumed.text
    first_body = first.json()
    resumed_body = resumed.json()
    assert resumed_body["payment_id"] == first_body["payment_id"]
    assert resumed_body["gateway_order_id"] == first_body["gateway_order_id"]
    assert resumed_body["razorpay_key_id"] == first_body["razorpay_key_id"]
    assert resumed_body["amount_paise"] == first_body["amount_paise"]
    assert resumed_body["amount_paise"] == ctx["total_paise"]
    assert resumed_body["currency"] == first_body["currency"] == "INR"


@pytest.mark.asyncio
async def test_repeated_cancellation_is_idempotent(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelrepeat")
    created = await _create_intent(app_client, ctx, "cash")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    first = await _cancel(app_client, ctx, payment_id)
    second = await _cancel(app_client, ctx, payment_id)
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert second.json()["status"] == "cancelled"

    await db_session.rollback()
    audits = (
        await db_session.execute(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action == "payment.cancelled_by_customer")
        )
    ).scalar()
    assert audits == 1


@pytest.mark.asyncio
async def test_only_the_customer_can_cancel(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelauth")
    created = await _create_intent(app_client, ctx, "cash")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    provider_attempt = await app_client.post(
        f"/api/v1/payments/{payment_id}/cancel",
        headers=auth_header(ctx["provider_token"]),
    )
    assert provider_attempt.status_code == 403, provider_attempt.text

    admin_attempt = await app_client.post(
        f"/api/v1/payments/{payment_id}/cancel",
        headers=auth_header(ctx["admin_token"]),
    )
    assert admin_attempt.status_code == 403, admin_attempt.text
    assert await _payment_status(db_session, payment_id) == "created"


@pytest.mark.asyncio
async def test_captured_payment_cannot_be_cancelled(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelcaptured")
    created = await _create_intent(app_client, ctx, "cash")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "captured"

    cancelled = await _cancel(app_client, ctx, payment_id)
    assert cancelled.status_code == 409, cancelled.text
    assert cancelled.json()["error"]["code"] == "already_paid"
    assert await _payment_status(db_session, payment_id) == "captured"


@pytest.mark.asyncio
async def test_cancel_after_booking_cancellation_is_idempotent(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelbooking")
    created = await _create_intent(app_client, ctx, "cash")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    cancelled_booking = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled_booking.status_code == 200, cancelled_booking.text
    assert await _payment_status(db_session, payment_id) == "cancelled"

    repeated = await _cancel(app_client, ctx, payment_id)
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_late_webhook_after_intent_cancel_queues_refund(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "lateintent")
    created = await _create_intent(app_client, ctx, "razorpay")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    cancelled = await _cancel(app_client, ctx, payment_id)
    assert cancelled.status_code == 200, cancelled.text

    body = _webhook_body(order_id, "pay_late_after_intent_cancel", ctx["total_paise"])
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_late_intent_cancel"),
    )
    assert response.status_code == 200, response.text

    payment = await _payment(db_session, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_payment_id == "pay_late_after_intent_cancel"
    assert payment.manual_reconciliation_required is False
    assert await _count_outbox(db_session, "payment.refund_required") == 1

    # The late charge must not complete the booking.
    booking = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    assert booking.json()["status"] == "payment_pending"


# ── H1: admin QR settlement ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_qr_confirmation_requires_verified_amount_and_reference(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "qrverify")
    created = await _create_intent(app_client, ctx, "qr")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    wrong_amount = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"] + 1, "upi_reference": "UTR-999"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert wrong_amount.status_code == 400, wrong_amount.text
    assert wrong_amount.json()["error"]["code"] == "amount_mismatch"
    assert await _payment_status(db_session, payment_id) == "created"

    short_reference = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "x"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert short_reference.status_code == 422, short_reference.text

    non_admin = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "UTR-999"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert non_admin.status_code == 403, non_admin.text

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "UTR-999"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "captured"
    assert confirmed.json()["manual_reference"] == "UTR-999"

    payment = await _payment(db_session, payment_id)
    assert payment.manual_reference == "UTR-999"
    audit = await db_session.scalar(
        select(AuditLog).where(AuditLog.action == "payment.qr_confirmed")
    )
    assert audit is not None
    assert audit.payload["manual_reference"] == "UTR-999"


@pytest.mark.asyncio
async def test_qr_confirmation_is_idempotent_only_for_the_same_reference(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "qridem")
    created = await _create_intent(app_client, ctx, "qr")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    body = {"amount_paise": ctx["total_paise"], "upi_reference": "UTR-IDEM-1"}

    first = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json=body,
        headers=auth_header(ctx["admin_token"]),
    )
    replay = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json=body,
        headers=auth_header(ctx["admin_token"]),
    )
    assert first.status_code == 200, first.text
    assert replay.status_code == 200, replay.text

    different = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "UTR-IDEM-2"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert different.status_code == 409, different.text
    assert different.json()["error"]["code"] == "already_paid"

    payment = await _payment(db_session, payment_id)
    assert payment.status == "captured"
    assert payment.manual_reference == "UTR-IDEM-1"
    assert (
        await _count_outbox(db_session, "payment.manual_settlement_conflict") == 1
    )


@pytest.mark.asyncio
async def test_qr_pending_admin_queue_lists_only_active_qr_intents(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "qrqueue")
    created = await _create_intent(app_client, ctx, "qr")
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    queue = await app_client.get(
        "/api/v1/admin/payments/qr-pending",
        headers=auth_header(ctx["admin_token"]),
    )
    assert queue.status_code == 200, queue.text
    ids = {row["id"] for row in queue.json()}
    assert payment_id in ids
    row = next(item for item in queue.json() if item["id"] == payment_id)
    assert row["amount_paise"] == ctx["total_paise"]
    assert row["booking_total_paise"] == ctx["total_paise"]

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "UTR-QUEUE"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert confirmed.status_code == 200, confirmed.text

    after = await app_client.get(
        "/api/v1/admin/payments/qr-pending",
        headers=auth_header(ctx["admin_token"]),
    )
    assert payment_id not in {row["id"] for row in after.json()}


# ── M2: client-supplied file_key cannot become evidence ────────────────────


@pytest.mark.asyncio
async def test_client_file_key_is_never_persisted(app_client, db_session) -> None:
    owner = await register(app_client, email="kycfilekey@example.com")
    provider = await onboard_provider(app_client, db_session, owner["access_token"])

    # Re-submit a new document with an arbitrary object key. The field is not
    # part of the accepted schema and must not reach the database.
    submitted = await app_client.post(
        f"/api/v1/providers/{provider['id']}/kyc",
        json={
            "document_type": "driving_licence",
            "identifier_masked": "XXXX-9999",
            "file_key": "customer-controlled/evil.pdf",
        },
        headers=auth_header(provider["token"]),
    )
    assert submitted.status_code == 201, submitted.text

    await db_session.rollback()
    document = await db_session.get(
        ProviderKYCDocument, uuid.UUID(submitted.json()["id"])
    )
    assert document is not None
    assert document.file_key is None
    assert document.identifier_masked == "XXXX-9999"

    admin_list = await app_client.get(
        "/api/v1/admin/kyc?status=pending",
        headers=auth_header(provider["admin_token"]),
    )
    assert admin_list.status_code == 200, admin_list.text
    for row in admin_list.json():
        assert "file_key" not in row


# ── M3: server-derived invoice capability ──────────────────────────────────


@pytest.mark.asyncio
async def test_booking_detail_exposes_server_derived_invoice_capability(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "invoicecap")

    owner_view = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["provider_token"]),
    )
    assert owner_view.status_code == 200, owner_view.text
    assert owner_view.json()["can_invoice"] is True
    assert (
        owner_view.json()["provider_owner_user_id"]
        == ctx["provider_owner_user_id"]
    )

    member = await register(app_client, email="invoice-member@example.com")
    await db_session.rollback()
    provider = await db_session.get(Provider, uuid.UUID(ctx["provider_id"]))
    member_user = await db_session.scalar(
        select(User).where(User.email == "invoice-member@example.com")
    )
    assert provider is not None and member_user is not None
    db_session.add(
        ProviderMember(provider_id=provider.id, user_id=member_user.id)
    )
    await db_session.commit()

    member_view = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(member["access_token"]),
    )
    assert member_view.status_code == 200, member_view.text
    assert member_view.json()["can_invoice"] is False
    assert (
        member_view.json()["provider_owner_user_id"]
        == ctx["provider_owner_user_id"]
    )

    # The capability is authoritative: a member still cannot finalize.
    finalize = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/finalize",
        json={"service_paise": 50_000},
        headers=auth_header(member["access_token"]),
    )
    assert finalize.status_code == 403, finalize.text


# ── duplicate normalized UPI reference across bookings ─────────────────────


async def _qr_intent(app_client, customer_token: str, booking_id: str) -> str:
    created = await app_client.post(
        f"/api/v1/payments/bookings/{booking_id}",
        json={"method": "qr"},
        headers=auth_header(customer_token),
    )
    assert created.status_code == 201, created.text
    return created.json()["payment_id"]


@pytest.mark.asyncio
async def test_same_upi_reference_cannot_settle_two_bookings(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "refdup")
    first_id = await _qr_intent(
        app_client, ctx["customer_token"], ctx["booking_id"]
    )
    second_booking = await _clone_payment_pending_booking(
        db_session, ctx["booking_id"]
    )
    second_id = await _qr_intent(app_client, ctx["customer_token"], str(second_booking))

    first = await app_client.post(
        f"/api/v1/payments/{first_id}/confirm-qr",
        json={
            "amount_paise": ctx["total_paise"],
            "upi_reference": "UPI  ABC123",
        },
        headers=auth_header(ctx["admin_token"]),
    )
    assert first.status_code == 200, first.text

    # Same real transfer, different casing/whitespace: still the same
    # reference, so it cannot settle the second booking.
    second = await app_client.post(
        f"/api/v1/payments/{second_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "upi abc123"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert second.status_code == 409, second.text
    assert second.json()["error"]["code"] == "manual_reference_conflict"

    assert await _payment_status(db_session, first_id) == "captured"
    assert await _payment_status(db_session, second_id) == "created"

    first_payment = await _payment(db_session, first_id)
    assert first_payment.manual_reference == "UPI  ABC123"
    second_payment = await _payment(db_session, second_id)
    assert second_payment.manual_reference is None

    conflicts = await _count_outbox(
        db_session, "payment.manual_settlement_conflict"
    )
    assert conflicts == 1
    await db_session.rollback()
    conflict = await db_session.scalar(
        select(OutboxEvent).where(
            OutboxEvent.topic == "payment.manual_settlement_conflict"
        )
    )
    assert conflict is not None
    assert conflict.payload["reason"] == "duplicate_manual_reference"
    assert conflict.payload["attempted_reference"] == "upi abc123"


@pytest.mark.asyncio
async def test_same_reference_replay_is_idempotent_despite_case(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "refreplay")
    payment_id = await _qr_intent(
        app_client, ctx["customer_token"], ctx["booking_id"]
    )

    first = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "UTR-Mixed-Case"},
        headers=auth_header(ctx["admin_token"]),
    )
    replay = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={"amount_paise": ctx["total_paise"], "upi_reference": "utr-mixed-case"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert first.status_code == 200, first.text
    assert replay.status_code == 200, replay.text
    assert replay.json()["manual_reference"] == "UTR-Mixed-Case"

    payment = await _payment(db_session, payment_id)
    assert payment.manual_reference == "UTR-Mixed-Case"
    assert payment.manual_reference_normalized == "utr-mixed-case"
    assert await _count_outbox(db_session, "payment.manual_settlement_conflict") == 0
