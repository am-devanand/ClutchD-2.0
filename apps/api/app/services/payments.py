"""Payment intents, capture and gateway webhooks.

V1 flaws addressed here:
* amount is always read from the booking, never from the request (P-2);
* a QR code is never reported as paid until a capture is recorded (P-3);
* payouts/escrow are not pretended: only capture is implemented. Provider
  settlement is a documented next phase.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import uuid

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import utcnow
from app.models import Booking, OutboxEvent, Payment, Provider, ProviderMember, User
from app.services.bookings import transition

RAZORPAY_ORDERS_URL = "https://api.razorpay.com/v1/orders"


async def _razorpay_order(booking: Booking, amount_paise: int) -> str:
    settings = get_settings()
    assert settings.razorpay_key_id and settings.razorpay_key_secret
    payload = {
        "amount": amount_paise,
        "currency": booking.currency,
        "receipt": str(booking.id),
        "notes": {"booking_id": str(booking.id)},
    }
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(
            RAZORPAY_ORDERS_URL,
            json=payload,
            auth=(settings.razorpay_key_id, settings.razorpay_key_secret),
        )
    if response.status_code >= 400:
        raise ApiError(
            "gateway_error", "Could not create the payment order", status_code=502
        )
    return response.json()["id"]


def upi_uri(*, upi_id: str, name: str, amount_paise: int, reference: str) -> str:
    """Build a UPI deep link. The payee is the provider, never a hardcoded
    platform account (V1 flaw P-4)."""
    from urllib.parse import quote

    rupees = f"{amount_paise / 100:.2f}"
    return (
        f"upi://pay?pa={quote(upi_id)}&pn={quote(name)}"
        f"&am={rupees}&cu=INR&tn={quote(reference)}"
    )


async def create_intent(
    db: AsyncSession,
    *,
    booking: Booking,
    user: User,
    method: str,
    idempotency_key: str | None,
) -> tuple[Payment, dict]:
    if str(booking.customer_id) != str(user.id):
        raise ApiError("forbidden", "Only the customer can pay", status_code=403)
    if booking.status != "payment_pending":
        raise ApiError(
            "invalid_status", "This booking is not awaiting payment", status_code=409
        )
    if booking.total_paise <= 0:
        raise ApiError("invalid_amount", "Nothing is payable", status_code=409)

    key = idempotency_key or uuid.uuid4().hex
    provider = await db.get(Provider, booking.provider_id) if booking.provider_id else None
    existing = await db.execute(
        select(Payment).where(Payment.idempotency_key == key)
    )
    found = existing.scalar_one_or_none()
    if found is not None:
        if str(found.booking_id) != str(booking.id):
            raise ApiError("idempotency_conflict", "Key already used", status_code=409)
        return found, await _client_payload(found, booking, provider=provider)

    settings = get_settings()
    gateway_order_id = None
    if method == "razorpay":
        if settings.payment_gateway == "razorpay":
            gateway_order_id = await _razorpay_order(booking, booking.total_paise)
        else:
            gateway_order_id = f"fake_{secrets.token_hex(8)}"

    payment = Payment(
        booking_id=booking.id,
        method=method,
        status="created",
        amount_paise=booking.total_paise,
        currency=booking.currency,
        gateway_order_id=gateway_order_id,
        idempotency_key=key,
    )
    db.add(payment)
    await db.flush()
    return payment, await _client_payload(payment, booking, provider=provider)


async def _client_payload(
    payment: Payment, booking: Booking, *, provider: Provider | None = None
) -> dict:
    settings = get_settings()
    payload: dict = {
        "payment_id": payment.id,
        "method": payment.method,
        "status": payment.status,
        "amount_paise": payment.amount_paise,
        "currency": payment.currency,
        "gateway_order_id": payment.gateway_order_id,
        "razorpay_key_id": settings.razorpay_key_id
        if payment.method == "razorpay" and settings.payment_gateway == "razorpay"
        else None,
        "upi_uri": None,
    }
    if payment.method == "qr":
        if provider is None or not provider.upi_id:
            raise ApiError(
                "provider_upi_missing",
                "The provider has not configured a UPI ID",
                status_code=409,
            )
        payload["upi_uri"] = upi_uri(
            upi_id=provider.upi_id,
            name=provider.display_name,
            amount_paise=payment.amount_paise,
            reference=str(booking.id),
        )
    return payload


async def capture(
    db: AsyncSession,
    payment: Payment,
    *,
    gateway_payment_id: str | None,
    confirmed_by: str,
    amount_paise: int | None = None,
) -> Payment:
    if payment.status == "captured":
        return payment
    if payment.status not in {"created", "pending"}:
        raise ApiError("invalid_payment", "Payment cannot be captured", status_code=409)
    if amount_paise is not None and amount_paise != payment.amount_paise:
        payment.status = "failed"
        payment.failure_reason = "amount_mismatch"
        await db.flush()
        raise ApiError(
            "amount_mismatch", "Captured amount does not match the invoice", status_code=400
        )

    payment.status = "captured"
    payment.gateway_payment_id = gateway_payment_id
    payment.captured_at = utcnow()

    booking = await db.get(Booking, payment.booking_id)
    if booking is not None and booking.status == "payment_pending":
        await transition(
            db,
            booking,
            "completed",
            "system",
            user_id=None,
            note=f"payment captured ({confirmed_by})",
        )
        db.add(
            OutboxEvent(
                topic="booking.completed",
                payload={"booking_id": str(booking.id), "payment_id": str(payment.id)},
            )
        )
    await db.flush()
    return payment


async def confirm_cash(
    db: AsyncSession, payment: Payment, *, provider_user_id
) -> Payment:
    booking = await db.get(Booking, payment.booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    provider = await db.get(Provider, booking.provider_id) if booking.provider_id else None
    if provider is None:
        raise ApiError("forbidden", "Only the assigned provider can record cash", status_code=403)
    if str(provider.owner_user_id) != str(provider_user_id):
        member = await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == provider.id,
                ProviderMember.user_id == provider_user_id,
            )
        )
        if member.scalar_one_or_none() is None:
            raise ApiError(
                "forbidden", "Only the assigned provider can record cash", status_code=403
            )
    if payment.method != "cash":
        raise ApiError("invalid_payment", "Only cash payments can be confirmed", status_code=409)
    return await capture(db, payment, gateway_payment_id=None, confirmed_by="provider_cash")


async def confirm_qr_admin(
    db: AsyncSession, payment: Payment, *, admin_user_id
) -> Payment:
    """QR/UPI settlement must be evidenced by a gateway webhook or an admin.
    The customer tapping "I paid" is deliberately not sufficient (V1 flaw P-3)."""
    if payment.method != "qr":
        raise ApiError("invalid_payment", "Only QR payments use this endpoint", status_code=409)
    return await capture(db, payment, gateway_payment_id=None, confirmed_by="admin_qr")


def verify_webhook_signature(body: bytes, signature: str) -> bool:
    settings = get_settings()
    if not settings.razorpay_webhook_secret:
        return False
    expected = hmac.new(
        settings.razorpay_webhook_secret.encode(), body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, signature)


async def handle_razorpay_webhook(db: AsyncSession, payload: dict) -> None:
    event = payload.get("event", "")
    if event not in {"payment.captured", "order.paid"}:
        return
    entity = payload.get("payload", {}).get("payment", {}).get("entity", {})
    order_id = entity.get("order_id")
    gateway_payment_id = entity.get("id")
    amount = entity.get("amount")
    if not order_id or not isinstance(amount, int):
        return

    result = await db.execute(
        select(Payment).where(Payment.gateway_order_id == order_id)
    )
    payment = result.scalar_one_or_none()
    if payment is None:
        return
    await capture(
        db,
        payment,
        gateway_payment_id=gateway_payment_id,
        confirmed_by="razorpay_webhook",
        amount_paise=amount,
    )
