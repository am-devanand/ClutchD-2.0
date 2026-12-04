"""Payment integrity behaviour over the ASGI app with SQLite.

These cover the sequential guarantees: intent reuse/conflicts, stale-invoice
capture rejection, cancellation invalidation, cash/QR settlement guards and
Razorpay webhook dedupe/reconciliation. True concurrency lives in
``test_payments_postgres_concurrency.py`` because SQLite serialises writes.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.config import get_settings
from app.models import (
    AuditLog,
    Booking,
    BookingEvent,
    OutboxEvent,
    Payment,
    PaymentWebhookEvent,
    Provider,
    User,
)
from app.services import payments as payment_service
from tests.conftest import auth_header, register
from tests.test_booking_flow import create_booking, create_vehicle, onboard_provider

WEBHOOK_SECRET = "test-razorpay-webhook-secret"


async def payment_ready_booking(app_client, db_session, prefix: str = "pay") -> dict:
    """Drive a booking to ``payment_pending`` with an invoice, returning tokens."""
    customer = await register(app_client, email=f"{prefix}-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    provider_user = await register(app_client, email=f"{prefix}-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )
    provider_headers = auth_header(provider["token"])

    await create_booking(app_client, customer_token, vehicle["id"])
    offers = await app_client.get("/api/v1/offers/mine", headers=provider_headers)
    offer_id = offers.json()[0]["id"]
    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept", headers=provider_headers
    )
    assert accepted.status_code == 200, accepted.text
    booking_id = accepted.json()["id"]

    for status in ("en_route", "in_progress"):
        moved = await app_client.post(
            f"/api/v1/bookings/{booking_id}/status",
            json={"status": status},
            headers=provider_headers,
        )
        assert moved.status_code == 200, moved.text

    quote = await app_client.post(
        f"/api/v1/bookings/{booking_id}/finalize",
        json={"service_paise": 100_000},
        headers=provider_headers,
    )
    assert quote.status_code == 200, quote.text
    return {
        "customer_token": customer_token,
        "provider_token": provider["token"],
        "admin_token": provider["admin_token"],
        "provider_id": provider["id"],
        "provider_owner_user_id": provider["owner_user_id"],
        "booking_id": booking_id,
        "total_paise": quote.json()["total_paise"],
    }


async def _payment_status(db_session, payment_id: str) -> str:
    await db_session.rollback()
    db_session.expire_all()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    return payment.status


async def _clone_payment_pending_booking(db_session, source_booking_id: str) -> uuid.UUID:
    """Create a second payment-ready booking for the same customer/vehicle.

    Used when a test needs two bookings without onboarding a second provider
    (which would try to create a second ``admin@example.com``).
    """
    await db_session.rollback()
    source = await db_session.get(Booking, uuid.UUID(str(source_booking_id)))
    assert source is not None
    clone = Booking(
        customer_id=source.customer_id,
        vehicle_id=source.vehicle_id,
        provider_id=source.provider_id,
        status="payment_pending",
        location_lat=source.location_lat,
        location_lon=source.location_lon,
        currency=source.currency,
        service_paise=source.service_paise,
        subtotal_paise=source.subtotal_paise,
        gst_rate_bp=source.gst_rate_bp,
        gst_paise=source.gst_paise,
        total_paise=source.total_paise,
    )
    db_session.add(clone)
    await db_session.commit()
    return clone.id


async def _count_outbox(db_session, topic: str) -> int:
    await db_session.rollback()
    return (
        await db_session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(OutboxEvent.topic == topic)
        )
    ) or 0


async def _count_events(db_session, event_id: str) -> int:
    await db_session.rollback()
    return (
        await db_session.scalar(
            select(func.count())
            .select_from(PaymentWebhookEvent)
            .where(PaymentWebhookEvent.event_id == event_id)
        )
    ) or 0


async def _outbox_payloads(db_session, topic: str) -> list[dict]:
    await db_session.rollback()
    rows = (
        await db_session.execute(
            select(OutboxEvent)
            .where(OutboxEvent.topic == topic)
            .order_by(OutboxEvent.created_at)
        )
    ).scalars()
    return [row.payload for row in rows]


async def _payment(db_session, payment_id: str) -> Payment:
    await db_session.rollback()
    db_session.expire_all()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    return payment


def _install_webhook_secret(monkeypatch) -> None:
    base = get_settings()
    stub = base.model_copy(update={"razorpay_webhook_secret": WEBHOOK_SECRET})
    monkeypatch.setattr(payment_service, "get_settings", lambda: stub)


def _webhook_body(
    order_id: str,
    gateway_payment_id: str,
    amount_paise: int,
    *,
    currency: str = "INR",
    event: str = "payment.captured",
) -> bytes:
    return json.dumps(
        {
            "event": event,
            "payload": {
                "payment": {
                    "entity": {
                        "order_id": order_id,
                        "id": gateway_payment_id,
                        "amount": amount_paise,
                        "currency": currency,
                    }
                }
            },
        }
    ).encode()


def _webhook_headers(body: bytes, event_id: str) -> dict[str, str]:
    signature = hmac.new(
        WEBHOOK_SECRET.encode(), body, hashlib.sha256
    ).hexdigest()
    return {
        "X-Razorpay-Signature": signature,
        "X-Razorpay-Event-Id": event_id,
        "Content-Type": "application/json",
    }


def test_webhook_signature_rejects_tampered_body(monkeypatch) -> None:
    _install_webhook_secret(monkeypatch)
    body = b'{"event":"payment.captured"}'
    good = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    assert payment_service.verify_webhook_signature(body, good)
    assert not payment_service.verify_webhook_signature(body, "0" * 64)
    assert not payment_service.verify_webhook_signature(body + b" ", good)


def test_webhook_signature_rejects_non_ascii_headers_without_raising(
    monkeypatch,
) -> None:
    _install_webhook_secret(monkeypatch)
    body = b'{"event":"payment.captured"}'
    # HMAC comparison on text requires ASCII; a non-ASCII header must be a
    # clean rejection, never a 500 from ``compare_digest``.
    assert not payment_service.verify_webhook_signature(body, "é" * 64)
    assert not payment_service.verify_webhook_signature(body, "签名")


@pytest.mark.asyncio
async def test_non_ascii_webhook_signature_header_is_a_clean_400(
    app_client, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    body = b'{"event":"payment.captured"}'
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers={
            "X-Razorpay-Signature": b"\xe9" * 64,
            "X-Razorpay-Event-Id": "evt_non_ascii_signature",
            "Content-Type": "application/json",
        },
    )
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "invalid_signature"


def test_idempotency_key_validation_is_ascii_and_bounded() -> None:
    assert payment_service.validate_idempotency_key(None) is None
    assert payment_service.validate_idempotency_key("abc-123") == "abc-123"
    for invalid in ("x" * 81, "", "bad\nkey", "café"):
        with pytest.raises(payment_service.ApiError) as raised:
            payment_service.validate_idempotency_key(invalid)
        assert raised.value.status_code == 422
        assert raised.value.code == "invalid_idempotency_key"


# ── intent integrity ───────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_repeated_intent_without_key_reuses_active_intent(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "reuse")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = auth_header(ctx["customer_token"])

    first = await app_client.post(url, json={"method": "cash"}, headers=headers)
    second = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["payment_id"] == second.json()["payment_id"]

    conflict = await app_client.post(url, json={"method": "qr"}, headers=headers)
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"]["code"] == "payment_method_conflict"

    await db_session.rollback()
    active = (
        await db_session.scalar(
            select(func.count())
            .select_from(Payment)
            .where(
                Payment.booking_id == uuid.UUID(ctx["booking_id"]),
                Payment.status.in_(("created", "pending", "captured")),
            )
        )
    )
    assert active == 1


@pytest.mark.asyncio
async def test_same_idempotency_key_returns_the_same_intent(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "samekey")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = {**auth_header(ctx["customer_token"]), "Idempotency-Key": "key-one"}

    first = await app_client.post(url, json={"method": "cash"}, headers=headers)
    second = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["payment_id"] == second.json()["payment_id"]

    # Reusing the key with a different method must conflict, not mint a payment.
    mismatch = await app_client.post(url, json={"method": "qr"}, headers=headers)
    assert mismatch.status_code == 409, mismatch.text
    assert mismatch.json()["error"]["code"] == "idempotency_conflict"


@pytest.mark.asyncio
async def test_idempotency_key_reused_for_a_different_invoice_conflicts(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "amount")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = {**auth_header(ctx["customer_token"]), "Idempotency-Key": "key-two"}

    created = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert created.status_code == 201, created.text

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    booking.total_paise += 500
    await db_session.commit()

    conflict = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"]["code"] == "idempotency_conflict"


@pytest.mark.asyncio
async def test_idempotency_key_cannot_be_reused_across_bookings(
    app_client, db_session
) -> None:
    first = await payment_ready_booking(app_client, db_session, "crossone")
    second_booking_id = await _clone_payment_pending_booking(
        db_session, first["booking_id"]
    )
    key = "shared-key"

    created = await app_client.post(
        f"/api/v1/payments/bookings/{first['booking_id']}",
        json={"method": "cash"},
        headers={**auth_header(first["customer_token"]), "Idempotency-Key": key},
    )
    assert created.status_code == 201, created.text

    conflict = await app_client.post(
        f"/api/v1/payments/bookings/{second_booking_id}",
        json={"method": "cash"},
        headers={**auth_header(first["customer_token"]), "Idempotency-Key": key},
    )
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"]["code"] == "idempotency_conflict"


@pytest.mark.asyncio
async def test_closed_attempt_key_is_rejected(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "closed")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = {**auth_header(ctx["customer_token"]), "Idempotency-Key": "key-closed"}

    created = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert created.status_code == 201, created.text

    await db_session.rollback()
    payment = await db_session.get(
        Payment, uuid.UUID(created.json()["payment_id"])
    )
    payment.status = "failed"
    payment.failure_reason = "provider_declined"
    await db_session.commit()

    retried = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert retried.status_code == 409, retried.text
    assert retried.json()["error"]["code"] == "idempotency_closed"


@pytest.mark.asyncio
async def test_stale_active_intent_is_refreshed_after_invoice_change(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "staleintent")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = auth_header(ctx["customer_token"])

    first = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert first.status_code == 201, first.text
    old_payment_id = first.json()["payment_id"]

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    booking.total_paise += 5_000
    await db_session.commit()

    second = await app_client.post(url, json={"method": "cash"}, headers=headers)
    assert second.status_code == 201, second.text
    assert second.json()["payment_id"] != old_payment_id
    assert second.json()["amount_paise"] == ctx["total_paise"] + 5_000

    old = await _payment(db_session, old_payment_id)
    assert old.status == "cancelled"
    assert old.failure_reason == "invoice_changed"


@pytest.mark.asyncio
async def test_oversized_idempotency_key_is_a_4xx(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "oversizekey")
    response = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers={
            **auth_header(ctx["customer_token"]),
            "Idempotency-Key": "x" * 81,
        },
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "invalid_idempotency_key"


@pytest.mark.asyncio
async def test_non_ascii_idempotency_key_is_a_4xx(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "nonasciikey")
    response = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers={
            **auth_header(ctx["customer_token"]),
            # httpx requires bytes for non-ASCII header values; Starlette
            # decodes them as latin-1, producing a non-ASCII str.
            "Idempotency-Key": b"caf\xe9",
        },
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "invalid_idempotency_key"


# ── capture integrity ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_capture_rejects_a_stale_invoice_amount(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "staleamount")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    booking.total_paise += 1
    await db_session.commit()

    captured = await app_client.post(
        f"/api/v1/payments/{payment_id}/capture",
        headers=auth_header(ctx["customer_token"]),
    )
    assert captured.status_code == 400, captured.text
    assert captured.json()["error"]["code"] == "amount_mismatch"
    assert await _payment_status(db_session, payment_id) == "failed"
    assert await _count_outbox(db_session, "payment.capture_rejected") == 1


@pytest.mark.asyncio
async def test_capture_rejects_a_currency_mismatch(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "currency")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    booking.currency = "USD"
    await db_session.commit()

    captured = await app_client.post(
        f"/api/v1/payments/{payment_id}/capture",
        headers=auth_header(ctx["customer_token"]),
    )
    assert captured.status_code == 400, captured.text
    assert captured.json()["error"]["code"] == "currency_mismatch"
    assert await _payment_status(db_session, payment_id) == "failed"


@pytest.mark.asyncio
async def test_repeated_capture_is_idempotent_and_completes_once(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "doublecapture")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    first = await app_client.post(
        f"/api/v1/payments/{payment_id}/capture",
        headers=auth_header(ctx["customer_token"]),
    )
    second = await app_client.post(
        f"/api/v1/payments/{payment_id}/capture",
        headers=auth_header(ctx["customer_token"]),
    )
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert second.json()["status"] == "captured"

    booking = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    assert booking.json()["status"] == "completed"
    assert await _count_outbox(db_session, "booking.completed") == 1


@pytest.mark.asyncio
async def test_cash_confirmation_is_attributed_to_the_provider(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cashaudit")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "captured"

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    provider = await db_session.get(Provider, booking.provider_id)
    audit = await db_session.scalar(
        select(AuditLog).where(AuditLog.action == "payment.cash_confirmed")
    )
    assert audit is not None
    assert audit.actor_user_id == provider.owner_user_id

    event = await db_session.scalar(
        select(BookingEvent).where(
            BookingEvent.booking_id == booking.id,
            BookingEvent.to_status == "completed",
        )
    )
    assert event is not None
    assert event.actor_user_id == provider.owner_user_id
    assert event.actor_role == "provider"


@pytest.mark.asyncio
async def test_admin_qr_confirmation_is_attributed_to_the_admin(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "qraudit")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "qr"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={
            "amount_paise": ctx["total_paise"],
            "upi_reference": "UTR-123456789",
        },
        headers=auth_header(ctx["admin_token"]),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["manual_reference"] == "UTR-123456789"

    await db_session.rollback()
    admin = await db_session.scalar(
        select(User).where(User.email == "admin@example.com")
    )
    audit = await db_session.scalar(
        select(AuditLog).where(AuditLog.action == "payment.qr_confirmed")
    )
    assert audit is not None
    assert audit.actor_user_id == admin.id


# ── cancellation integrity ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cancellation_invalidates_open_intents(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelintent")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"
    assert await _payment_status(db_session, payment_id) == "cancelled"


@pytest.mark.asyncio
async def test_cash_confirmation_after_cancellation_is_rejected(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelcash")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text

    cash = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert cash.status_code == 409, cash.text
    assert await _payment_status(db_session, payment_id) == "cancelled"


@pytest.mark.asyncio
async def test_qr_confirmation_after_cancellation_is_rejected(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "cancelqr")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "qr"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    assert created.json()["upi_uri"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text

    qr = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={
            "amount_paise": ctx["total_paise"],
            "upi_reference": "UTR-123456789",
        },
        headers=auth_header(ctx["admin_token"]),
    )
    assert qr.status_code == 409, qr.text
    assert await _payment_status(db_session, payment_id) == "cancelled"


# ── webhooks ───────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_duplicate_webhook_event_is_processed_once(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "webhookdup")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    order_id = created.json()["gateway_order_id"]
    assert order_id.startswith("fake_")

    body = _webhook_body(order_id, "pay_webhook_1", ctx["total_paise"])
    headers = _webhook_headers(body, "evt_duplicate")

    first = await app_client.post("/api/v1/payments/webhook", content=body, headers=headers)
    duplicate = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert first.status_code == 200, first.text
    assert duplicate.status_code == 200, duplicate.text

    listed = await app_client.get(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    assert listed.json()[0]["status"] == "captured"
    assert await _count_outbox(db_session, "booking.completed") == 1
    assert await _count_events(db_session, "evt_duplicate") == 1


@pytest.mark.asyncio
async def test_different_events_for_the_same_payment_stay_captured(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "webhooktwo")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    order_id = created.json()["gateway_order_id"]

    captured_body = _webhook_body(order_id, "pay_webhook_2", ctx["total_paise"])
    order_paid_body = _webhook_body(
        order_id, "pay_webhook_2", ctx["total_paise"], event="order.paid"
    )
    first = await app_client.post(
        "/api/v1/payments/webhook",
        content=captured_body,
        headers=_webhook_headers(captured_body, "evt_captured"),
    )
    second = await app_client.post(
        "/api/v1/payments/webhook",
        content=order_paid_body,
        headers=_webhook_headers(order_paid_body, "evt_order_paid"),
    )
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text

    listed = await app_client.get(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    statuses = [item["status"] for item in listed.json()]
    assert statuses == ["captured"]
    assert await _count_outbox(db_session, "booking.completed") == 1


@pytest.mark.asyncio
async def test_unknown_gateway_order_is_durably_retried(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    body = _webhook_body("order_does_not_exist", "pay_webhook_unknown", 5000)
    headers = _webhook_headers(body, "evt_unknown")

    response = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert response.status_code == 503, response.text
    assert await _count_events(db_session, "evt_unknown") == 1
    assert await _count_outbox(db_session, "payment.webhook_unmatched") == 1

    await db_session.rollback()
    event = await db_session.scalar(
        select(PaymentWebhookEvent).where(
            PaymentWebhookEvent.event_id == "evt_unknown"
        )
    )
    assert event is not None
    assert event.status == "pending"
    assert event.outcome == "unknown_order"


@pytest.mark.asyncio
async def test_malformed_signed_webhook_is_terminal_not_retried_forever(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    body = json.dumps(
        {
            "event": "payment.captured",
            "payload": {"payment": {"entity": {"order_id": "order_x"}}},
        }
    ).encode()
    headers = _webhook_headers(body, "evt_malformed")

    first = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    duplicate = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert first.status_code == 200, first.text
    assert duplicate.status_code == 200, duplicate.text

    await db_session.rollback()
    event = await db_session.scalar(
        select(PaymentWebhookEvent).where(
            PaymentWebhookEvent.event_id == "evt_malformed"
        )
    )
    assert event is not None
    assert event.status == "ignored"
    assert event.outcome == "malformed_payload"
    assert event.processed_at is not None
    assert await _count_outbox(db_session, "payment.webhook_malformed") == 1


@pytest.mark.asyncio
async def test_late_gateway_capture_after_cancellation_needs_refund(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "latecapture")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text

    body = _webhook_body(order_id, "pay_late", ctx["total_paise"])
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_late"),
    )
    assert response.status_code == 200, response.text

    assert await _payment_status(db_session, payment_id) == "refund_pending"
    assert await _count_outbox(db_session, "payment.refund_required") == 1
    booking = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    assert booking.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_gateway_amount_mismatch_persists_the_higher_collected_amount(
    app_client, db_session, monkeypatch
) -> None:
    """₹1,500 collected against a ₹1,180 invoice must refund ₹1,500, not ₹1,180."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "webhookamount")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]
    collected = 150_000
    assert collected > ctx["total_paise"]

    body = _webhook_body(order_id, "pay_wrong_amount", collected)
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_amount"),
    )
    assert response.status_code == 200, response.text

    payment = await _payment(db_session, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_amount_paise == collected
    assert payment.gateway_currency == "INR"
    assert payment.gateway_payment_id == "pay_wrong_amount"
    assert payment.manual_reconciliation_required is False

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 1
    payload = payloads[0]
    assert payload["amount_paise"] == collected
    assert payload["currency"] == "INR"
    assert payload["expected_amount_paise"] == ctx["total_paise"]
    assert payload["gateway_amount_paise"] == collected
    assert payload["gateway_currency"] == "INR"
    assert payload["amount_source"] == "gateway"
    assert payload["reason"] == "amount_mismatch"
    assert payload["refund_executed"] is False

    booking = await app_client.get(
        f"/api/v1/bookings/{ctx['booking_id']}",
        headers=auth_header(ctx["customer_token"]),
    )
    assert booking.json()["status"] == "payment_pending"


@pytest.mark.asyncio
async def test_gateway_amount_lower_than_invoice_uses_the_collected_amount(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "weblowamount")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]
    collected = ctx["total_paise"] - 10_000

    body = _webhook_body(order_id, "pay_low_amount", collected)
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_low_amount"),
    )
    assert response.status_code == 200, response.text

    payment = await _payment(db_session, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_amount_paise == collected

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 1
    assert payloads[0]["amount_paise"] == collected
    assert payloads[0]["expected_amount_paise"] == ctx["total_paise"]
    assert payloads[0]["amount_source"] == "gateway"


@pytest.mark.asyncio
async def test_gateway_currency_mismatch_preserves_the_gateway_currency(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "webcurrency")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    body = _webhook_body(
        order_id,
        "pay_wrong_currency",
        ctx["total_paise"],
        currency="USD",
    )
    response = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_currency"),
    )
    assert response.status_code == 200, response.text

    payment = await _payment(db_session, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_amount_paise == ctx["total_paise"]
    assert payment.gateway_currency == "USD"
    assert payment.currency == "INR"

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 1
    payload = payloads[0]
    assert payload["amount_paise"] == ctx["total_paise"]
    assert payload["currency"] == "USD"
    assert payload["expected_currency"] == "INR"
    assert payload["gateway_currency"] == "USD"
    assert payload["reason"] == "currency_mismatch"


@pytest.mark.asyncio
async def test_duplicate_gateway_payment_id_is_queued_for_refund(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    first = await payment_ready_booking(app_client, db_session, "gatewayone")
    second_booking_id = await _clone_payment_pending_booking(
        db_session, first["booking_id"]
    )

    first_intent = await app_client.post(
        f"/api/v1/payments/bookings/{first['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(first["customer_token"]),
    )
    second_intent = await app_client.post(
        f"/api/v1/payments/bookings/{second_booking_id}",
        json={"method": "razorpay"},
        headers=auth_header(first["customer_token"]),
    )
    assert first_intent.status_code == 201, first_intent.text
    assert second_intent.status_code == 201, second_intent.text

    shared_payment_id = "pay_reused_across_orders"
    first_body = _webhook_body(
        first_intent.json()["gateway_order_id"], shared_payment_id, first["total_paise"]
    )
    second_body = _webhook_body(
        second_intent.json()["gateway_order_id"],
        shared_payment_id,
        first["total_paise"],
    )
    first_response = await app_client.post(
        "/api/v1/payments/webhook",
        content=first_body,
        headers=_webhook_headers(first_body, "evt_gateway_one"),
    )
    second_response = await app_client.post(
        "/api/v1/payments/webhook",
        content=second_body,
        headers=_webhook_headers(second_body, "evt_gateway_two"),
    )
    assert first_response.status_code == 200, first_response.text
    assert second_response.status_code == 200, second_response.text

    assert (
        await _payment_status(db_session, second_intent.json()["payment_id"])
        == "refund_pending"
    )
    # A duplicate gateway identifier is a reconciliation problem, not proof of
    # a second collection, so it must not imply an automatic refund.
    assert await _count_outbox(db_session, "payment.refund_required") == 0
    payloads = await _outbox_payloads(db_session, "payment.reconciliation_required")
    assert len(payloads) == 1
    payload = payloads[0]
    assert payload["gateway_payment_id"] == shared_payment_id
    assert payload["conflicting_payment_id"] == first_intent.json()["payment_id"]
    assert payload["conflicting_booking_id"] == first["booking_id"]
    assert payload["manual_reconciliation_required"] is True
    assert payload["refund_executed"] is False

    retained = await _payment(db_session, first_intent.json()["payment_id"])
    assert retained.status == "captured"
    assert retained.gateway_payment_id == shared_payment_id


@pytest.mark.asyncio
async def test_second_gateway_charge_on_refund_pending_is_preserved(
    app_client, db_session, monkeypatch
) -> None:
    """A different charge on an already-refund-pending row must not be lost.

    The first ₹1,500 charge is recorded as refund-pending evidence. A later
    ₹1,600 charge for the same order is a genuinely separate collection, so it
    needs its own durable instruction while the original evidence stays intact.
    """
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "secondcharge")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    first_body = _webhook_body(order_id, "pay_FIRST", 150_000)
    first = await app_client.post(
        "/api/v1/payments/webhook",
        content=first_body,
        headers=_webhook_headers(first_body, "evt_first_charge"),
    )
    assert first.status_code == 200, first.text

    original = await _payment(db_session, payment_id)
    assert original.status == "refund_pending"
    original_gateway_captured_at = original.gateway_captured_at
    assert original_gateway_captured_at is not None
    assert original.gateway_payment_id == "pay_FIRST"
    assert original.gateway_amount_paise == 150_000

    second_body = _webhook_body(order_id, "pay_SECOND", 160_000)
    second = await app_client.post(
        "/api/v1/payments/webhook",
        content=second_body,
        headers=_webhook_headers(second_body, "evt_second_charge"),
    )
    assert second.status_code == 200, second.text

    retained = await _payment(db_session, payment_id)
    assert retained.status == "refund_pending"
    assert retained.gateway_payment_id == "pay_FIRST"
    assert retained.gateway_amount_paise == 150_000
    assert retained.gateway_currency == "INR"
    assert retained.gateway_captured_at == original_gateway_captured_at
    assert retained.amount_paise == ctx["total_paise"]
    assert retained.currency == "INR"

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 2, payloads
    by_charge = {payload["gateway_payment_id"]: payload for payload in payloads}
    assert set(by_charge) == {"pay_FIRST", "pay_SECOND"}
    assert by_charge["pay_FIRST"]["amount_paise"] == 150_000
    assert by_charge["pay_SECOND"]["amount_paise"] == 160_000
    assert by_charge["pay_SECOND"]["previous_gateway_payment_id"] == "pay_FIRST"
    assert by_charge["pay_SECOND"]["expected_amount_paise"] == ctx["total_paise"]
    assert by_charge["pay_SECOND"]["gateway_captured_at"] is not None
    assert by_charge["pay_SECOND"]["refund_executed"] is False


@pytest.mark.asyncio
async def test_captured_and_order_paid_for_one_charge_queue_one_refund(
    app_client, db_session, monkeypatch
) -> None:
    """Two webhook event types for one charge must yield one refund instruction."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "duperefund")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    # Simulate a booking already settled manually (cash/QR) whose payment row
    # still has a gateway order id that Razorpay later reports against.
    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(payment_id))
    payment.status = "captured"
    payment.gateway_order_id = "order_manual_settled"
    await db_session.commit()

    captured_body = _webhook_body("order_manual_settled", "pay_manual_extra", ctx["total_paise"])
    order_paid_body = _webhook_body(
        "order_manual_settled",
        "pay_manual_extra",
        ctx["total_paise"],
        event="order.paid",
    )
    first = await app_client.post(
        "/api/v1/payments/webhook",
        content=captured_body,
        headers=_webhook_headers(captured_body, "evt_manual_captured"),
    )
    second = await app_client.post(
        "/api/v1/payments/webhook",
        content=order_paid_body,
        headers=_webhook_headers(order_paid_body, "evt_manual_order_paid"),
    )
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 1, payloads
    assert payloads[0]["gateway_payment_id"] == "pay_manual_extra"

    retained = await _payment(db_session, payment_id)
    assert retained.status == "captured"
    assert retained.gateway_payment_id is None


@pytest.mark.asyncio
async def test_cash_conflict_after_gateway_settlement_keeps_audit_evidence(
    app_client, db_session, monkeypatch
) -> None:
    """Rejected manual cash collection must leave durable, attributed evidence."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cashconflict")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(payment_id))
    payment.gateway_order_id = "order_cash_conflict"
    await db_session.commit()

    body = _webhook_body("order_cash_conflict", "pay_cash_conflict", ctx["total_paise"])
    settled = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_cash_conflict"),
    )
    assert settled.status_code == 200, settled.text

    cash = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert cash.status_code == 409, cash.text
    assert cash.json()["error"]["code"] == "already_paid"

    retained = await _payment(db_session, payment_id)
    assert retained.status == "captured"
    assert retained.gateway_payment_id == "pay_cash_conflict"

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    provider = await db_session.get(Provider, booking.provider_id)
    provider_owner_id = provider.owner_user_id
    payloads = await _outbox_payloads(
        db_session, "payment.manual_settlement_conflict"
    )
    assert len(payloads) == 1, payloads
    payload = payloads[0]
    assert payload["booking_id"] == ctx["booking_id"]
    assert payload["payment_id"] == payment_id
    assert payload["actor_user_id"] == str(provider_owner_id)
    assert payload["actor_role"] == "provider"
    assert payload["reason"] == "already_settled_by_gateway"
    assert payload["gateway_payment_id"] == "pay_cash_conflict"

    await db_session.rollback()
    audit = await db_session.scalar(
        select(AuditLog).where(
            AuditLog.action == "payment.manual_settlement_conflict"
        )
    )
    assert audit is not None
    assert audit.actor_user_id == provider_owner_id
    assert audit.payload["payment_id"] == payment_id


async def _set_payment_reconciliation_status(
    db_session, payment_id: str, status: str
) -> None:
    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    payment.status = status
    payment.gateway_payment_id = "pay_original_charge"
    payment.gateway_order_id = "order_original_charge"
    payment.gateway_amount_paise = payment.amount_paise
    payment.gateway_currency = payment.currency
    await db_session.commit()


async def _manual_conflict_audits(db_session) -> list[AuditLog]:
    await db_session.rollback()
    rows = (
        await db_session.execute(
            select(AuditLog)
            .where(AuditLog.action == "payment.manual_settlement_conflict")
            .order_by(AuditLog.created_at)
        )
    ).scalars()
    return list(rows)


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["refund_pending", "refunded"])
async def test_manual_cash_against_refund_status_is_rejected_with_evidence(
    app_client, db_session, status
) -> None:
    """F: cash must never report success while the money is awaiting refund."""
    ctx = await payment_ready_booking(app_client, db_session, f"cashrefund{status}")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    await _set_payment_reconciliation_status(db_session, payment_id, status)

    await db_session.rollback()
    booking = await db_session.get(Booking, uuid.UUID(ctx["booking_id"]))
    provider = await db_session.get(Provider, booking.provider_id)
    provider_owner_id = provider.owner_user_id

    cash = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert cash.status_code == 409, cash.text
    assert cash.json()["error"]["code"] == "already_paid"

    # The original payment and its settlement evidence are untouched.
    retained = await _payment(db_session, payment_id)
    assert retained.status == status
    assert retained.gateway_payment_id == "pay_original_charge"
    assert retained.gateway_order_id == "order_original_charge"
    assert retained.gateway_amount_paise == ctx["total_paise"]

    payloads = await _outbox_payloads(db_session, "payment.manual_settlement_conflict")
    assert len(payloads) == 1, payloads
    payload = payloads[0]
    assert payload["booking_id"] == ctx["booking_id"]
    assert payload["payment_id"] == payment_id
    assert payload["actor_user_id"] == str(provider_owner_id)
    assert payload["actor_role"] == "provider"
    assert payload["reason"] == "payment_awaiting_refund"
    assert payload["gateway_payment_id"] == "pay_original_charge"
    assert payload["refund_executed"] is False

    audits = await _manual_conflict_audits(db_session)
    assert len(audits) == 1, audits
    assert audits[0].actor_user_id == provider_owner_id
    assert audits[0].payload["reason"] == "payment_awaiting_refund"

    # A retried request is still rejected but must not duplicate the evidence.
    retried = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert retried.status_code == 409, retried.text
    assert len(
        await _outbox_payloads(db_session, "payment.manual_settlement_conflict")
    ) == 1
    assert len(await _manual_conflict_audits(db_session)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["refund_pending", "refunded"])
async def test_admin_qr_against_refund_status_is_rejected_with_evidence(
    app_client, db_session, status
) -> None:
    """F: admin QR settlement cannot bypass the refund guard either."""
    ctx = await payment_ready_booking(app_client, db_session, f"qrrefund{status}")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "qr"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    await _set_payment_reconciliation_status(db_session, payment_id, status)

    await db_session.rollback()
    admin = await db_session.scalar(select(User).where(User.email == "admin@example.com"))
    admin_id = admin.id

    response = await app_client.post(
        f"/api/v1/payments/{payment_id}/confirm-qr",
        json={
            "amount_paise": ctx["total_paise"],
            "upi_reference": "UTR-123456789",
        },
        headers=auth_header(ctx["admin_token"]),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "already_paid"

    retained = await _payment(db_session, payment_id)
    assert retained.status == status
    assert retained.gateway_payment_id == "pay_original_charge"

    payloads = await _outbox_payloads(db_session, "payment.manual_settlement_conflict")
    assert len(payloads) == 1, payloads
    assert payloads[0]["reason"] == "payment_awaiting_refund"
    assert payloads[0]["actor_user_id"] == str(admin_id)
    assert payloads[0]["actor_role"] == "admin"
    assert payloads[0]["gateway_payment_id"] == "pay_original_charge"

    audits = await _manual_conflict_audits(db_session)
    assert len(audits) == 1
    assert audits[0].actor_user_id == admin_id


@pytest.mark.asyncio
async def test_same_gateway_charge_replay_on_refund_pending_is_idempotent(
    app_client, db_session, monkeypatch
) -> None:
    """F: a genuine replay of the same charge stays a successful no-op."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "refundreplay")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    collected = ctx["total_paise"] + 1_000
    captured = _webhook_body(order_id, "pay_replayed", collected)
    first = await app_client.post(
        "/api/v1/payments/webhook",
        content=captured,
        headers=_webhook_headers(captured, "evt_replay_captured"),
    )
    assert first.status_code == 200, first.text
    assert await _payment_status(db_session, payment_id) == "refund_pending"

    order_paid = _webhook_body(
        order_id, "pay_replayed", collected, event="order.paid"
    )
    replay = await app_client.post(
        "/api/v1/payments/webhook",
        content=order_paid,
        headers=_webhook_headers(order_paid, "evt_replay_order_paid"),
    )
    assert replay.status_code == 200, replay.text

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    assert len(payloads) == 1, payloads
    assert payloads[0]["gateway_payment_id"] == "pay_replayed"
    assert await _count_outbox(db_session, "payment.manual_settlement_conflict") == 0

    retained = await _payment(db_session, payment_id)
    assert retained.status == "refund_pending"
    assert retained.gateway_payment_id == "pay_replayed"
    assert retained.gateway_amount_paise == collected


@pytest.mark.asyncio
async def test_distinct_gateway_charge_on_refund_pending_is_still_separate(
    app_client, db_session, monkeypatch
) -> None:
    """F must not turn a real second charge into a manual-conflict-only event."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "refunddistinct")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    order_id = created.json()["gateway_order_id"]

    # The first charge does not match the invoice, so it lands in
    # ``refund_pending``; the second is a genuinely different gateway charge.
    first_body = _webhook_body(
        order_id, "pay_first_charge", ctx["total_paise"] + 1_000
    )
    first = await app_client.post(
        "/api/v1/payments/webhook",
        content=first_body,
        headers=_webhook_headers(first_body, "evt_first_charge"),
    )
    assert first.status_code == 200, first.text

    second_body = _webhook_body(order_id, "pay_second_charge", ctx["total_paise"])
    second = await app_client.post(
        "/api/v1/payments/webhook",
        content=second_body,
        headers=_webhook_headers(second_body, "evt_second_charge"),
    )
    assert second.status_code == 200, second.text

    payloads = await _outbox_payloads(db_session, "payment.refund_required")
    by_charge = {payload["gateway_payment_id"]: payload for payload in payloads}
    assert set(by_charge) == {"pay_first_charge", "pay_second_charge"}
    assert await _count_outbox(db_session, "payment.manual_settlement_conflict") == 0

    retained = await _payment(db_session, payment_id)
    assert retained.status == "refund_pending"
    assert retained.gateway_payment_id == "pay_first_charge"


# ── outbox dedupe hardening (H) ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_add_outbox_once_treats_only_the_dedupe_conflict_as_idempotent(
    db_session,
) -> None:
    """H: a duplicate dedupe key is idempotent and leaves the session usable."""
    payload = {"payment_id": str(uuid.uuid4()), "reason": "test"}
    dedupe_key = "payment.refund_required:charge:pay_h_once"

    assert (
        await payment_service._add_outbox_once(
            db_session,
            topic="payment.refund_required",
            payload=payload,
            dedupe_key=dedupe_key,
        )
        is True
    )
    await db_session.commit()

    assert (
        await payment_service._add_outbox_once(
            db_session,
            topic="payment.refund_required",
            payload=payload,
            dedupe_key=dedupe_key,
        )
        is False
    )
    # The duplicate path must not poison the transaction.
    assert (
        await db_session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(OutboxEvent.dedupe_key == dedupe_key)
        )
        == 1
    )
    await db_session.commit()


@pytest.mark.asyncio
async def test_add_outbox_once_reraises_unrelated_integrity_errors(db_session) -> None:
    """H: a NOT NULL violation is not a duplicate and must propagate."""
    with pytest.raises(IntegrityError):
        await payment_service._add_outbox_once(
            db_session,
            topic=None,  # topic is NOT NULL
            payload={"payment_id": str(uuid.uuid4())},
            dedupe_key="payment.refund_required:charge:pay_broken",
        )
    await db_session.rollback()


@pytest.mark.asyncio
async def test_add_outbox_once_keeps_distinct_charges_distinct(db_session) -> None:
    """H: different gateway charges still produce separate durable rows."""
    payload = {"payment_id": str(uuid.uuid4())}
    for charge in ("pay_a", "pay_b"):
        assert (
            await payment_service._add_outbox_once(
                db_session,
                topic="payment.refund_required",
                payload=payload,
                dedupe_key=f"payment.refund_required:charge:{charge}",
            )
            is True
        )
    await db_session.commit()

    count = await db_session.scalar(
        select(func.count()).select_from(OutboxEvent)
    )
    assert count == 2


@pytest.mark.asyncio
async def test_admin_reconciliation_queue_lists_flagged_payments(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "reconqueue")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(payment_id))
    payment.manual_reconciliation_required = True
    payment.failure_reason = "legacy_gateway_amount_unknown"
    await db_session.commit()

    forbidden = await app_client.get(
        "/api/v1/admin/payments/reconciliation",
        headers=auth_header(ctx["customer_token"]),
    )
    assert forbidden.status_code == 403, forbidden.text

    response = await app_client.get(
        "/api/v1/admin/payments/reconciliation",
        headers=auth_header(ctx["admin_token"]),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    listed = {item["id"] for item in body["payments"]}
    assert payment_id in listed
    assert isinstance(body["outbox"], list)


@pytest.mark.asyncio
async def test_admin_queue_shows_refund_instruction_on_a_captured_payment(
    app_client, db_session, monkeypatch
) -> None:
    """G: the admin queue is outbox-first, not limited to flagged payments."""
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "admincapturedrefund")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "cash"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    # Cash settles the booking, but the same payment row still carries a
    # gateway order id that Razorpay later reports an extra charge against.
    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(payment_id))
    payment.gateway_order_id = "order_after_cash"
    await db_session.commit()

    cash = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(ctx["provider_token"]),
    )
    assert cash.status_code == 200, cash.text

    body = _webhook_body("order_after_cash", "pay_after_cash", ctx["total_paise"])
    extra = await app_client.post(
        "/api/v1/payments/webhook",
        content=body,
        headers=_webhook_headers(body, "evt_after_cash"),
    )
    assert extra.status_code == 200, extra.text

    response = await app_client.get(
        "/api/v1/admin/payments/reconciliation",
        headers=auth_header(ctx["admin_token"]),
    )
    assert response.status_code == 200, response.text
    refunds = [
        item
        for item in response.json()["outbox"]
        if item["topic"] == "payment.refund_required"
    ]
    assert len(refunds) == 1, refunds
    assert refunds[0]["payload"]["payment_id"] == payment_id
    assert refunds[0]["payload"]["gateway_payment_id"] == "pay_after_cash"
    assert refunds[0]["dedupe_key"] == (
        "payment.refund_required:charge:pay_after_cash"
    )

    retained = await _payment(db_session, payment_id)
    assert retained.status == "captured"


# ── L-1: only live intents may be reused by an idempotency retry ───────────


@pytest.mark.parametrize(
    ("status", "reconciliation"),
    [
        ("captured", False),
        ("refund_pending", False),
        ("refunded", False),
        ("created", True),
    ],
)
@pytest.mark.asyncio
async def test_idempotency_retry_cannot_return_a_non_payable_intent(
    app_client, db_session, status: str, reconciliation: bool
) -> None:
    """A captured/refund/reconciliation attempt must never be replayed live."""
    ctx = await payment_ready_booking(app_client, db_session, f"l1{status}")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    key = f"l1-key-{status}-{int(reconciliation)}"
    headers = {**auth_header(ctx["customer_token"]), "Idempotency-Key": key}

    created = await app_client.post(url, json={"method": "razorpay"}, headers=headers)
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    original_order = created.json()["gateway_order_id"]
    assert original_order

    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    payment.status = status
    payment.manual_reconciliation_required = reconciliation
    await db_session.commit()

    retried = await app_client.post(url, json={"method": "razorpay"}, headers=headers)
    assert retried.status_code == 409, retried.text
    assert retried.json()["error"]["code"] == "already_paid"

    await db_session.rollback()
    count = await db_session.scalar(
        select(func.count())
        .select_from(Payment)
        .where(Payment.booking_id == uuid.UUID(str(ctx["booking_id"])))
    )
    assert count == 1, "an idempotency retry minted a second payment intent"

    stored = await _payment(db_session, payment_id)
    assert stored.gateway_order_id == original_order


@pytest.mark.asyncio
async def test_active_intent_is_still_reusable_by_its_key(app_client, db_session) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "l1active")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"
    headers = {**auth_header(ctx["customer_token"]), "Idempotency-Key": "l1-live"}

    first = await app_client.post(url, json={"method": "qr"}, headers=headers)
    second = await app_client.post(url, json={"method": "qr"}, headers=headers)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["payment_id"] == second.json()["payment_id"]
    assert await _payment_status(db_session, first.json()["payment_id"]) == "created"


@pytest.mark.asyncio
async def test_unkeyed_reuse_cannot_resume_a_reconciliation_required_intent(
    app_client, db_session
) -> None:
    """The unkeyed path applies the same rule as a keyed idempotency retry."""
    ctx = await payment_ready_booking(app_client, db_session, "l1unkeyed")
    url = f"/api/v1/payments/bookings/{ctx['booking_id']}"

    created = await app_client.post(
        url, json={"method": "razorpay"}, headers=auth_header(ctx["customer_token"])
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]
    original_order = created.json()["gateway_order_id"]
    assert original_order

    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    payment.status = "created"
    payment.manual_reconciliation_required = True
    await db_session.commit()

    reused = await app_client.post(
        url, json={"method": "razorpay"}, headers=auth_header(ctx["customer_token"])
    )
    assert reused.status_code == 409, reused.text
    assert reused.json()["error"]["code"] == "already_paid"
    assert "razorpay_key_id" not in reused.json()
    assert "gateway_order_id" not in reused.json()

    await db_session.rollback()
    count = await db_session.scalar(
        select(func.count())
        .select_from(Payment)
        .where(Payment.booking_id == uuid.UUID(str(ctx["booking_id"])))
    )
    assert count == 1, "the unkeyed path minted a second payment intent"

    stored = await _payment(db_session, payment_id)
    assert stored.status == "created"
    assert stored.manual_reconciliation_required is True
    assert stored.gateway_order_id == original_order


# ── L-2: bounded unmatched-webhook retry ───────────────────────────────────


async def _webhook_event(db_session, event_id: str) -> PaymentWebhookEvent:
    await db_session.rollback()
    event = await db_session.scalar(
        select(PaymentWebhookEvent).where(PaymentWebhookEvent.event_id == event_id)
    )
    assert event is not None
    return event


@pytest.mark.asyncio
async def test_repeated_unmatched_delivery_within_grace_is_retried_once(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    body = _webhook_body("order_grace", "pay_grace", 5000)
    headers = _webhook_headers(body, "evt_grace")

    first = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    second = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert first.status_code == 503, first.text
    assert second.status_code == 503, second.text

    event = await _webhook_event(db_session, "evt_grace")
    assert event.status == "pending"
    assert event.outcome == "unknown_order"
    assert event.attempts == 2
    assert event.last_seen_at is not None
    assert await _count_outbox(db_session, "payment.webhook_unmatched") == 1


@pytest.mark.asyncio
async def test_unmatched_webhook_settles_after_the_intent_commits_late(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "l2late")
    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment_id = created.json()["payment_id"]

    body = _webhook_body("order_late", "pay_late", ctx["total_paise"])
    headers = _webhook_headers(body, "evt_late")

    early = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert early.status_code == 503, early.text

    # The intent commits slightly later, as if the transaction had raced the
    # first delivery.
    await db_session.rollback()
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    payment.gateway_order_id = "order_late"
    await db_session.commit()

    settled = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert settled.status_code == 200, settled.text

    event = await _webhook_event(db_session, "evt_late")
    assert event.status == "processed"
    assert event.outcome == "captured"
    assert event.processed_at is not None
    assert await _payment_status(db_session, payment_id) == "captured"


@pytest.mark.asyncio
async def test_permanently_unmatched_webhook_becomes_terminal_and_acknowledged(
    app_client, db_session, monkeypatch
) -> None:
    _install_webhook_secret(monkeypatch)
    monkeypatch.setattr(payment_service, "WEBHOOK_UNMATCHED_MAX_ATTEMPTS", 2)
    body = _webhook_body("order_forever", "pay_forever", 5000)
    headers = _webhook_headers(body, "evt_forever")

    first = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert first.status_code == 503, first.text

    terminal = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert terminal.status_code == 200, terminal.text

    event = await _webhook_event(db_session, "evt_forever")
    assert event.status == "ignored"
    assert event.outcome == "unknown_order"
    assert event.attempts == 2
    assert event.processed_at is not None
    assert event.last_seen_at is not None
    assert event.gateway_order_id == "order_forever"
    assert event.gateway_payment_id == "pay_forever"

    # Evidence is preserved, never discarded.
    assert await _count_events(db_session, "evt_forever") == 1
    assert await _count_outbox(db_session, "payment.webhook_unmatched") == 1
    assert await _count_outbox(db_session, "payment.webhook_unknown_order") == 1
    payloads = await _outbox_payloads(db_session, "payment.webhook_unknown_order")
    assert payloads[0]["terminal"] is True
    assert payloads[0]["reason"] == "unmatched_order_retry_exhausted"
    assert payloads[0]["attempts"] == 2
    assert payloads[0]["gateway_order_id"] == "order_forever"

    # A duplicate terminal delivery is acknowledged, not reprocessed.
    duplicate = await app_client.post(
        "/api/v1/payments/webhook", content=body, headers=headers
    )
    assert duplicate.status_code == 200, duplicate.text
    assert await _count_events(db_session, "evt_forever") == 1
    assert await _count_outbox(db_session, "payment.webhook_unknown_order") == 1
    assert await _count_outbox(db_session, "payment.webhook_unmatched") == 1
