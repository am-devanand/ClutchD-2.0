"""Payment intents, capture, cancellation and gateway webhooks.

V1 flaws addressed here:
* amount is always read from the booking, never from the request (P-2);
* a QR code is never reported as paid until a capture is recorded (P-3);
* payouts/escrow are not pretended: only capture is implemented. Provider
  settlement is a documented next phase.

P0-2 integrity rules
--------------------
* Intent creation and capture lock the booking row first, then the payment row,
  so capture always serialises with cancellation.
* A partial unique index permits at most one ``created``/``pending``/
  ``captured`` payment per booking.
* Capture re-reads the invoice, rejects stale amounts/currencies and prevents a
  second payment from settling the same booking.
* A gateway-confirmed charge that cannot be settled (booking cancelled, invoice
  changed, duplicate capture) is persisted as ``refund_pending`` and queued in
  the transactional outbox. This code never performs or claims a refund.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import as_utc, utcnow
from app.models import (
    AuditLog,
    Booking,
    OutboxEvent,
    Payment,
    PaymentCheckoutSession,
    PaymentWebhookEvent,
    Provider,
    ProviderMember,
    User,
)
from app.services.bookings import transition

RAZORPAY_ORDERS_URL = "https://api.razorpay.com/v1/orders"

ACTIVE_PAYMENT_STATUSES = ("created", "pending")
SETTLED_PAYMENT_STATUSES = ("captured",)
BLOCKING_PAYMENT_STATUSES = ACTIVE_PAYMENT_STATUSES + SETTLED_PAYMENT_STATUSES
CLOSED_PAYMENT_STATUSES = ("failed", "cancelled")
RECONCILIATION_STATUSES = ("refund_pending", "refunded")

IDEMPOTENCY_KEY_MAX_LENGTH = 80

# A checkout capability is deliberately short-lived and single-use. The raw
# token never reaches the database: only its SHA-256 digest is stored.
CHECKOUT_SESSION_TTL_SECONDS = 15 * 60
CHECKOUT_TOKEN_MAX_LENGTH = 512

# Bounded retry policy for a signed webhook whose Razorpay order has no payment
# intent yet. The intent row and the order are created in one database
# transaction, so a delivery that races that commit usually matches on the next
# redelivery. We deliberately do not encode a guessed Razorpay schedule: these
# are our own local bounds, small enough to stop a 503 storm and generous
# enough for a slow commit. Once either bound is reached the event becomes
# terminal (status ``ignored``, outcome ``unknown_order``) and is acknowledged.
WEBHOOK_UNMATCHED_MAX_ATTEMPTS = 8
WEBHOOK_UNMATCHED_GRACE_SECONDS = 15 * 60

TOPIC_REFUND_REQUIRED = "payment.refund_required"
TOPIC_RECONCILIATION_REQUIRED = "payment.reconciliation_required"
TOPIC_GATEWAY_ID_CONFLICT = "payment.gateway_id_conflict"
TOPIC_WEBHOOK_MALFORMED = "payment.webhook_malformed"
TOPIC_WEBHOOK_UNMATCHED = "payment.webhook_unmatched"
TOPIC_WEBHOOK_UNKNOWN_ORDER = "payment.webhook_unknown_order"
TOPIC_MANUAL_SETTLEMENT_CONFLICT = "payment.manual_settlement_conflict"
TOPIC_MANUAL_REFERENCE_DUPLICATE = "payment.manual_reference_duplicate"


class CaptureConflict(Exception):
    """A capture that cannot proceed.

    ``recorded`` means the failure/reconciliation state was written to the
    session; the caller must commit before mapping this to an HTTP error so the
    evidence is not rolled back. The webhook handler treats a recorded conflict
    as terminal (the event is marked processed) and an unrecorded conflict as
    retryable, so there is no separate, easily-forgotten ``retry`` flag.
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 409,
        recorded: bool = False,
        outcome: str = "rejected",
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.recorded = recorded
        self.outcome = outcome


@dataclass
class WebhookResult:
    outcome: str
    processed: bool

    @property
    def retryable(self) -> bool:
        # A pending unmatched order is retried inside the bounded window. A
        # terminal unknown order, a malformed payload and a duplicate are all
        # acknowledged so the gateway stops redelivering them.
        return self.outcome == "pending"


def validate_idempotency_key(key: str | None) -> str | None:
    """Reject keys that cannot be stored or replayed safely.

    The database column is ``String(80)``. Printable ASCII keeps the header
    round-trippable through every client/proxy; a non-ASCII or oversized key is
    a client error, not a 500 from a truncation or encoding failure.
    """
    if key is None:
        return None
    if not key or len(key) > IDEMPOTENCY_KEY_MAX_LENGTH:
        raise ApiError(
            "invalid_idempotency_key",
            f"Idempotency-Key must be 1-{IDEMPOTENCY_KEY_MAX_LENGTH} printable "
            "ASCII characters",
            status_code=422,
        )
    if any(ord(character) < 0x20 or ord(character) > 0x7E for character in key):
        raise ApiError(
            "invalid_idempotency_key",
            "Idempotency-Key must contain only printable ASCII characters",
            status_code=422,
        )
    return key


# ── gateway helpers ────────────────────────────────────────────────────────


async def _razorpay_order(booking: Booking, amount_paise: int) -> str:
    """Create an unpaid Razorpay order.

    This is called while the booking row is locked (to serialise intent
    creation). The accepted lock duration is bounded by the 10s HTTP timeout;
    order creation moves no money. If the surrounding transaction later rolls
    back, the gateway order is an unpaid orphan carrying ``receipt`` =
    booking id and ``notes.booking_id``, so reconciliation can match it to the
    booking; Razorpay orders also expire if never paid. A future optimisation
    can move the call outside the lock once an order/idempotency record exists,
    but that requires a two-phase payment state and is deliberately out of
    scope here.
    """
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


# ── locking helpers ────────────────────────────────────────────────────────
# Lock order is always booking -> payment. Cancellation locks only the booking,
# so capture and cancellation serialise on that row.


async def _lock_booking(db: AsyncSession, booking_id) -> Booking | None:
    result = await db.execute(
        select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def _lock_payment(db: AsyncSession, payment_id) -> Payment | None:
    result = await db.execute(
        select(Payment)
        .where(Payment.id == payment_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def _payment_by_key(db: AsyncSession, key: str) -> Payment | None:
    result = await db.execute(
        select(Payment)
        .where(Payment.idempotency_key == key)
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def _blocking_payment(db: AsyncSession, booking_id) -> Payment | None:
    result = await db.execute(
        select(Payment)
        .where(
            Payment.booking_id == booking_id,
            Payment.status.in_(
                BLOCKING_PAYMENT_STATUSES + RECONCILIATION_STATUSES
            ),
        )
        .order_by(Payment.created_at.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


def normalize_manual_reference(value: str | None) -> str | None:
    """Canonical form of a verified UPI/bank reference.

    Banks and UPI apps differ in casing and may pad or wrap a reference with
    whitespace. Comparing the canonical form keeps one real transfer from
    settling two payments without changing the operator's original evidence.
    """
    if value is None:
        return None
    normalized = " ".join(value.split()).casefold()
    return normalized or None


def _is_manual_reference_violation(exc: IntegrityError) -> bool:
    """True when an integrity failure came from the reference unique index.

    PostgreSQL names the index in the driver message; SQLite names the column.
    Checking both keeps the mapping portable without parsing SQLSTATE.
    """
    haystack = str(getattr(exc, "orig", exc)).lower()
    return (
        "manual_reference_normalized" in haystack
        or "uq_payments_manual_reference" in haystack
    )


def _check_reusable(
    found: Payment, booking: Booking, method: str
) -> None:
    if str(found.booking_id) != str(booking.id):
        raise ApiError(
            "idempotency_conflict",
            "This Idempotency-Key was already used for another booking",
            status_code=409,
        )
    if found.method != method:
        raise ApiError(
            "idempotency_conflict",
            "This Idempotency-Key was already used with a different method",
            status_code=409,
        )
    if found.amount_paise != booking.total_paise:
        raise ApiError(
            "idempotency_conflict",
            "This Idempotency-Key was already used with a different amount",
            status_code=409,
        )
    # An idempotency retry may only continue a payment that is still payable.
    # Returning a captured/refund/reconciliation row would hand the client a
    # live gateway order for money that is already settled or being returned.
    if found.status in ACTIVE_PAYMENT_STATUSES and not (
        found.manual_reconciliation_required
    ):
        return
    if found.status in SETTLED_PAYMENT_STATUSES or found.status in (
        RECONCILIATION_STATUSES
    ) or found.manual_reconciliation_required:
        raise ApiError(
            "already_paid",
            "This payment attempt is already settled or awaiting refund/"
            "reconciliation; start a new booking payment",
            status_code=409,
        )
    if found.status in CLOSED_PAYMENT_STATUSES:
        raise ApiError(
            "idempotency_closed",
            "This payment attempt is closed; start a new attempt with a new key",
            status_code=409,
        )
    raise ApiError(
        "idempotency_closed",
        "This payment attempt can no longer be continued; start a new attempt "
        "with a new key",
        status_code=409,
    )


async def create_intent(
    db: AsyncSession,
    *,
    booking: Booking,
    user: User,
    method: str,
    idempotency_key: str | None,
) -> tuple[Payment, dict]:
    idempotency_key = validate_idempotency_key(idempotency_key)
    if str(booking.customer_id) != str(user.id):
        raise ApiError("forbidden", "Only the customer can pay", status_code=403)

    # Serialise all intent creation for this booking. Re-read after the lock so
    # status/total decisions use the committed row.
    locked = await _lock_booking(db, booking.id)
    if locked is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    booking = locked

    if booking.status != "payment_pending":
        raise ApiError(
            "invalid_status", "This booking is not awaiting payment", status_code=409
        )
    if booking.total_paise <= 0:
        raise ApiError("invalid_amount", "Nothing is payable", status_code=409)

    provider = (
        await db.get(Provider, booking.provider_id)
        if booking.provider_id
        else None
    )

    supplied_key = idempotency_key or None
    if supplied_key is not None:
        found = await _payment_by_key(db, supplied_key)
        if found is not None:
            _check_reusable(found, booking, method)
            return found, await _client_payload(found, booking, provider=provider)

    # No key (or an unseen key): reuse the single active intent, and reject a
    # second active intent with a different method.
    blocking = await _blocking_payment(db, booking.id)
    if blocking is not None:
        if blocking.status in SETTLED_PAYMENT_STATUSES:
            raise ApiError(
                "already_paid",
                "This booking already has a captured payment",
                status_code=409,
            )
        if blocking.status in RECONCILIATION_STATUSES:
            raise ApiError(
                "already_paid",
                "This booking has a payment awaiting refund/reconciliation and "
                "cannot start another payment",
                status_code=409,
            )
        if blocking.manual_reconciliation_required:
            # The keyed path already rejects this row in ``_check_reusable``.
            # The unkeyed path must apply the same rule: an active-looking
            # intent flagged for manual reconciliation must never hand the
            # client a resumable Razorpay/UPI payload.
            raise ApiError(
                "already_paid",
                "This payment attempt is awaiting manual reconciliation and "
                "cannot be resumed; start a new booking payment",
                status_code=409,
            )
        if blocking.method != method:
            raise ApiError(
                "payment_method_conflict",
                "An active payment already exists with a different method",
                status_code=409,
            )
        if (
            blocking.amount_paise != booking.total_paise
            or blocking.currency != booking.currency
        ):
            # The invoice changed after this intent was minted. Reusing it
            # would guarantee a capture mismatch, so close it and create a
            # fresh intent for the current invoice.
            blocking.status = "cancelled"
            blocking.failure_reason = "invoice_changed"
            await db.flush()
        else:
            return blocking, await _client_payload(
                blocking, booking, provider=provider
            )

    settings = get_settings()
    gateway_order_id = None
    if method == "razorpay":
        if settings.payment_gateway == "razorpay":
            gateway_order_id = await _razorpay_order(booking, booking.total_paise)
        else:
            gateway_order_id = f"fake_{secrets.token_hex(8)}"

    key = supplied_key or uuid.uuid4().hex
    payment = Payment(
        booking_id=booking.id,
        method=method,
        status="created",
        amount_paise=booking.total_paise,
        currency=booking.currency,
        gateway_order_id=gateway_order_id,
        idempotency_key=key,
    )
    try:
        # A savepoint keeps the booking lock usable if a concurrent request on
        # another booking uses the same key and hits the unique constraint.
        async with db.begin_nested():
            db.add(payment)
            await db.flush()
    except IntegrityError:
        with contextlib.suppress(Exception):
            db.expunge(payment)
        found = await _payment_by_key(db, key)
        if found is not None:
            _check_reusable(found, booking, method)
            return found, await _client_payload(found, booking, provider=provider)
        blocking = await _blocking_payment(db, booking.id)
        if (
            blocking is not None
            and blocking.status in ACTIVE_PAYMENT_STATUSES
            and not blocking.manual_reconciliation_required
            and blocking.method == method
        ):
            return blocking, await _client_payload(blocking, booking, provider=provider)
        raise ApiError(
            "payment_conflict",
            "A concurrent payment attempt conflicted; please retry",
            status_code=409,
        ) from None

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


# ── public hosted checkout bridge ─────────────────────────────────────────


def hash_checkout_token(token: str) -> str:
    """Return the only representation of a checkout token we persist."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def public_checkout_origin() -> str:
    """Configured checkout origin, or a stable fail-closed error.

    The origin is never derived from the request ``Host`` header, so a hostile
    proxy cannot redirect the browser to an attacker-controlled checkout page.
    """
    origin = (get_settings().public_checkout_origin or "").strip().rstrip("/")
    if not origin:
        raise ApiError(
            "checkout_unavailable",
            "Online checkout is not configured for this environment",
            status_code=409,
        )
    return origin


def _checkout_session_invalid() -> ApiError:
    """One uniform response for unknown, expired and already-consumed tokens."""
    return ApiError(
        "checkout_session_invalid",
        "This checkout link is invalid or has expired",
        status_code=404,
    )


def _checkout_stale() -> ApiError:
    return ApiError(
        "checkout_stale",
        "This checkout is no longer valid; refresh the booking and try again",
        status_code=409,
    )


def _booking_reference(booking_id) -> str:
    return str(booking_id).replace("-", "")[:8].upper()


async def _invalidate_unused_checkout_sessions(
    db: AsyncSession, payment_id
) -> None:
    """Consume older unused capabilities after the booking/payment locks.

    The lock order is booking -> payment -> checkout session, so a concurrent
    exchange of an older token observes ``consumed_at`` once this transaction
    commits. The raw token is never recoverable, so rotation must issue a new
    one rather than trying to return the previous URL.
    """
    await db.execute(
        update(PaymentCheckoutSession)
        .where(
            PaymentCheckoutSession.payment_id == payment_id,
            PaymentCheckoutSession.consumed_at.is_(None),
        )
        .values(consumed_at=utcnow())
    )


async def create_checkout_session(
    db: AsyncSession,
    *,
    booking: Booking,
    user: User,
    method: str,
    idempotency_key: str | None,
) -> tuple[Payment, str, str, datetime]:
    """Create/reuse the intent and issue one single-use checkout capability.

    ``create_intent`` remains the only intent-creation/reuse implementation.
    This function adds the public browser capability around that authoritative
    result; it never computes an amount or changes the booking state.
    """
    if method != "razorpay":
        raise ApiError(
            "invalid_method",
            "Only Razorpay hosted checkout is available",
            status_code=422,
        )

    settings = get_settings()
    origin = public_checkout_origin()
    if settings.payment_gateway != "razorpay" or not settings.razorpay_key_id:
        raise ApiError(
            "gateway_not_configured",
            "Razorpay checkout is not configured for this environment",
            status_code=409,
        )

    payment, _client = await create_intent(
        db,
        booking=booking,
        user=user,
        method=method,
        idempotency_key=idempotency_key,
    )

    # Re-read under the same booking -> payment lock order used by capture and
    # cancellation. ``create_intent`` already holds the booking lock; taking it
    # again is harmless and gives this function the committed invoice values.
    locked_booking = await _lock_booking(db, booking.id)
    if locked_booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    booking = locked_booking

    locked_payment = await _lock_payment(db, payment.id)
    if locked_payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    payment = locked_payment

    if booking.status != "payment_pending":
        raise ApiError(
            "invalid_status", "This booking is not awaiting payment", status_code=409
        )
    if booking.total_paise <= 0:
        raise ApiError("invalid_amount", "Nothing is payable", status_code=409)
    if payment.method != "razorpay":
        raise ApiError(
            "invalid_method",
            "Only Razorpay hosted checkout is available",
            status_code=422,
        )
    if payment.status not in ACTIVE_PAYMENT_STATUSES:
        # The keyed/unkeyed paths already reject these; this guards a race
        # between intent reuse and a gateway settlement.
        raise ApiError(
            "already_paid",
            "This payment attempt is already settled or closed",
            status_code=409,
        )
    if payment.manual_reconciliation_required:
        raise ApiError(
            "already_paid",
            "This payment attempt is awaiting manual reconciliation",
            status_code=409,
        )
    if (
        payment.amount_paise != booking.total_paise
        or payment.currency != booking.currency
    ):
        raise _checkout_stale()
    if not payment.gateway_order_id:
        raise ApiError(
            "gateway_not_configured",
            "Razorpay checkout is not configured for this environment",
            status_code=409,
        )

    now = utcnow()
    await _invalidate_unused_checkout_sessions(db, payment.id)

    token = secrets.token_urlsafe(32)
    expires_at = now + timedelta(seconds=CHECKOUT_SESSION_TTL_SECONDS)
    db.add(
        PaymentCheckoutSession(
            payment_id=payment.id,
            booking_id=booking.id,
            customer_id=booking.customer_id,
            token_hash=hash_checkout_token(token),
            method="razorpay",
            amount_paise=payment.amount_paise,
            currency=payment.currency,
            expires_at=expires_at,
            created_at=now,
        )
    )
    await db.flush()

    # Token in the fragment: it never reaches the HTTP request line, access
    # logs or a Referer header. The raw token is returned only in this response.
    checkout_url = f"{origin}/pay#t={token}"
    return payment, checkout_url, token, expires_at


async def exchange_checkout_session(db: AsyncSession, *, token: str) -> dict:
    """Consume one checkout token and return only public checkout data.

    Lock order is booking -> payment -> checkout session, matching intent
    creation, capture and cancellation. The first non-locking lookup exists
    only to discover the ids; the token is revalidated after all locks are held.
    """
    if not token or len(token) > CHECKOUT_TOKEN_MAX_LENGTH:
        raise _checkout_session_invalid()

    token_hash = hash_checkout_token(token)
    found = (
        await db.execute(
            select(PaymentCheckoutSession).where(
                PaymentCheckoutSession.token_hash == token_hash
            )
        )
    ).scalar_one_or_none()
    if found is None:
        raise _checkout_session_invalid()

    booking = await _lock_booking(db, found.booking_id)
    if booking is None:
        raise _checkout_session_invalid()

    payment = await _lock_payment(db, found.payment_id)
    if payment is None:
        raise _checkout_session_invalid()

    checkout = (
        await db.execute(
            select(PaymentCheckoutSession)
            .where(PaymentCheckoutSession.id == found.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if checkout is None:
        raise _checkout_session_invalid()

    now = utcnow()
    if (
        checkout.token_hash != token_hash
        or checkout.consumed_at is not None
        or as_utc(checkout.expires_at) <= now
    ):
        raise _checkout_session_invalid()

    # Binding and current-state checks. Unknown/expired/consumed stays a
    # uniform 404; a real token whose booking or invoice moved on is a
    # structured stale conflict the caller can recover from by refetching.
    if (
        str(checkout.booking_id) != str(booking.id)
        or str(checkout.payment_id) != str(payment.id)
        or str(payment.booking_id) != str(booking.id)
        or str(booking.customer_id) != str(checkout.customer_id)
        or checkout.method != "razorpay"
        or payment.method != "razorpay"
    ):
        raise _checkout_session_invalid()

    settings = get_settings()
    if (
        settings.payment_gateway != "razorpay"
        or not settings.razorpay_key_id
        or not payment.gateway_order_id
    ):
        raise ApiError(
            "gateway_not_configured",
            "Razorpay checkout is not configured for this environment",
            status_code=409,
        )

    if payment.status not in ACTIVE_PAYMENT_STATUSES:
        raise _checkout_stale()
    if booking.status != "payment_pending":
        raise _checkout_stale()
    if (
        booking.total_paise != checkout.amount_paise
        or payment.amount_paise != checkout.amount_paise
        or booking.total_paise != payment.amount_paise
        or booking.currency != checkout.currency
        or payment.currency != checkout.currency
    ):
        raise _checkout_stale()

    # Atomic consumption: the second concurrent exchange sees this value after
    # the first commits and receives the same uniform invalid-link response.
    checkout.consumed_at = now
    await db.flush()

    return {
        "payment_id": payment.id,
        "method": payment.method,
        "amount_paise": payment.amount_paise,
        "currency": payment.currency,
        "gateway_order_id": payment.gateway_order_id,
        "razorpay_key_id": settings.razorpay_key_id,
        "expires_at": checkout.expires_at,
        "booking_reference": _booking_reference(booking.id),
    }


# ── capture ────────────────────────────────────────────────────────────────


def _reconciliation_payload(
    payment: Payment,
    booking: Booking,
    *,
    reason: str,
    gateway_payment_id: str | None,
    gateway_order_id: str | None,
    gateway_amount_paise: int | None,
    gateway_currency: str | None,
    gateway_captured_at: datetime | None = None,
    amount_source: str | None = None,
    manual_reconciliation_required: bool = False,
    conflicting_payment_id: str | None = None,
    conflicting_booking_id: str | None = None,
    previous_gateway_payment_id: str | None = None,
) -> dict:
    """Build an outbox payload that never confuses invoice and gateway money.

    ``amount_paise``/``currency`` are the values an operator should act on: the
    gateway-reported values when available, otherwise the expected invoice
    values with ``amount_source = "invoice_expected"`` and an explicit manual
    reconciliation flag. The expected invoice amounts are always retained
    alongside them.
    """
    verified = gateway_amount_paise is not None and gateway_currency is not None
    amount = gateway_amount_paise if verified else booking.total_paise
    currency = gateway_currency if verified else booking.currency
    return {
        "payment_id": str(payment.id),
        "booking_id": str(booking.id),
        "gateway_order_id": gateway_order_id or payment.gateway_order_id,
        "gateway_payment_id": gateway_payment_id or payment.gateway_payment_id,
        "amount_paise": amount,
        "currency": currency,
        "expected_amount_paise": booking.total_paise,
        "expected_currency": booking.currency,
        "payment_amount_paise": payment.amount_paise,
        "payment_currency": payment.currency,
        "gateway_amount_paise": gateway_amount_paise,
        "gateway_currency": gateway_currency,
        "gateway_captured_at": (
            gateway_captured_at.isoformat() if gateway_captured_at else None
        ),
        "amount_source": amount_source or ("gateway" if verified else "invoice_expected"),
        "manual_reconciliation_required": manual_reconciliation_required or not verified,
        "reason": reason,
        "refund_executed": False,
        "conflicting_payment_id": conflicting_payment_id,
        "conflicting_booking_id": conflicting_booking_id,
        "previous_gateway_payment_id": previous_gateway_payment_id,
    }


def _instruction_dedupe_key(
    topic: str, *, gateway_payment_id: str | None, payment_id
) -> str:
    """Stable identity for one instruction about one actual gateway charge.

    Webhook event ids are not a financial identity: Razorpay may deliver both
    ``payment.captured`` and ``order.paid`` for the same charge, with different
    event ids. Keying the outbox row by the charge itself (and the instruction
    kind) makes creation idempotent at the database level while keeping
    genuinely distinct charges as separate rows. Legacy rows without a gateway
    id fall back to the payment row, which is the strongest identity available.
    """
    charge = f"charge:{gateway_payment_id}" if gateway_payment_id else f"payment:{payment_id}"
    return f"{topic}:{charge}"


def _outbox_insert_statement(
    db: AsyncSession, *, topic: str, payload: dict, dedupe_key: str
):
    """Dialect-native INSERT ... ON CONFLICT DO NOTHING for the dedupe index.

    Only a conflict on ``uq_outbox_events_dedupe_key`` is ignored. Every other
    integrity failure (bad FK, not-null, value too long, ...) propagates
    untouched instead of being misreported as an already-recorded event. The
    statement names the exact partial index predicate so it cannot silently
    swallow a different unique constraint.
    """
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        insert = postgresql_insert
    elif dialect == "sqlite":
        insert = sqlite_insert
    else:  # pragma: no cover - the project only deploys PostgreSQL/SQLite
        raise RuntimeError(f"unsupported outbox dialect: {dialect}")
    return (
        insert(OutboxEvent)
        .values(topic=topic, payload=payload, dedupe_key=dedupe_key)
        .on_conflict_do_nothing(
            index_elements=["dedupe_key"],
            index_where=text("dedupe_key IS NOT NULL"),
        )
    )


async def _add_outbox_once(
    db: AsyncSession,
    *,
    topic: str,
    payload: dict,
    dedupe_key: str | None,
) -> bool:
    """Insert an outbox row once, relying on the partial unique index.

    Database-native ``ON CONFLICT DO NOTHING`` keeps the surrounding
    transaction usable when another delivery already inserted the same
    financial instruction, without catching unrelated integrity errors.
    Returning ``False`` means the incident was already recorded, so the caller
    can still acknowledge the webhook rather than retrying forever.
    """
    if dedupe_key is None:
        db.add(OutboxEvent(topic=topic, payload=payload, dedupe_key=None))
        await db.flush()
        return True
    statement = _outbox_insert_statement(
        db, topic=topic, payload=payload, dedupe_key=dedupe_key
    )
    result = await db.execute(statement)
    return result.rowcount == 1


async def _queue_refund(
    db: AsyncSession,
    payment: Payment,
    booking: Booking,
    *,
    reason: str,
    gateway_payment_id: str | None,
    gateway_amount_paise: int | None = None,
    gateway_currency: str | None = None,
    gateway_order_id: str | None = None,
    gateway_captured_at: datetime | None = None,
    topic: str = TOPIC_REFUND_REQUIRED,
    manual_reconciliation_required: bool = False,
) -> None:
    """Persist an actual gateway charge that cannot be settled normally.

    The status intentionally stays out of the active/settled unique predicate so
    the legitimate captured payment keeps its slot. A durable outbox event asks
    an operator/worker to refund or reconcile manually; this function never
    claims or performs the refund. The gateway-reported amount/currency and ids
    are persisted even when they disagree with the invoice.
    """
    payment.status = "refund_pending"
    payment.failure_reason = reason[:255]
    if gateway_amount_paise is not None:
        payment.gateway_amount_paise = gateway_amount_paise
    if gateway_currency is not None:
        payment.gateway_currency = gateway_currency
    if gateway_amount_paise is None or gateway_currency is None:
        # Legacy/replayed evidence is incomplete: an operator must check the
        # gateway before treating the invoice amount as collected.
        payment.manual_reconciliation_required = True
    if manual_reconciliation_required:
        payment.manual_reconciliation_required = True
    previous_gateway_payment_id = None
    conflicting_payment_id = None
    conflicting_booking_id = None
    if gateway_payment_id:
        collision = (
            await db.execute(
                select(Payment.id, Payment.booking_id)
                .where(
                    Payment.gateway_payment_id == gateway_payment_id,
                    Payment.id != payment.id,
                )
                .limit(1)
            )
        ).first()
        if collision is None:
            if (
                payment.gateway_payment_id
                and payment.gateway_payment_id != gateway_payment_id
            ):
                previous_gateway_payment_id = payment.gateway_payment_id
            payment.gateway_payment_id = gateway_payment_id
        else:
            # Another row already owns this identifier. Never erase it there;
            # keep the actual id in the outbox and identify the other row so
            # operators can tell both database records referred to the same
            # gateway charge.
            conflicting_payment_id = str(collision.id)
            conflicting_booking_id = str(collision.booking_id)
            payment.manual_reconciliation_required = True
    if gateway_captured_at is not None:
        payment.gateway_captured_at = gateway_captured_at
    payment.captured_at = payment.captured_at or utcnow()
    await db.flush()
    await _add_outbox_once(
        db,
        topic=topic,
        payload=_reconciliation_payload(
            payment,
            booking,
            reason=reason,
            gateway_payment_id=gateway_payment_id,
            gateway_order_id=gateway_order_id,
            gateway_amount_paise=gateway_amount_paise,
            gateway_currency=gateway_currency,
            gateway_captured_at=gateway_captured_at,
            manual_reconciliation_required=manual_reconciliation_required,
            conflicting_payment_id=conflicting_payment_id,
            conflicting_booking_id=conflicting_booking_id,
            previous_gateway_payment_id=previous_gateway_payment_id,
        ),
        dedupe_key=_instruction_dedupe_key(
            topic,
            gateway_payment_id=gateway_payment_id,
            payment_id=payment.id,
        ),
    )
    await db.flush()


async def _queue_extra_charge(
    db: AsyncSession,
    payment: Payment,
    booking: Booking,
    *,
    gateway_payment_id: str,
    gateway_amount_paise: int | None,
    gateway_currency: str | None,
    gateway_order_id: str | None = None,
    gateway_captured_at: datetime | None = None,
    reason: str = "extra_charge_after_settlement",
    previous_gateway_payment_id: str | None = None,
) -> None:
    """Queue a second gateway charge against an already-settled payment.

    The settled payment row is left untouched: it legitimately keeps the
    booking's active/settled slot. Only an outbox record of the extra charge is
    written so an operator can refund it. This never claims a refund happened
    and uses the gateway-reported amount/currency, not the settled row's
    invoice amount. Creation is idempotent per gateway charge so a second
    webhook type (``order.paid`` after ``payment.captured``) cannot duplicate
    the instruction.
    """
    topic = TOPIC_REFUND_REQUIRED
    await _add_outbox_once(
        db,
        topic=topic,
        payload=_reconciliation_payload(
            payment,
            booking,
            reason=reason,
            gateway_payment_id=gateway_payment_id,
            gateway_order_id=gateway_order_id,
            gateway_amount_paise=gateway_amount_paise,
            gateway_currency=gateway_currency,
            gateway_captured_at=gateway_captured_at,
            manual_reconciliation_required=(
                gateway_amount_paise is None or gateway_currency is None
            ),
            conflicting_payment_id=str(payment.id),
            conflicting_booking_id=str(booking.id),
            previous_gateway_payment_id=previous_gateway_payment_id,
        ),
        dedupe_key=_instruction_dedupe_key(
            topic,
            gateway_payment_id=gateway_payment_id,
            payment_id=payment.id,
        ),
    )
    await db.flush()


async def _record_manual_settlement_conflict(
    db: AsyncSession,
    payment: Payment,
    booking: Booking,
    *,
    reason: str,
    actor_user_id,
    actor_role: str,
    confirmed_by: str,
    gateway_payment_id: str | None = None,
    attempted_reference: str | None = None,
) -> None:
    """Persist durable evidence for a manual collection that was rejected.

    The audit row is written only when this call actually created the outbox
    instruction, so a retried/duplicated request cannot accumulate duplicate
    audit noise for the same incident. The payment itself is never modified.
    """
    resolved_gateway_payment_id = gateway_payment_id or payment.gateway_payment_id
    conflict_payload = {
        "payment_id": str(payment.id),
        "booking_id": str(booking.id),
        "method": payment.method,
        "reason": reason,
        "gateway_payment_id": resolved_gateway_payment_id,
        "gateway_order_id": payment.gateway_order_id,
        "collected_amount_paise": payment.amount_paise,
        "collected_currency": payment.currency,
        "actor_user_id": (
            str(actor_user_id) if actor_user_id is not None else None
        ),
        "actor_role": actor_role,
        "confirmed_by": confirmed_by,
        "refund_executed": False,
    }
    if attempted_reference is not None:
        # Preserve the reference the admin tried to use so an operator can see
        # exactly which transfer was rejected, without rewriting any evidence.
        conflict_payload["attempted_reference"] = attempted_reference
        conflict_payload["attempted_reference_normalized"] = (
            normalize_manual_reference(attempted_reference)
        )
    inserted = await _add_outbox_once(
        db,
        topic=TOPIC_MANUAL_SETTLEMENT_CONFLICT,
        payload=conflict_payload,
        dedupe_key=(
            f"{TOPIC_MANUAL_SETTLEMENT_CONFLICT}:{payment.id}:"
            f"{resolved_gateway_payment_id}:{actor_user_id}:"
            f"{normalize_manual_reference(attempted_reference) or ''}"
        ),
    )
    if inserted:
        db.add(
            AuditLog(
                actor_user_id=actor_user_id,
                action=TOPIC_MANUAL_SETTLEMENT_CONFLICT,
                entity_type="payment",
                entity_id=str(payment.id),
                payload=conflict_payload,
            )
        )
        await db.flush()


async def capture(
    db: AsyncSession,
    payment: Payment,
    *,
    gateway_payment_id: str | None,
    confirmed_by: str,
    amount_paise: int | None = None,
    currency: str | None = None,
    gateway_confirmed: bool = False,
    gateway_order_id: str | None = None,
    gateway_captured_at: datetime | None = None,
    manual_reference: str | None = None,
    manual_reference_normalized: str | None = None,
    actor_user_id=None,
    actor_role: str = "system",
    audit_action: str = "payment.captured",
) -> Payment:
    """Settle a payment transactionally.

    ``gateway_confirmed`` distinguishes real gateway money (webhook) from the
    fake/local, cash and QR confirmations. Only the former may be persisted as
    ``refund_pending`` when settlement is impossible. The gateway-reported
    amount, currency, ids and timestamp are persisted before any rejection
    decision, so a mismatch never loses the evidence needed to refund or
    reconcile the actual collection.
    """
    booking = await _lock_booking(db, payment.booking_id)
    if booking is None:
        raise CaptureConflict("not_found", "Booking not found", status_code=404)
    locked = await _lock_payment(db, payment.id)
    if locked is None:
        raise CaptureConflict("not_found", "Payment not found", status_code=404)
    payment = locked

    now = utcnow()
    if gateway_confirmed and gateway_captured_at is None:
        # The gateway did not send a timestamp (or the local fake path has
        # none). Record the observation time so the evidence is never lost.
        gateway_captured_at = now
    evidence: dict = {}
    if gateway_confirmed:
        if amount_paise is not None:
            evidence["gateway_amount_paise"] = amount_paise
        if currency is not None:
            evidence["gateway_currency"] = currency
        if gateway_captured_at is not None:
            evidence["gateway_captured_at"] = gateway_captured_at
        evidence.setdefault("gateway_captured_at", now)
        if gateway_order_id and not payment.gateway_order_id:
            evidence["gateway_order_id"] = gateway_order_id
        # Evidence is deliberately not applied to the row yet. A later charge
        # arriving for an already settled/refund-pending payment must never
        # overwrite the original settlement evidence; each terminal branch
        # below either records the new charge separately or applies evidence
        # only when this row is the one being settled.

    # Idempotent replay of the same successful capture.
    if payment.status in SETTLED_PAYMENT_STATUSES:
        if not gateway_confirmed and manual_reference:
            # A repeated admin QR confirmation is idempotent only when it names
            # the same transfer. Case/whitespace differences are the same
            # reference; a genuinely different one is a second manual
            # settlement attempt against an already-settled payment: record the
            # conflict durably and refuse to overwrite the original evidence.
            wanted_normalized = manual_reference_normalized or (
                normalize_manual_reference(manual_reference)
            )
            existing_normalized = payment.manual_reference_normalized or (
                normalize_manual_reference(payment.manual_reference)
            )
            if payment.manual_reference and (
                existing_normalized != wanted_normalized
            ):
                await _record_manual_settlement_conflict(
                    db,
                    payment,
                    booking,
                    reason="duplicate_manual_settlement",
                    actor_user_id=actor_user_id,
                    actor_role=actor_role,
                    confirmed_by=confirmed_by,
                    gateway_payment_id=payment.gateway_payment_id,
                    attempted_reference=manual_reference,
                )
                raise CaptureConflict(
                    "already_paid",
                    "This payment was already settled with a different reference; "
                    "the second manual attempt was recorded for review",
                    status_code=409,
                    recorded=True,
                    outcome="manual_settlement_conflict",
                )
            if not payment.manual_reference and payment.gateway_payment_id:
                # The gateway settled this payment; a manual QR confirmation is
                # a competing collection, not an idempotent replay. Record it
                # without overwriting the gateway evidence.
                await _record_manual_settlement_conflict(
                    db,
                    payment,
                    booking,
                    reason="already_settled_by_gateway",
                    actor_user_id=actor_user_id,
                    actor_role=actor_role,
                    confirmed_by=confirmed_by,
                    gateway_payment_id=payment.gateway_payment_id,
                    attempted_reference=manual_reference,
                )
                raise CaptureConflict(
                    "already_paid",
                    "This payment was already settled through the gateway; the "
                    "manual collection attempt was recorded for review",
                    status_code=409,
                    recorded=True,
                    outcome="manual_settlement_conflict",
                )
            if not payment.manual_reference:
                payment.manual_reference = manual_reference
                payment.manual_reference_normalized = wanted_normalized
                await db.flush()
                return payment
            if not payment.manual_reference_normalized:
                # Legacy row: backfill the canonical form from the same
                # reference without rewriting the preserved original. If a
                # historical duplicate already claimed it, keep this settled
                # row as-is; the migration reports duplicates separately.
                try:
                    async with db.begin_nested():
                        payment.manual_reference_normalized = wanted_normalized
                except IntegrityError:
                    await db.refresh(payment)
                    return payment
            await db.flush()
            return payment
        if gateway_confirmed:
            if (
                gateway_payment_id
                and gateway_payment_id != payment.gateway_payment_id
            ):
                # A different gateway charge against an already-settled payment
                # (including a manual cash capture followed by a webhook). Do
                # not demote the legitimate capture or overwrite its evidence;
                # queue the extra charge, once per actual gateway charge.
                await _queue_extra_charge(
                    db,
                    payment,
                    booking,
                    gateway_payment_id=gateway_payment_id,
                    gateway_amount_paise=amount_paise,
                    gateway_currency=currency,
                    gateway_order_id=gateway_order_id,
                    gateway_captured_at=gateway_captured_at,
                    previous_gateway_payment_id=payment.gateway_payment_id,
                )
            else:
                await db.flush()
            return payment
        if payment.gateway_payment_id and not gateway_payment_id:
            # The provider/admin is trying to record a manual collection for a
            # payment the gateway already settled. Reject rather than silently
            # treating a second cash/QR collection as an idempotent replay, but
            # keep durable evidence of the manual conflict for audit.
            await _record_manual_settlement_conflict(
                db,
                payment,
                booking,
                reason="already_settled_by_gateway",
                actor_user_id=actor_user_id,
                actor_role=actor_role,
                confirmed_by=confirmed_by,
                gateway_payment_id=payment.gateway_payment_id,
            )
            raise CaptureConflict(
                "already_paid",
                "This payment was already settled through the gateway; the "
                "manual collection attempt was recorded for review",
                status_code=409,
                recorded=True,
                outcome="manual_settlement_conflict",
            )
        await db.flush()
        return payment
    if payment.status in RECONCILIATION_STATUSES:
        if not gateway_confirmed:
            # A manual cash/QR collection against money that is already
            # awaiting a refund is a second, unreconciled collection. Never
            # report it as success: record durable evidence and reject. The
            # original payment status and settlement evidence stay untouched.
            await _record_manual_settlement_conflict(
                db,
                payment,
                booking,
                reason="payment_awaiting_refund",
                actor_user_id=actor_user_id,
                actor_role=actor_role,
                confirmed_by=confirmed_by,
                gateway_payment_id=payment.gateway_payment_id,
            )
            raise CaptureConflict(
                "already_paid",
                "This payment is awaiting refund/reconciliation; the manual "
                "collection attempt was recorded for review",
                status_code=409,
                recorded=True,
                outcome="manual_settlement_conflict",
            )
        if gateway_payment_id and gateway_payment_id != payment.gateway_payment_id:
            # The original charge is already awaiting refund/reconciliation.
            # This is a *second* real charge: record it as its own durable
            # instruction while leaving the original row's gateway id, amount,
            # currency and capture timestamp untouched.
            await _queue_extra_charge(
                db,
                payment,
                booking,
                gateway_payment_id=gateway_payment_id,
                gateway_amount_paise=amount_paise,
                gateway_currency=currency,
                gateway_order_id=gateway_order_id,
                reason="extra_charge_after_refund_pending",
                gateway_captured_at=gateway_captured_at,
                previous_gateway_payment_id=payment.gateway_payment_id,
            )
        await db.flush()
        return payment

    if payment.status not in ACTIVE_PAYMENT_STATUSES:
        if gateway_confirmed:
            await _queue_refund(
                db,
                payment,
                booking,
                reason="payment_not_active",
                gateway_payment_id=gateway_payment_id,
                gateway_amount_paise=amount_paise,
                gateway_currency=currency,
                gateway_order_id=gateway_order_id,
                gateway_captured_at=gateway_captured_at,
            )
            raise CaptureConflict(
                "payment_not_active",
                "Gateway captured money for a payment that was no longer active; "
                "it was recorded for refund/reconciliation",
                recorded=True,
                outcome="refund_required",
            )
        raise CaptureConflict(
            "invalid_payment", "Payment cannot be captured", status_code=409
        )

    amount_ok = (
        (amount_paise is None or amount_paise == booking.total_paise)
        and payment.amount_paise == booking.total_paise
    )
    currency_ok = (
        (currency is None or currency == booking.currency)
        and payment.currency == booking.currency
    )
    if not amount_ok or not currency_ok:
        reason = "amount_mismatch" if not amount_ok else "currency_mismatch"
        if gateway_confirmed:
            await _queue_refund(
                db,
                payment,
                booking,
                reason=reason,
                gateway_payment_id=gateway_payment_id,
                gateway_amount_paise=amount_paise,
                gateway_currency=currency,
                gateway_order_id=gateway_order_id,
                gateway_captured_at=gateway_captured_at,
            )
            raise CaptureConflict(
                reason,
                "Gateway amount or currency does not match the current invoice; "
                "the charge was recorded for refund/reconciliation",
                status_code=400,
                recorded=True,
                outcome="refund_required",
            )
        # Cash/QR/fake: persist the rejection, then let the caller commit it.
        payment.status = "failed"
        payment.failure_reason = reason
        await db.flush()
        db.add(
            OutboxEvent(
                topic="payment.capture_rejected",
                payload={
                    "payment_id": str(payment.id),
                    "booking_id": str(booking.id),
                    "reason": reason,
                },
            )
        )
        await db.flush()
        raise CaptureConflict(
            reason,
            "Captured amount or currency does not match the invoice",
            status_code=400,
            recorded=True,
            outcome=reason,
        )

    if booking.status != "payment_pending":
        if gateway_confirmed:
            await _queue_refund(
                db,
                payment,
                booking,
                reason="booking_not_payable",
                gateway_payment_id=gateway_payment_id,
                gateway_amount_paise=amount_paise,
                gateway_currency=currency,
                gateway_order_id=gateway_order_id,
                gateway_captured_at=gateway_captured_at,
            )
            raise CaptureConflict(
                "booking_not_payable",
                "The booking is no longer awaiting payment; the charge was "
                "recorded for refund/reconciliation",
                recorded=True,
                outcome="refund_required",
            )
        raise CaptureConflict(
            "invalid_status",
            "This booking is not awaiting payment",
            status_code=409,
        )

    # Another payment must not settle the same booking.
    other = await db.execute(
        select(Payment.id)
        .where(
            Payment.booking_id == booking.id,
            Payment.id != payment.id,
            Payment.status.in_(SETTLED_PAYMENT_STATUSES),
        )
        .limit(1)
    )
    if other.scalar_one_or_none() is not None:
        if gateway_confirmed:
            await _queue_refund(
                db,
                payment,
                booking,
                reason="duplicate_capture",
                gateway_payment_id=gateway_payment_id,
                gateway_amount_paise=amount_paise,
                gateway_currency=currency,
                gateway_order_id=gateway_order_id,
                gateway_captured_at=gateway_captured_at,
            )
            raise CaptureConflict(
                "duplicate_capture",
                "This booking was already paid; the extra charge was recorded "
                "for refund/reconciliation",
                recorded=True,
                outcome="refund_required",
            )
        raise CaptureConflict(
            "already_paid",
            "This booking already has a captured payment",
            status_code=409,
        )

    # A gateway payment id is unique; a collision means a duplicate identifier,
    # not necessarily a second collection. Preserve both references in a
    # reconciliation event and require a human to verify before refunding.
    if gateway_payment_id:
        collision = await db.execute(
            select(Payment.id, Payment.booking_id)
            .where(
                Payment.gateway_payment_id == gateway_payment_id,
                Payment.id != payment.id,
            )
            .limit(1)
        )
        collision_row = collision.first()
        if collision_row is not None:
            if gateway_confirmed:
                await _queue_refund(
                    db,
                    payment,
                    booking,
                    reason="duplicate_gateway_payment_id",
                    gateway_payment_id=gateway_payment_id,
                    gateway_amount_paise=amount_paise,
                    gateway_currency=currency,
                    gateway_order_id=gateway_order_id,
                    gateway_captured_at=gateway_captured_at,
                    topic=TOPIC_RECONCILIATION_REQUIRED,
                    manual_reconciliation_required=True,
                )
                raise CaptureConflict(
                    "duplicate_gateway_payment_id",
                    "This gateway payment id is already recorded; the charge "
                    "was queued for reconciliation",
                    recorded=True,
                    outcome="reconciliation_required",
                )
            raise CaptureConflict(
                "duplicate_gateway_payment",
                "Gateway payment id already recorded",
                status_code=409,
            )

    wanted_reference = (
        manual_reference_normalized
        or normalize_manual_reference(manual_reference)
        if manual_reference
        else None
    )

    # A real UPI/bank transfer must settle at most one payment. The partial
    # unique index is the authority; this pre-check gives the common case a
    # clear, localised conflict instead of a database error. The booking and
    # payment rows are locked here, but another booking's payment is not, so
    # the index still has to catch a true concurrent reuse (see below).
    if wanted_reference:
        reuse = await db.execute(
            select(Payment.id, Payment.booking_id)
            .where(
                Payment.manual_reference_normalized == wanted_reference,
                Payment.id != payment.id,
            )
            .limit(1)
        )
        reuse_row = reuse.first()
        if reuse_row is not None:
            await _record_manual_settlement_conflict(
                db,
                payment,
                booking,
                reason="duplicate_manual_reference",
                actor_user_id=actor_user_id,
                actor_role=actor_role,
                confirmed_by=confirmed_by,
                gateway_payment_id=payment.gateway_payment_id,
                attempted_reference=manual_reference,
            )
            raise CaptureConflict(
                "manual_reference_conflict",
                "This UPI/bank reference was already used to settle another "
                "payment; the attempt was recorded for review",
                status_code=409,
                recorded=True,
                outcome="manual_reference_conflict",
            )

    values = {
        "status": "captured",
        "gateway_payment_id": gateway_payment_id or payment.gateway_payment_id,
        "captured_at": now,
    }
    if manual_reference:
        values["manual_reference"] = manual_reference
        values["manual_reference_normalized"] = wanted_reference
    values.update(evidence)
    try:
        async with db.begin_nested():
            result = await db.execute(
                update(Payment)
                .where(
                    Payment.id == payment.id,
                    Payment.status.in_(ACTIVE_PAYMENT_STATUSES),
                )
                .values(**values)
                .execution_options(synchronize_session=False)
            )
    except IntegrityError as exc:
        if not wanted_reference or not _is_manual_reference_violation(exc):
            raise
        # A competing settlement claimed the same normalized reference after
        # our pre-check. The savepoint is rolled back; record durable evidence
        # and ask the caller to commit that evidence without settling twice.
        await _record_manual_settlement_conflict(
            db,
            payment,
            booking,
            reason="duplicate_manual_reference",
            actor_user_id=actor_user_id,
            actor_role=actor_role,
            confirmed_by=confirmed_by,
            gateway_payment_id=payment.gateway_payment_id,
            attempted_reference=manual_reference,
        )
        raise CaptureConflict(
            "manual_reference_conflict",
            "This UPI/bank reference was already used to settle another "
            "payment; the attempt was recorded for review",
            status_code=409,
            recorded=True,
            outcome="manual_reference_conflict",
        ) from None
    if result.rowcount != 1:
        await db.refresh(payment)
        if payment.status in SETTLED_PAYMENT_STATUSES:
            return payment
        raise CaptureConflict(
            "invalid_payment", "Payment cannot be captured", status_code=409
        )
    await db.refresh(payment)

    # Only the first capture reaches here: the payment and booking rows are
    # locked, so completion and its outbox event happen exactly once.
    await transition(
        db,
        booking,
        "completed",
        "system",
        user_id=actor_user_id,
        note=f"payment captured ({confirmed_by})",
        event_actor_role=actor_role,
    )
    db.add(
        OutboxEvent(
            topic="booking.completed",
            payload={"booking_id": str(booking.id), "payment_id": str(payment.id)},
        )
    )
    db.add(
        AuditLog(
            actor_user_id=actor_user_id,
            action=audit_action,
            entity_type="payment",
            entity_id=str(payment.id),
            payload={
                "payment_id": str(payment.id),
                "booking_id": str(booking.id),
                "method": payment.method,
                "amount_paise": payment.amount_paise,
                "currency": payment.currency,
                "gateway_order_id": payment.gateway_order_id,
                "gateway_payment_id": payment.gateway_payment_id,
                "gateway_amount_paise": payment.gateway_amount_paise,
                "gateway_currency": payment.gateway_currency,
                "manual_reference": payment.manual_reference,
                "confirmed_by": confirmed_by,
                "actor_role": actor_role,
            },
        )
    )
    await db.flush()
    return payment


# ── settlement methods ─────────────────────────────────────────────────────


async def confirm_cash(
    db: AsyncSession, payment: Payment, *, provider_user_id
) -> Payment:
    booking = await db.get(Booking, payment.booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    provider = (
        await db.get(Provider, booking.provider_id) if booking.provider_id else None
    )
    if provider is None or str(booking.provider_id) != str(provider.id):
        raise ApiError(
            "forbidden", "Only the assigned provider can record cash", status_code=403
        )
    if str(provider.owner_user_id) != str(provider_user_id):
        member = await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == provider.id,
                ProviderMember.user_id == provider_user_id,
            )
        )
        if member.scalar_one_or_none() is None:
            raise ApiError(
                "forbidden",
                "Only the assigned provider can record cash",
                status_code=403,
            )
    if payment.method != "cash":
        raise ApiError(
            "invalid_payment",
            "Only cash payments can be confirmed",
            status_code=409,
        )
    return await capture(
        db,
        payment,
        gateway_payment_id=None,
        confirmed_by="provider_cash",
        gateway_confirmed=False,
        actor_user_id=provider_user_id,
        actor_role="provider",
        audit_action="payment.cash_confirmed",
    )


async def cancel_intent(
    db: AsyncSession, payment: Payment, *, customer_user_id
) -> Payment:
    """Cancel an unpaid intent so the booking is not locked to one method.

    Only the booking's customer may cancel. The booking row is locked first,
    then the payment row, matching capture's lock order: a cancellation racing
    a capture therefore serialises instead of silently discarding money. A
    captured/refund row is never cancelled. Repeating the cancellation returns
    the already-closed row unchanged (idempotent).
    """
    booking = await db.get(Booking, payment.booking_id)
    if booking is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    if str(booking.customer_id) != str(customer_user_id):
        raise ApiError(
            "forbidden",
            "Only the customer can cancel a payment attempt",
            status_code=403,
        )

    locked_booking = await _lock_booking(db, booking.id)
    if locked_booking is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    locked = await _lock_payment(db, payment.id)
    if locked is None:
        raise ApiError("not_found", "Payment not found", status_code=404)
    payment = locked

    if payment.status in CLOSED_PAYMENT_STATUSES:
        return payment
    if payment.status in RECONCILIATION_STATUSES or payment.status in (
        SETTLED_PAYMENT_STATUSES
    ):
        raise ApiError(
            "already_paid",
            "This payment is already settled or awaiting reconciliation and "
            "cannot be cancelled",
            status_code=409,
        )
    if payment.status not in ACTIVE_PAYMENT_STATUSES:
        raise ApiError(
            "invalid_payment", "This payment cannot be cancelled", status_code=409
        )

    previous_status = payment.status
    payment.status = "cancelled"
    payment.failure_reason = "cancelled_by_customer"
    db.add(
        AuditLog(
            actor_user_id=customer_user_id,
            action="payment.cancelled_by_customer",
            entity_type="payment",
            entity_id=str(payment.id),
            payload={
                "payment_id": str(payment.id),
                "booking_id": str(payment.booking_id),
                "method": payment.method,
                "previous_status": previous_status,
                "gateway_order_id": payment.gateway_order_id,
                "refund_executed": False,
            },
        )
    )
    await db.flush()
    return payment


async def confirm_qr_admin(
    db: AsyncSession,
    payment: Payment,
    *,
    admin_user_id,
    amount_paise: int,
    upi_reference: str,
) -> Payment:
    """Settle a QR/UPI intent with admin-verified evidence.

    The customer tapping "I paid" is deliberately not sufficient (V1 flaw P-3).
    An admin must first verify the transfer in the provider's bank/UPI account,
    then submit the exact server-owned invoice amount and the bank/UPI
    transaction reference. The amount and currency are re-checked here, and the
    reference is persisted on the payment plus in the audit log. No refund or
    money movement happens in this function.
    """
    if payment.method != "qr":
        raise ApiError(
            "invalid_payment", "Only QR payments use this endpoint", status_code=409
        )
    booking = await db.get(Booking, payment.booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    # Only an active attempt needs the amount check up-front. A closed attempt
    # is rejected by ``capture`` with its own terminal-state error, and a
    # settled one is an idempotent replay keyed by the reference.
    if payment.status in ACTIVE_PAYMENT_STATUSES:
        if (
            amount_paise != booking.total_paise
            or payment.amount_paise != booking.total_paise
        ):
            raise ApiError(
                "amount_mismatch",
                "The confirmed amount does not match the current invoice",
                status_code=400,
            )
        if payment.currency != booking.currency:
            raise ApiError(
                "currency_mismatch",
                "The payment currency does not match the invoice",
                status_code=400,
            )
    return await capture(
        db,
        payment,
        gateway_payment_id=None,
        confirmed_by="admin_qr",
        gateway_confirmed=False,
        amount_paise=amount_paise,
        currency=booking.currency,
        manual_reference=upi_reference,
        actor_user_id=admin_user_id,
        actor_role="admin",
        audit_action="payment.qr_confirmed",
    )


# ── Razorpay webhooks ──────────────────────────────────────────────────────


def verify_webhook_signature(body: bytes, signature: str) -> bool:
    settings = get_settings()
    if not settings.razorpay_webhook_secret:
        return False
    if not isinstance(signature, str) or not signature:
        return False
    try:
        candidate = signature.encode("ascii")
    except (UnicodeEncodeError, AttributeError):
        # Starlette decodes headers as text; a non-ASCII byte sequence is not a
        # valid hex HMAC and must never raise inside the request handler.
        return False
    expected = hmac.new(
        settings.razorpay_webhook_secret.encode(), body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected.encode("ascii"), candidate)


async def _claim_event(
    db: AsyncSession,
    *,
    event_id: str,
    event_type: str,
    order_id: str | None,
    gateway_payment_id: str | None,
) -> PaymentWebhookEvent | None:
    """Return a claimable event row, or ``None`` if it was already handled."""
    existing = (
        await db.execute(
            select(PaymentWebhookEvent)
            .where(PaymentWebhookEvent.event_id == event_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if existing is None:
        event = PaymentWebhookEvent(
            event_id=event_id,
            event_type=event_type,
            gateway_order_id=order_id,
            gateway_payment_id=gateway_payment_id,
            status="pending",
        )
        try:
            async with db.begin_nested():
                db.add(event)
                await db.flush()
        except IntegrityError:
            with contextlib.suppress(Exception):
                db.expunge(event)
            existing = (
                await db.execute(
                    select(PaymentWebhookEvent)
                    .where(PaymentWebhookEvent.event_id == event_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).scalar_one_or_none()
            if existing is None:
                raise
            event = existing
        else:
            return event
    if existing.status in {"processed", "ignored"}:
        return None
    return existing


async def _record_event(
    db: AsyncSession,
    *,
    event_id: str,
    event_type: str,
    order_id: str | None,
    gateway_payment_id: str | None,
    status: str,
    outcome: str,
) -> bool:
    """Insert a terminal/durable event record once. Returns whether we won."""
    existing = (
        await db.execute(
            select(PaymentWebhookEvent)
            .where(PaymentWebhookEvent.event_id == event_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return False
    event = PaymentWebhookEvent(
        event_id=event_id,
        event_type=event_type,
        gateway_order_id=order_id,
        gateway_payment_id=gateway_payment_id,
        status=status,
        outcome=outcome,
        processed_at=utcnow() if status in {"processed", "ignored"} else None,
    )
    try:
        async with db.begin_nested():
            db.add(event)
            await db.flush()
    except IntegrityError:
        with contextlib.suppress(Exception):
            db.expunge(event)
        return False
    return True


async def handle_razorpay_webhook(
    db: AsyncSession, *, event_id: str, payload: dict
) -> WebhookResult:
    event_type = payload.get("event", "")
    entity = payload.get("payload", {}).get("payment", {}).get("entity", {})
    order_id = entity.get("order_id")
    gateway_payment_id = entity.get("id")
    amount = entity.get("amount")
    currency = entity.get("currency")
    captured_epoch = entity.get("created_at")
    gateway_captured_at = None
    if isinstance(captured_epoch, (int, float)) and not isinstance(
        captured_epoch, bool
    ):
        with contextlib.suppress(ValueError, OverflowError, OSError):
            gateway_captured_at = datetime.fromtimestamp(captured_epoch, tz=UTC)

    if event_type not in {"payment.captured", "order.paid"}:
        await _record_event(
            db,
            event_id=event_id,
            event_type=str(event_type)[:80],
            order_id=order_id if isinstance(order_id, str) else None,
            gateway_payment_id=(
                gateway_payment_id if isinstance(gateway_payment_id, str) else None
            ),
            status="ignored",
            outcome="unsupported_event",
        )
        return WebhookResult("ignored", processed=False)

    if (
        not isinstance(order_id, str)
        or not isinstance(gateway_payment_id, str)
        or not isinstance(amount, int)
        or isinstance(amount, bool)
        or not isinstance(currency, str)
    ):
        # The signature is valid, so redelivery cannot repair a malformed
        # payload. Record it as terminal and queue a durable operator signal
        # instead of retrying forever.
        recorded = await _record_event(
            db,
            event_id=event_id,
            event_type=str(event_type)[:80],
            order_id=order_id if isinstance(order_id, str) else None,
            gateway_payment_id=(
                gateway_payment_id if isinstance(gateway_payment_id, str) else None
            ),
            status="ignored",
            outcome="malformed_payload",
        )
        if recorded:
            db.add(
                OutboxEvent(
                    topic=TOPIC_WEBHOOK_MALFORMED,
                    payload={
                        "event_id": event_id,
                        "event_type": str(event_type)[:80],
                        "gateway_order_id": (
                            order_id if isinstance(order_id, str) else None
                        ),
                        "gateway_payment_id": (
                            gateway_payment_id
                            if isinstance(gateway_payment_id, str)
                            else None
                        ),
                        "reason": "malformed_payload",
                    },
                )
            )
            await db.flush()
        return WebhookResult("ignored", processed=False)

    event = await _claim_event(
        db,
        event_id=event_id,
        event_type=event_type,
        order_id=order_id,
        gateway_payment_id=gateway_payment_id,
    )
    if event is None:
        return WebhookResult("duplicate", processed=True)

    result = await db.execute(
        select(Payment)
        .where(Payment.gateway_order_id == order_id)
        .order_by(Payment.created_at.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )
    payment = result.scalar_one_or_none()
    if payment is None:
        # A signed webhook can legitimately arrive just before the intent
        # transaction commits. We redeliver a few times inside a short grace
        # window, then move the event to a terminal, auditable state and
        # acknowledge it. The event row, its delivery counters and the outbox
        # rows preserve the evidence; nothing is discarded and no payment is
        # ever marked successful.
        now = utcnow()
        first_seen = as_utc(event.created_at) or now
        first_observation = event.outcome != "unknown_order"
        event.attempts = (event.attempts or 0) + 1
        event.last_seen_at = now
        event.outcome = "unknown_order"
        if first_observation:
            db.add(
                OutboxEvent(
                    topic=TOPIC_WEBHOOK_UNMATCHED,
                    payload={
                        "event_id": event_id,
                        "event_type": event_type,
                        "gateway_order_id": order_id,
                    },
                )
            )
        age_seconds = (now - first_seen).total_seconds()
        exhausted = (
            event.attempts >= WEBHOOK_UNMATCHED_MAX_ATTEMPTS
            or age_seconds >= WEBHOOK_UNMATCHED_GRACE_SECONDS
        )
        if exhausted:
            event.status = "ignored"
            event.processed_at = now
            db.add(
                OutboxEvent(
                    topic=TOPIC_WEBHOOK_UNKNOWN_ORDER,
                    payload={
                        "event_id": event_id,
                        "event_type": event_type,
                        "gateway_order_id": order_id,
                        "gateway_payment_id": gateway_payment_id,
                        "attempts": event.attempts,
                        "first_seen_at": first_seen.isoformat(),
                        "last_seen_at": now.isoformat(),
                        "terminal": True,
                        "reason": "unmatched_order_retry_exhausted",
                    },
                )
            )
            await db.flush()
            return WebhookResult("unknown_order", processed=False)
        await db.flush()
        return WebhookResult("pending", processed=False)

    try:
        await capture(
            db,
            payment,
            gateway_payment_id=gateway_payment_id,
            confirmed_by="razorpay_webhook",
            amount_paise=amount,
            currency=currency,
            gateway_confirmed=True,
            gateway_order_id=order_id,
            gateway_captured_at=gateway_captured_at,
            actor_user_id=None,
            actor_role="system",
            audit_action="payment.gateway_captured",
        )
    except CaptureConflict as exc:
        # A recorded conflict has durably written its rejection/reconciliation
        # evidence, so the event is terminal. An unrecorded conflict (e.g. a
        # concurrent removal) is left pending so redelivery can retry it.
        retry = not exc.recorded
        event.status = "pending" if retry else "processed"
        event.outcome = exc.outcome
        event.processed_at = None if retry else utcnow()
        await db.flush()
        if retry:
            return WebhookResult("pending", processed=False)
        return WebhookResult(exc.outcome, processed=True)

    event.status = "processed"
    event.outcome = "captured"
    event.processed_at = utcnow()
    await db.flush()
    return WebhookResult("processed", processed=True)


IST_OFFSET = timedelta(hours=5, minutes=30)


def _normalize_refund_reference(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = " ".join(value.strip().split())
    return cleaned.upper() if cleaned else None


async def request_or_record_refund(
    db: AsyncSession,
    payment_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID,
    reason: str,
    refund_reference: str | None = None,
    attestation_confirmed: bool = False,
) -> tuple[Payment, str]:
    """Queue a refund instruction or record an audited manual attestation.

    Security invariants:
    - Locks the payment row with ``SELECT ... FOR UPDATE`` on PostgreSQL.
    - Never claims a refund was verified by Razorpay unless an authoritative
      gateway refund verification path executes (not simulated here).
    - Manual attestation requires BOTH ``attestation_confirmed=True`` and a
      non-empty ``refund_reference`` persisted uniquely via
      ``uq_payments_refund_reference_normalized``.
    """
    cleaned_reason = reason.strip()
    if len(cleaned_reason) < 3:
        raise ApiError(
            "validation_error",
            "Refund reason must be at least 3 characters",
            status_code=422,
        )
    raw_ref = (refund_reference or "").strip() or None
    norm_ref = _normalize_refund_reference(raw_ref)

    stmt = select(Payment).where(Payment.id == payment_id)
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()
    payment = (await db.execute(stmt)).scalar_one_or_none()
    if payment is None:
        raise ApiError("not_found", "Payment not found", status_code=404)

    if payment.status not in ("captured", "refund_pending"):
        raise ApiError(
            "invalid_payment_state",
            f"Cannot refund a payment in status '{payment.status}'",
            status_code=409,
        )

    if norm_ref is None:
        if payment.status == "refund_pending":
            return payment, "already_refund_pending"
        payment.status = "refund_pending"
        payment.manual_reconciliation_required = True
        payment.failure_reason = cleaned_reason[:255]
        dedupe = f"refund_req:{payment.id}"
        existing_event = (
            await db.execute(
                select(OutboxEvent).where(OutboxEvent.dedupe_key == dedupe)
            )
        ).scalar_one_or_none()
        if existing_event is None:
            try:
                async with db.begin_nested():
                    db.add(
                        OutboxEvent(
                            topic=TOPIC_REFUND_REQUIRED,
                            dedupe_key=dedupe,
                            payload={
                                "payment_id": str(payment.id),
                                "booking_id": str(payment.booking_id),
                                "amount_paise": int(payment.amount_paise),
                                "currency": payment.currency,
                                "reason": cleaned_reason,
                                "requested_by": str(actor_user_id),
                            },
                        )
                    )
                    await db.flush()
            except IntegrityError:
                pass
        db.add(
            AuditLog(
                actor_user_id=actor_user_id,
                action="payment.refund_requested",
                entity_type="payment",
                entity_id=str(payment.id),
                payload={
                    "booking_id": str(payment.booking_id),
                    "amount_paise": int(payment.amount_paise),
                    "reason": cleaned_reason,
                },
            )
        )
        await db.flush()
        return payment, "refund_pending"

    if not attestation_confirmed:
        raise ApiError(
            "refund_attestation_required",
            "Confirm manual attestation before recording an external refund reference",
            status_code=422,
        )

    existing_ref = (
        await db.execute(
            select(Payment.id).where(
                Payment.refund_reference_normalized == norm_ref,
                Payment.id != payment.id,
            )
        )
    ).scalar_one_or_none()
    if existing_ref is not None:
        raise ApiError(
            "duplicate_refund_reference",
            "This refund reference is already recorded on another payment",
            status_code=409,
        )

    payment.status = "refunded"
    payment.refunded_at = utcnow()
    payment.refund_reference = raw_ref
    payment.refund_reference_normalized = norm_ref
    payment.refund_source = "manual_attestation"
    payment.refund_attested_by_user_id = actor_user_id
    payment.manual_reconciliation_required = False
    payment.failure_reason = cleaned_reason[:255]
    try:
        async with db.begin_nested():
            await db.flush()
    except IntegrityError as exc:
        raise ApiError(
            "duplicate_refund_reference",
            "This refund reference is already recorded on another payment",
            status_code=409,
        ) from exc

    db.add(
        AuditLog(
            actor_user_id=actor_user_id,
            action="payment.refund_manually_attested",
            entity_type="payment",
            entity_id=str(payment.id),
            payload={
                "booking_id": str(payment.booking_id),
                "amount_paise": int(payment.amount_paise),
                "refund_reference": raw_ref,
                "refund_reference_normalized": norm_ref,
                "refund_source": "manual_attestation",
                "reason": cleaned_reason,
            },
        )
    )
    await db.flush()
    return payment, "refund_manually_attested"


async def daily_payment_summary(
    db: AsyncSession, *, day_iso: str | None = None
) -> dict:
    """Aggregate integer-paise payment totals for one IST calendar day.

    Date semantics:
    - ``captured`` uses ``Payment.captured_at`` (settlement date).
    - ``refunded`` uses ``Payment.refunded_at`` (refund date).
    - ``created`` / ``pending`` / ``failed`` / ``cancelled`` / ``refund_pending``
      use ``Payment.created_at``.
    """
    from datetime import date as date_type

    if day_iso:
        try:
            target = date_type.fromisoformat(day_iso)
        except ValueError as exc:
            raise ApiError(
                "validation_error",
                "date must use YYYY-MM-DD format",
                status_code=422,
            ) from exc
    else:
        target = (utcnow() + IST_OFFSET).date()

    window_start_utc = datetime(
        target.year, target.month, target.day, tzinfo=UTC
    ) - IST_OFFSET
    window_end_utc = window_start_utc + timedelta(days=1)

    captured_rows = list(
        (
            await db.execute(
                select(Payment).where(
                    Payment.status == "captured",
                    Payment.captured_at.is_not(None),
                    Payment.captured_at >= window_start_utc,
                    Payment.captured_at < window_end_utc,
                )
            )
        ).scalars()
    )
    captured_missing_ts = len(
        list(
            (
                await db.execute(
                    select(Payment.id).where(
                        Payment.status == "captured",
                        Payment.captured_at.is_(None),
                    )
                )
            ).scalars()
        )
    )
    refunded_rows = list(
        (
            await db.execute(
                select(Payment).where(
                    Payment.status == "refunded",
                    Payment.refunded_at.is_not(None),
                    Payment.refunded_at >= window_start_utc,
                    Payment.refunded_at < window_end_utc,
                )
            )
        ).scalars()
    )
    non_settled_rows = list(
        (
            await db.execute(
                select(Payment).where(
                    Payment.status.notin_(("captured", "refunded")),
                    Payment.created_at >= window_start_utc,
                    Payment.created_at < window_end_utc,
                )
            )
        ).scalars()
    )

    by_status: dict[str, dict[str, int]] = {}
    by_method_captured: dict[str, dict[str, int]] = {}
    manual_reconciliation_count = 0
    gateway_amount_mismatch_count = 0

    for item in [*captured_rows, *refunded_rows, *non_settled_rows]:
        amount = int(item.amount_paise)
        bucket = by_status.setdefault(item.status, {"count": 0, "amount_paise": 0})
        bucket["count"] += 1
        bucket["amount_paise"] += amount
        if item.manual_reconciliation_required:
            manual_reconciliation_count += 1
        if (
            item.gateway_amount_paise is not None
            and int(item.gateway_amount_paise) != amount
        ):
            gateway_amount_mismatch_count += 1

    for item in captured_rows:
        amount = int(item.amount_paise)
        m_bucket = by_method_captured.setdefault(
            item.method, {"count": 0, "amount_paise": 0}
        )
        m_bucket["count"] += 1
        m_bucket["amount_paise"] += amount

    return {
        "date": target.isoformat(),
        "timezone": "Asia/Kolkata",
        "window_start_utc": window_start_utc.isoformat(),
        "window_end_utc": window_end_utc.isoformat(),
        "currency": "INR",
        "aggregation_semantics": {
            "captured": "captured_at",
            "refunded": "refunded_at",
            "other_statuses": "created_at",
        },
        "total_payments": len(captured_rows) + len(refunded_rows) + len(non_settled_rows),
        "by_status": by_status,
        "by_method_captured": by_method_captured,
        "manual_reconciliation_count": manual_reconciliation_count,
        "gateway_amount_mismatch_count": gateway_amount_mismatch_count,
        "captured_without_timestamp_count": captured_missing_ts,
    }
