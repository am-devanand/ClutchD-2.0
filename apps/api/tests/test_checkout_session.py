"""Token-bound hosted checkout sessions for the native Customer app.

The tests run through the ASGI app on SQLite. They prove the API contract,
binding, single-use consumption and fail-closed configuration behaviour. Real
row-lock races are in ``test_checkout_session_postgres_concurrency.py``.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.db.base import as_utc, utcnow
from app.models import Booking, Payment, PaymentCheckoutSession
from app.services import payments as payment_service
from tests.conftest import auth_header
from tests.test_payment_integrity import (
    _clone_payment_pending_booking,
    payment_ready_booking,
)

ORIGIN = "https://checkout.example.test"
KEY_ID = "rzp_test_public_key"
SECRET = "test-secret-never-return"


def _stub_settings(
    monkeypatch,
    *,
    origin: str | None = ORIGIN,
    gateway: str = "razorpay",
    key_id: str | None = KEY_ID,
) -> None:
    base = get_settings()
    stub = base.model_copy(
        update={
            "payment_gateway": gateway,
            "razorpay_key_id": key_id,
            "razorpay_key_secret": SECRET,
            "razorpay_webhook_secret": "test-webhook-secret",
            "public_checkout_origin": origin,
        }
    )
    monkeypatch.setattr(payment_service, "get_settings", lambda: stub)


async def _stub_orders(monkeypatch) -> None:
    async def fake_order(booking, amount_paise):
        assert amount_paise == booking.total_paise
        return f"order_{uuid.uuid4().hex[:16]}"

    monkeypatch.setattr(payment_service, "_razorpay_order", fake_order)


def _token_from_url(url: str) -> str:
    parts = urlsplit(url)
    assert parts.query == "", "the checkout token must never be a query parameter"
    values = parse_qs(parts.fragment)
    assert list(values) == ["t"], parts.fragment
    return values["t"][0]


async def _checkout_session(app_client, ctx: dict, *, key: str | None = None):
    headers = auth_header(ctx["customer_token"])
    if key is not None:
        headers["Idempotency-Key"] = key
    return await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}/checkout-session",
        json={"method": "razorpay"},
        headers=headers,
    )


async def _exchange(app_client, token: str):
    return await app_client.post(
        "/api/v1/payments/checkout-sessions/exchange",
        json={"token": token},
    )


async def _reload(db_session) -> None:
    await db_session.rollback()
    db_session.expire_all()


async def _session_by_token(db_session, token: str) -> PaymentCheckoutSession:
    await _reload(db_session)
    row = await db_session.scalar(
        select(PaymentCheckoutSession).where(
            PaymentCheckoutSession.token_hash
            == hashlib.sha256(token.encode()).hexdigest()
        )
    )
    assert row is not None
    return row


async def _payment(db_session, payment_id) -> Payment:
    await _reload(db_session)
    payment = await db_session.get(Payment, uuid.UUID(str(payment_id)))
    assert payment is not None
    return payment


async def _booking(db_session, booking_id) -> Booking:
    await _reload(db_session)
    booking = await db_session.get(Booking, uuid.UUID(str(booking_id)))
    assert booking is not None
    return booking


async def _count(db_session, model, **filters) -> int:
    await _reload(db_session)
    statement = select(func.count()).select_from(model)
    for column, value in filters.items():
        statement = statement.where(getattr(model, column) == value)
    return (await db_session.scalar(statement)) or 0


# ── creation ───────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_customer_can_create_checkout_session(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cocreate")

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["method"] == "razorpay"
    assert body["amount_paise"] == ctx["total_paise"]
    assert body["currency"] == "INR"
    assert body["checkout_url"].startswith(f"{ORIGIN}/pay#t=")
    assert response.headers["cache-control"] == "no-store"

    token = _token_from_url(body["checkout_url"])
    assert token not in body["checkout_url"].split("#", 1)[0]

    # Read the booking's customer id before the next reload expires it, then
    # fetch the checkout row last so every following access is still live.
    booking_customer_id = (await _booking(db_session, ctx["booking_id"])).customer_id
    checkout = await _session_by_token(db_session, token)
    assert checkout.payment_id == uuid.UUID(str(body["payment_id"]))
    assert checkout.booking_id == uuid.UUID(str(ctx["booking_id"]))
    assert checkout.customer_id == booking_customer_id
    assert checkout.amount_paise == ctx["total_paise"]
    assert checkout.currency == "INR"
    assert checkout.method == "razorpay"
    assert checkout.consumed_at is None
    assert checkout.token_hash == hashlib.sha256(token.encode()).hexdigest()
    assert checkout.token_hash != token
    # The raw capability must not appear in the payment row either.
    payment_row = await db_session.get(Payment, checkout.payment_id)
    assert token not in {
        payment_row.gateway_order_id,
        payment_row.idempotency_key,
        payment_row.gateway_payment_id,
    }
    assert as_utc(checkout.expires_at) > utcnow()

    # Exactly one payment intent and one stored capability were created.
    assert await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"])) == 1
    assert (
        await _count(
            db_session,
            PaymentCheckoutSession,
            booking_id=uuid.UUID(ctx["booking_id"]),
        )
        == 1
    )


@pytest.mark.asyncio
async def test_non_customer_cannot_create_checkout_session(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cononcust")

    response = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}/checkout-session",
        json={"method": "razorpay"},
        headers=auth_header(ctx["provider_token"]),
    )
    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "forbidden"
    assert (
        await _count(
            db_session,
            PaymentCheckoutSession,
            booking_id=uuid.UUID(ctx["booking_id"]),
        )
        == 0
    )


@pytest.mark.asyncio
async def test_wrong_booking_status_rejected(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "costatus")

    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "invalid_status"
    assert (
        await _count(
            db_session,
            PaymentCheckoutSession,
            booking_id=uuid.UUID(ctx["booking_id"]),
        )
        == 0
    )


@pytest.mark.asyncio
async def test_client_amount_is_rejected_not_used(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coamount")

    rejected = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}/checkout-session",
        json={"method": "razorpay", "amount_paise": 1},
        headers=auth_header(ctx["customer_token"]),
    )
    assert rejected.status_code == 422, rejected.text
    assert (
        await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"]))
        == 0
    )

    accepted = await _checkout_session(app_client, ctx)
    assert accepted.status_code == 201, accepted.text
    assert accepted.json()["amount_paise"] == ctx["total_paise"]


@pytest.mark.asyncio
async def test_existing_active_intent_is_reused_and_old_token_is_rotated(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coreuse")

    first = await _checkout_session(app_client, ctx)
    assert first.status_code == 201, first.text
    first_body = first.json()
    first_token = _token_from_url(first_body["checkout_url"])
    # Capture the order id now; later reloads expire the ORM instance.
    first_payment = await _payment(db_session, first_body["payment_id"])
    first_gateway_order_id = first_payment.gateway_order_id

    second = await _checkout_session(app_client, ctx)
    assert second.status_code == 201, second.text
    second_body = second.json()
    second_token = _token_from_url(second_body["checkout_url"])

    assert second_body["payment_id"] == first_body["payment_id"]
    assert second_body["amount_paise"] == first_body["amount_paise"]
    assert second_token != first_token

    assert await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"])) == 1
    assert (
        await _count(
            db_session,
            PaymentCheckoutSession,
            payment_id=uuid.UUID(first_body["payment_id"]),
        )
        == 2
    )
    assert (
        await _count(
            db_session,
            PaymentCheckoutSession,
            payment_id=uuid.UUID(first_body["payment_id"]),
            consumed_at=None,
        )
        == 1
    )
    rotated = await _session_by_token(db_session, first_token)
    assert rotated.consumed_at is not None
    current = await _session_by_token(db_session, second_token)
    assert current.consumed_at is None

    # The old URL is dead; the current one still works and keeps the order.
    stale = await _exchange(app_client, first_token)
    assert stale.status_code == 404, stale.text
    success = await _exchange(app_client, second_token)
    assert success.status_code == 200, success.text
    assert success.json()["gateway_order_id"] == first_gateway_order_id


@pytest.mark.asyncio
async def test_different_idempotency_keys_reuse_one_intent(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cokeys")

    first = await _checkout_session(app_client, ctx, key="checkout-key-1")
    second = await _checkout_session(app_client, ctx, key="checkout-key-2")
    again = await _checkout_session(app_client, ctx, key="checkout-key-1")
    assert first.status_code == second.status_code == again.status_code == 201
    assert (
        first.json()["payment_id"]
        == second.json()["payment_id"]
        == again.json()["payment_id"]
    )
    assert await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"])) == 1


@pytest.mark.asyncio
async def test_captured_payment_cannot_get_a_new_session(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cocaptured")

    first = await _checkout_session(app_client, ctx)
    assert first.status_code == 201, first.text
    payment = await _payment(db_session, first.json()["payment_id"])
    payment.status = "captured"
    await db_session.commit()

    blocked = await _checkout_session(app_client, ctx)
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "already_paid"


@pytest.mark.asyncio
async def test_reconciliation_payment_cannot_get_a_new_session(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "corecon")

    first = await _checkout_session(app_client, ctx)
    assert first.status_code == 201, first.text
    payment = await _payment(db_session, first.json()["payment_id"])
    payment.status = "refund_pending"
    await db_session.commit()

    blocked = await _checkout_session(app_client, ctx)
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "already_paid"


@pytest.mark.asyncio
async def test_fake_gateway_cannot_produce_a_checkout_url(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch, gateway="fake", key_id=None)
    ctx = await payment_ready_booking(app_client, db_session, "cofake")

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "gateway_not_configured"
    assert "checkout_url" not in response.json()
    assert (
        await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"]))
        == 0
    )


@pytest.mark.asyncio
async def test_missing_public_origin_fails_closed(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch, origin=None)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coorigin")

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_unavailable"
    assert (
        await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"]))
        == 0
    )


@pytest.mark.asyncio
async def test_missing_razorpay_key_fails_closed(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch, key_id=None)
    ctx = await payment_ready_booking(app_client, db_session, "cokey")

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "gateway_not_configured"
    assert (
        await _count(db_session, Payment, booking_id=uuid.UUID(ctx["booking_id"]))
        == 0
    )


@pytest.mark.asyncio
async def test_existing_intent_without_an_order_fails_closed(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coorder")

    created = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert created.status_code == 201, created.text
    payment = await _payment(db_session, created.json()["payment_id"])
    payment.gateway_order_id = None
    await db_session.commit()

    response = await _checkout_session(app_client, ctx)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "gateway_not_configured"


# ── exchange ───────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_valid_token_succeeds_once_with_public_data_only(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coexchange")

    created = await _checkout_session(app_client, ctx)
    assert created.status_code == 201, created.text
    token = _token_from_url(created.json()["checkout_url"])
    payment_id = created.json()["payment_id"]

    response = await _exchange(app_client, token)
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "payment_id",
        "method",
        "amount_paise",
        "currency",
        "gateway_order_id",
        "razorpay_key_id",
        "expires_at",
        "booking_reference",
    }
    assert body["payment_id"] == payment_id
    assert body["amount_paise"] == ctx["total_paise"]
    assert body["razorpay_key_id"] == KEY_ID
    assert body["gateway_order_id"].startswith("order_")
    assert len(body["booking_reference"]) == 8
    assert body["booking_reference"].isupper()
    assert SECRET not in response.text
    assert "test-webhook-secret" not in response.text
    assert "customer@example.com" not in response.text
    assert response.headers["cache-control"] == "no-store"

    # The payment and booking are untouched; only consumed_at changed.
    # Capture scalar state right after each fetch: the next reload expires the
    # previously loaded ORM instances.
    payment_status = (await _payment(db_session, payment_id)).status
    booking_status = (await _booking(db_session, ctx["booking_id"])).status
    assert payment_status == "created"
    assert booking_status == "payment_pending"
    checkout = await _session_by_token(db_session, token)
    assert checkout.consumed_at is not None

    replay = await _exchange(app_client, token)
    assert replay.status_code == 404, replay.text
    assert replay.json()["error"]["code"] == "checkout_session_invalid"


@pytest.mark.asyncio
async def test_expired_token_is_uniformly_invalid(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coexpired")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    checkout = await _session_by_token(db_session, token)
    checkout.expires_at = utcnow() - timedelta(seconds=1)
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 404, response.text
    assert response.json()["error"]["code"] == "checkout_session_invalid"


@pytest.mark.asyncio
async def test_unknown_token_is_uniformly_invalid(app_client) -> None:
    response = await _exchange(app_client, "unknown-token-value")
    assert response.status_code == 404, response.text
    assert response.json()["error"]["code"] == "checkout_session_invalid"


@pytest.mark.asyncio
async def test_wrong_booking_binding_is_invalid(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cobinding")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    checkout = await _session_by_token(db_session, token)
    clone_id = await _clone_payment_pending_booking(db_session, ctx["booking_id"])
    checkout.booking_id = clone_id
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 404, response.text
    assert response.json()["error"]["code"] == "checkout_session_invalid"


@pytest.mark.asyncio
async def test_changed_invoice_amount_is_stale(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coamountchange")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    booking = await _booking(db_session, ctx["booking_id"])
    booking.total_paise = booking.total_paise + 1
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_stale"


@pytest.mark.asyncio
async def test_currency_mismatch_is_stale(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cocurrency")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    booking = await _booking(db_session, ctx["booking_id"])
    booking.currency = "USD"
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_stale"


@pytest.mark.asyncio
async def test_cancelled_booking_is_stale(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "cocancel")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    cancelled = await app_client.post(
        f"/api/v1/bookings/{ctx['booking_id']}/cancel",
        json={"reason": "other"},
        headers=auth_header(ctx["admin_token"]),
    )
    assert cancelled.status_code == 200, cancelled.text

    response = await _exchange(app_client, token)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_stale"


@pytest.mark.asyncio
async def test_captured_payment_is_stale(
    app_client, db_session, monkeypatch
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, "coexcaptured")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    payment = await _payment(db_session, created.json()["payment_id"])
    payment.status = "captured"
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_stale"


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["cancelled", "failed"])
async def test_closed_payment_is_stale(
    app_client, db_session, monkeypatch, status: str
) -> None:
    _stub_settings(monkeypatch)
    await _stub_orders(monkeypatch)
    ctx = await payment_ready_booking(app_client, db_session, f"coex{status}")

    created = await _checkout_session(app_client, ctx)
    token = _token_from_url(created.json()["checkout_url"])
    payment = await _payment(db_session, created.json()["payment_id"])
    payment.status = status
    await db_session.commit()

    response = await _exchange(app_client, token)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "checkout_stale"
