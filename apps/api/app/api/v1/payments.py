import json
from uuid import UUID

from fastapi import APIRouter, Header, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api.deps import AuthDep, SessionDep
from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.limiter import limiter
from app.models import Booking, Payment
from app.schemas import (
    CashConfirmIn,
    CheckoutExchangeIn,
    CheckoutExchangeOut,
    CheckoutSessionIn,
    CheckoutSessionOut,
    PaymentIntentIn,
    PaymentIntentOut,
    PaymentOut,
    QrConfirmIn,
)
from app.services import payments as payment_service

router = APIRouter(prefix="/payments", tags=["payments"])


async def _party_booking(db, booking: Booking, auth: AuthDep) -> Booking:
    """Return the booking only when the caller is a party to it."""
    if "admin" in auth.roles or str(booking.customer_id) == str(auth.user_id):
        return booking
    if booking.provider_id is not None:
        from app.models import Provider, ProviderMember

        member = await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == booking.provider_id,
                ProviderMember.user_id == auth.user_id,
            )
        )
        if member.scalar_one_or_none() is not None:
            return booking
        owned = await db.get(Provider, booking.provider_id)
        if owned is not None and str(owned.owner_user_id) == str(auth.user_id):
            return booking
    raise ApiError("not_found", "Payment not found", status_code=404)


async def _payment_party(db, payment: Payment, auth: AuthDep) -> Booking:
    booking = await db.get(Booking, payment.booking_id)
    if booking is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    return await _party_booking(db, booking, auth)


async def _settle(db, awaitable) -> Payment:
    """Run a capture-style service call and map conflicts correctly.

    ``CaptureConflict.recorded`` means the service already wrote a rejection or
    reconciliation row; that evidence must be committed before the HTTP error is
    returned. Unrecorded conflicts roll back so no partial state or lock leaks.
    """
    try:
        payment = await awaitable
    except payment_service.CaptureConflict as exc:
        if exc.recorded:
            await db.commit()
        else:
            await db.rollback()
        raise ApiError(exc.code, exc.message, status_code=exc.status_code) from None
    await db.commit()
    await db.refresh(payment)
    return payment


@router.post(
    "/bookings/{booking_id}", response_model=PaymentIntentOut, status_code=201
)
async def create_payment(
    booking_id: UUID,
    payload: PaymentIntentIn,
    auth: AuthDep,
    db: SessionDep,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> PaymentIntentOut:
    # Validate before touching the booking so an oversized/non-ASCII key is a
    # clean 422 instead of a truncated unique value or a 500.
    idempotency_key = payment_service.validate_idempotency_key(idempotency_key)
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    payment, client = await payment_service.create_intent(
        db,
        booking=booking,
        user=auth.user,
        method=payload.method,
        idempotency_key=idempotency_key,
    )
    await db.commit()
    return PaymentIntentOut(**client)


@router.post(
    "/bookings/{booking_id}/checkout-session",
    response_model=CheckoutSessionOut,
    status_code=201,
)
async def create_checkout_session(
    booking_id: UUID,
    payload: CheckoutSessionIn,
    response: Response,
    auth: AuthDep,
    db: SessionDep,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> CheckoutSessionOut:
    """Create/reuse the Razorpay intent and issue one single-use checkout URL.

    Authenticated and customer-only. The browser-facing capability is bound to
    the payment, booking and server-owned amount; no amount is accepted here.
    """
    idempotency_key = payment_service.validate_idempotency_key(idempotency_key)
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)

    payment, checkout_url, _token, expires_at = (
        await payment_service.create_checkout_session(
            db,
            booking=booking,
            user=auth.user,
            method=payload.method,
            idempotency_key=idempotency_key,
        )
    )
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return CheckoutSessionOut(
        payment_id=payment.id,
        method=payment.method,
        amount_paise=payment.amount_paise,
        currency=payment.currency,
        checkout_url=checkout_url,
        expires_at=expires_at,
    )


@router.post(
    "/checkout-sessions/exchange",
    response_model=CheckoutExchangeOut,
)
@limiter.limit("20/minute")
async def exchange_checkout_session(
    request: Request,
    response: Response,
    payload: CheckoutExchangeIn,
    db: SessionDep,
) -> CheckoutExchangeOut:
    """Public, token-only exchange used by the future Web checkout page.

    No cookie, CSRF token or access token is accepted or required. The
    single-use capability is the authentication; the response contains only
    public checkout data and never gateway secrets or customer PII.
    """
    data = await payment_service.exchange_checkout_session(
        db, token=payload.token
    )
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return CheckoutExchangeOut(**data)


@router.get("/bookings/{booking_id}", response_model=list[PaymentOut])
async def list_booking_payments(
    booking_id: UUID, auth: AuthDep, db: SessionDep
) -> list[Payment]:
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    await _party_booking(db, booking, auth)
    result = await db.execute(
        select(Payment)
        .where(Payment.booking_id == booking.id)
        .order_by(Payment.created_at.desc())
    )
    return list(result.scalars())


@router.get("/{payment_id}", response_model=PaymentOut)
async def get_payment(
    payment_id: UUID, auth: AuthDep, db: SessionDep
) -> Payment:
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    await _payment_party(db, payment, auth)
    return payment


@router.post("/{payment_id}/cash", response_model=PaymentOut)
async def confirm_cash(
    payment_id: UUID,
    payload: CashConfirmIn,
    auth: AuthDep,
    db: SessionDep,
) -> Payment:
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    if not payload.collected:
        raise ApiError("not_collected", "Cash was not collected", status_code=400)
    return await _settle(
        db,
        payment_service.confirm_cash(
            db, payment, provider_user_id=auth.user_id
        ),
    )


@router.post("/{payment_id}/cancel", response_model=PaymentOut)
async def cancel_payment(
    payment_id: UUID, auth: AuthDep, db: SessionDep
) -> Payment:
    """Cancel an unpaid intent so another method can be selected.

    Customer-only, idempotent for an already-closed attempt, and never allowed
    on captured/refund rows. Capture and cancellation share the booking lock,
    so a concurrent capture cannot be silently cancelled.
    """
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    payment = await payment_service.cancel_intent(
        db, payment, customer_user_id=auth.user_id
    )
    await db.commit()
    await db.refresh(payment)
    return payment


@router.post("/{payment_id}/confirm-qr", response_model=PaymentOut)
async def confirm_qr(
    payment_id: UUID,
    payload: QrConfirmIn,
    auth: AuthDep,
    db: SessionDep,
) -> Payment:
    if "admin" not in auth.roles:
        raise ApiError("forbidden", "Admin only", status_code=403)
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    return await _settle(
        db,
        payment_service.confirm_qr_admin(
            db,
            payment,
            admin_user_id=auth.user_id,
            amount_paise=payload.amount_paise,
            upi_reference=payload.upi_reference,
        ),
    )


@router.post("/{payment_id}/capture", response_model=PaymentOut)
@limiter.limit("10/minute")
async def capture_fake(
    request: Request, response: Response, payment_id: UUID, auth: AuthDep, db: SessionDep
) -> Payment:
    """Only available when PAYMENT_GATEWAY=fake (local/dev). Simulates a
    successful gateway capture and is disabled in production by config."""
    if get_settings().payment_gateway != "fake":
        raise ApiError("not_found", "Not available", status_code=404)
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    booking = await _payment_party(db, payment, auth)
    if str(booking.customer_id) != str(auth.user_id):
        raise ApiError("forbidden", "Only the customer can pay", status_code=403)
    return await _settle(
        db,
        payment_service.capture(
            db,
            payment,
            gateway_payment_id=f"fake_{payment.id}",
            confirmed_by="fake_gateway",
            actor_user_id=auth.user_id,
            actor_role="system",
            audit_action="payment.fake_captured",
        ),
    )


@router.post("/webhook", status_code=200)
@limiter.limit("120/minute")
async def razorpay_webhook(
    request: Request,
    db: SessionDep,
    x_razorpay_signature: str | None = Header(default=None),
    x_razorpay_event_id: str | None = Header(default=None),
) -> Response:
    body = await request.body()
    if not x_razorpay_signature or not payment_service.verify_webhook_signature(
        body, x_razorpay_signature
    ):
        raise ApiError("invalid_signature", "Invalid webhook signature", status_code=400)
    if not x_razorpay_event_id:
        # Without an event identity we cannot dedupe safely; ask for redelivery.
        raise ApiError(
            "missing_event_id", "Missing webhook event id", status_code=400
        )
    try:
        payload = json.loads(body)
    except json.JSONDecodeError as exc:
        raise ApiError("invalid_payload", "Malformed webhook body", status_code=400) from exc

    result = await payment_service.handle_razorpay_webhook(
        db, event_id=x_razorpay_event_id, payload=payload
    )
    # Persist the event row (and any outbox row) before acknowledging or asking
    # for a retry. A retryable outcome is committed but not acknowledged as done.
    try:
        await db.commit()
    except IntegrityError:
        # A competing delivery won a unique constraint (event id or gateway id).
        # Roll back and let the gateway redeliver rather than 500.
        await db.rollback()
        return Response(status_code=503)
    if result.retryable:
        return Response(status_code=503)
    return Response(status_code=200)
