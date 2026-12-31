"""Booking lifecycle: create, dispatch, accept, transition, finalize, review."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import and_, exists, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import as_utc, utcnow
from app.domain import booking_state, scheduling
from app.domain.geo import haversine_m, is_within_service_area, parse_service_area
from app.domain.pricing import CancellationContext, build_quote
from app.domain.taxonomy import (
    ServiceExpertiseMissingError,
    UnknownServiceError,
    assert_known_issue,
    assert_known_service,
    dispatch_expertise,
    estimate_band_paise,
)
from app.models import (
    Booking,
    BookingEvent,
    BookingOffer,
    OutboxEvent,
    Payment,
    Provider,
    Review,
    User,
    Vehicle,
)
from app.schemas import BookingIn, EstimateIn, EstimateOut, ReviewOut
from app.services.providers import search_providers


async def _enqueue_notification(
    db: AsyncSession,
    *,
    topic: str,
    user_id,
    title: str,
    body: str,
    booking_id,
    dedupe_key: str,
) -> None:
    """Queue a transactional notification outbox event with durable dedupe."""
    existing = (
        await db.execute(
            select(OutboxEvent.id).where(OutboxEvent.dedupe_key == dedupe_key)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return
    db.add(
        OutboxEvent(
            topic=topic,
            dedupe_key=dedupe_key[:255],
            payload={
                "user_id": str(user_id),
                "booking_id": str(booking_id),
                "title": title[:120],
                "body": body[:500],
            },
        )
    )


async def _offer_notification_recipients(
    db: AsyncSession, match_provider_id
) -> list:
    row = await db.get(Provider, match_provider_id)
    if row is None:
        return []
    return [row.owner_user_id]


async def _vehicle_for_customer(
    db: AsyncSession, vehicle_id, customer_id
) -> Vehicle:
    vehicle = await db.get(Vehicle, vehicle_id)
    if vehicle is None or str(vehicle.owner_user_id) != str(customer_id):
        raise ApiError("vehicle_not_found", "Vehicle not found", status_code=404)
    return vehicle


def _validate_taxonomy(issue_tag: str | None, service_id: str | None) -> None:
    if issue_tag:
        try:
            assert_known_issue(issue_tag)
        except Exception as exc:
            raise ApiError("unknown_issue", "Unknown issue tag", status_code=422) from exc
    if service_id:
        try:
            assert_known_service(service_id)
        except UnknownServiceError as exc:
            raise ApiError("unknown_service", "Unknown service", status_code=422) from exc
    # Dispatch needs one resolvable expertise. A service that is unknown or
    # maps to no expertise must be rejected here, before a booking exists that
    # could never be offered to the right providers.
    try:
        dispatch_expertise(issue_tag, service_id)
    except UnknownServiceError as exc:
        raise ApiError(
            "unknown_service",
            "Unknown service",
            status_code=422,
            details={"service_id": service_id},
        ) from exc
    except ServiceExpertiseMissingError as exc:
        raise ApiError(
            "service_not_dispatchable",
            "This service has no provider expertise mapping yet",
            status_code=422,
            details={"service_id": service_id},
        ) from exc


async def create_booking(
    db: AsyncSession, customer: User, payload: BookingIn
) -> Booking:
    # A retried "confirm" (a double tap, or a network retry after a timeout)
    # must not open a second job. The client sends a request id; if we have
    # already created a booking for it under this customer, return that one.
    existing = await _existing_booking_for_request(
        db, customer.id, payload.client_request_id
    )
    if existing is not None:
        return existing

    await _vehicle_for_customer(db, payload.vehicle_id, customer.id)
    _validate_taxonomy(payload.issue_tag, payload.service_id)
    _assert_in_service_area(payload.lat, payload.lon)
    _assert_supported_schedule(payload.scheduled_at)

    booking = Booking(
        customer_id=customer.id,
        client_request_id=payload.client_request_id,
        vehicle_id=payload.vehicle_id,
        status="searching",
        issue_tag=payload.issue_tag,
        service_id=payload.service_id,
        description=payload.description,
        location_lat=payload.lat,
        location_lon=payload.lon,
        address=payload.address,
        scheduled_at=payload.scheduled_at,
    )
    db.add(booking)
    try:
        await db.flush()
    except IntegrityError:
        # The concurrent request committed first. Roll back the failed insert
        # and return the booking that already exists.
        await db.rollback()
        existing = await _existing_booking_for_request(
            db, customer.id, payload.client_request_id
        )
        if existing is None:
            raise
        return existing

    await _event(db, booking, actor_user_id=customer.id, actor_role="customer", note="created")
    await dispatch_offers(db, booking)
    return booking


def _service_area() -> tuple[float, float, float, float]:
    return parse_service_area(get_settings().geocoder_service_area)


def _assert_in_service_area(lat: float, lon: float) -> None:
    if not is_within_service_area(lat, lon, _service_area()):
        raise ApiError(
            "out_of_area",
            "That location is outside our current Coimbatore service area",
            status_code=422,
        )


def _assert_supported_schedule(scheduled_at: datetime | None) -> None:
    """Reject a scheduled instant that cannot fit a full acceptance window.

    The lead time is derived from ``offer_ttl_minutes`` (two windows: one for
    the provider to act, one to expire before the slot), so changing the TTL
    changes the product policy in one place. The error is structured so a client
    can show the exact minimum instead of a generic validation failure.
    """
    if scheduled_at is None:
        return
    settings = get_settings()
    lead = scheduling.minimum_scheduling_lead(settings.offer_ttl_minutes)
    scheduled = as_utc(scheduled_at)
    if scheduled is None:
        return
    if scheduled - utcnow() < lead:
        minutes = int(lead.total_seconds() // 60)
        raise ApiError(
            "scheduled_too_soon",
            (
                f"Scheduled bookings need at least {minutes} minutes of notice "
                "so providers have a full acceptance window"
            ),
            status_code=422,
            details={
                "scheduled_at": scheduled.astimezone(UTC).isoformat(),
                "minimum_lead_minutes": minutes,
                "offer_ttl_minutes": settings.offer_ttl_minutes,
            },
        )


async def _existing_booking_for_request(
    db: AsyncSession, customer_id, client_request_id: str | None
) -> Booking | None:
    if not client_request_id:
        return None
    result = await db.execute(
        select(Booking).where(
            Booking.customer_id == customer_id,
            Booking.client_request_id == client_request_id,
        )
    )
    return result.scalar_one_or_none()


async def estimate_booking(
    db: AsyncSession, customer: User, payload: EstimateIn
) -> EstimateOut:
    """Return an honest pre-booking band. Never a confirmed invoice.

    The band is derived entirely on the server: the taxonomy supplies the
    service range, the nearest matching available provider supplies the lower
    bound of the travel distance and the dispatch radius supplies the upper
    bound. Pricing (convenience fee, distance, GST) is computed with the same
    ``build_quote`` used for the final invoice, so the estimate and the invoice
    can never disagree on how money is computed.
    """
    if payload.vehicle_id is not None:
        await _vehicle_for_customer(db, payload.vehicle_id, customer.id)
    _validate_taxonomy(payload.issue_tag, payload.service_id)
    _assert_in_service_area(payload.lat, payload.lon)
    _assert_supported_schedule(payload.scheduled_at)

    settings = get_settings()
    area = _service_area()
    band_min, band_max = estimate_band_paise(payload.issue_tag, payload.service_id)

    matches = await search_providers(
        db,
        lat=payload.lat,
        lon=payload.lon,
        issue_tag=payload.issue_tag,
        service_id=payload.service_id,
        limit=1,
    )
    nearest = matches[0].distance_m if matches else None

    radius_m = settings.search_radius_km * 1000.0
    distance_min = 0.0 if nearest is None else min(float(nearest), radius_m)
    distance_max = max(distance_min, radius_m)

    service_at = payload.scheduled_at or utcnow()
    low = build_quote(
        service_paise=band_min, distance_m=distance_min, service_at=service_at
    )
    high = build_quote(
        service_paise=band_max, distance_m=distance_max, service_at=service_at
    )

    return EstimateOut(
        issue_tag=payload.issue_tag,
        service_id=payload.service_id,
        service_paise_min=band_min,
        service_paise_max=band_max,
        distance_km_min=low.distance_km,
        distance_km_max=high.distance_km,
        distance_rate_paise_per_km=low.distance_rate_paise_per_km,
        distance_fee_paise_min=low.distance_fee_paise,
        distance_fee_paise_max=high.distance_fee_paise,
        convenience_fee_paise=low.convenience_fee_paise,
        gst_rate_bp=low.gst_rate_bp,
        gst_paise_min=low.gst_paise,
        gst_paise_max=high.gst_paise,
        subtotal_paise_min=low.subtotal_paise,
        subtotal_paise_max=high.subtotal_paise,
        total_paise_min=low.total_paise,
        total_paise_max=high.total_paise,
        is_night=low.is_night,
        provider_available=nearest is not None,
        nearest_provider_distance_m=nearest,
        search_radius_km=settings.search_radius_km,
        service_area_min_lat=area[0],
        service_area_max_lat=area[1],
        service_area_min_lon=area[2],
        service_area_max_lon=area[3],
        scheduled_min_lead_minutes=int(
            scheduling.minimum_scheduling_lead(settings.offer_ttl_minutes).total_seconds()
            // 60
        ),
    )


async def _event(
    db: AsyncSession,
    booking: Booking,
    *,
    actor_user_id,
    actor_role: str,
    from_status: str | None = None,
    to_status: str | None = None,
    note: str | None = None,
    event_type: str = "status_change",
) -> BookingEvent:
    event = BookingEvent(
        booking_id=booking.id,
        actor_user_id=actor_user_id,
        actor_role=actor_role,
        from_status=from_status,
        to_status=to_status,
        event_type=event_type,
        note=note,
    )
    db.add(event)
    await db.flush()
    return event


async def dispatch_offers(db: AsyncSession, booking: Booking) -> list[BookingOffer]:
    settings = get_settings()
    matches = await search_providers(
        db,
        lat=booking.location_lat,
        lon=booking.location_lon,
        issue_tag=booking.issue_tag,
        service_id=booking.service_id,
        limit=settings.offers_per_booking,
    )
    offers: list[BookingOffer] = []
    # An immediate booking keeps the TTL from creation. A scheduled booking
    # expires one TTL before its slot, so booking far ahead does not make the
    # offer lapse 15 minutes after the customer tapped confirm.
    expires_at = scheduling.offer_expires_at(
        created_at=utcnow(),
        scheduled_at=as_utc(booking.scheduled_at),
        offer_ttl_minutes=settings.offer_ttl_minutes,
    )
    for match in matches:
        existing = await db.execute(
            select(BookingOffer).where(
                BookingOffer.booking_id == booking.id,
                BookingOffer.provider_id == match.id,
            )
        )
        if existing.scalar_one_or_none() is not None:
            continue
        offer = BookingOffer(
            booking_id=booking.id,
            provider_id=match.id,
            status="pending",
            score=match.score,
            distance_m=match.distance_m,
            expires_at=expires_at,
        )
        db.add(offer)
        offers.append(offer)
        for recipient_id in await _offer_notification_recipients(db, match.id):
            await _enqueue_notification(
                db,
                topic="notification.offer_created",
                user_id=recipient_id,
                booking_id=booking.id,
                title="New booking offer",
                body="A customer requested a service matching your profile.",
                dedupe_key=f"notif:offer_created:{booking.id}:{match.id}",
            )
    await db.flush()
    return offers


async def redispatch_offers(
    db: AsyncSession,
    booking_id,
    *,
    user_id,
    is_admin: bool,
) -> list[BookingOffer]:
    """Offer a still-searching booking to providers again, under its row lock.

    The booking row is locked first, matching ``accept_offer``, ``cancel_booking``
    and ``expire_stale_offers``. That makes redispatch mutually exclusive with
    those paths: if a provider accepted or the booking was cancelled/expired
    while this request waited, the re-read status rejects it instead of creating
    offers for a closed job.

    A scheduled booking may be re-dispatched only before its acceptance cutoff
    (``scheduled_at - TTL``). Otherwise the new offers would be born expired.
    """
    booking = (
        await db.execute(
            select(Booking)
            .where(Booking.id == booking_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    if not is_admin and str(booking.customer_id) != str(user_id):
        raise ApiError("not_found", "Booking not found", status_code=404)
    if booking.status != "searching":
        raise ApiError(
            "invalid_status",
            "Only searching bookings can be re-dispatched",
            status_code=409,
        )
    if not scheduling.dispatch_window_open(
        as_utc(booking.scheduled_at),
        now=utcnow(),
        offer_ttl_minutes=get_settings().offer_ttl_minutes,
    ):
        raise ApiError(
            "booking_window_closed",
            "The acceptance window for this scheduled booking has closed",
            status_code=409,
        )
    return await dispatch_offers(db, booking)


async def provider_for_user(
    db: AsyncSession, provider_id, user_id
) -> Provider:
    from app.api.deps import owned_provider

    return await owned_provider(db, provider_id, user_id)


async def _close_pending_offers(
    db: AsyncSession,
    booking_id,
    *,
    exclude_offer_id=None,
    status: str = "declined",
) -> int:
    """Close every still-pending offer for a booking in this transaction.

    The conditional ``status == "pending"`` guard means an offer that another
    request already accepted, declined or expired is never overwritten. Used
    when a booking is claimed (competitors become ``declined``) and when it is
    cancelled (no offer may remain actionable in ``/offers/mine``).
    """
    conditions = [
        BookingOffer.booking_id == booking_id,
        BookingOffer.status == "pending",
    ]
    if exclude_offer_id is not None:
        conditions.append(BookingOffer.id != exclude_offer_id)
    result = await db.execute(
        update(BookingOffer)
        .where(*conditions)
        .values(status=status, responded_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    return result.rowcount or 0


async def accept_offer(
    db: AsyncSession, offer_id, user: User
) -> Booking:
    """Claim a booking for one provider, exactly once, under a row lock.

    Two providers can tap accept at the same instant. The booking row is locked
    with ``SELECT ... FOR UPDATE`` *before* its status is checked, and the
    winning update is conditional on ``status == "searching"``. PostgreSQL
    serialises the two transactions on that row, so the second one re-reads
    ``assigned`` and is rejected with a 409 instead of overwriting the winner.

    Lock order is booking first, then offer, matching ``cancel_booking``. That
    keeps accept/cancel deadlock-free and makes them mutually exclusive: the
    loser re-reads committed state and can never resurrect a cancelled booking.
    """
    # The first read only tells us which booking to lock. It is not trusted.
    offer = await db.get(BookingOffer, offer_id)
    if offer is None:
        raise ApiError("not_found", "Offer not found", status_code=404)
    await provider_for_user(db, offer.provider_id, user.id)

    booking = (
        await db.execute(
            select(Booking)
            .where(Booking.id == offer.booking_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)

    # Re-read the offer under its own lock: while we waited for the booking
    # lock it may have expired, been declined, or been accepted elsewhere.
    offer = (
        await db.execute(
            select(BookingOffer)
            .where(BookingOffer.id == offer_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if offer is None:
        raise ApiError("not_found", "Offer not found", status_code=404)
    # Ownership can only be decided from the locked offer row.
    provider = await provider_for_user(db, offer.provider_id, user.id)

    if booking.status != "searching":
        # A cancellation, the expiry sweep or another provider's accept won.
        raise ApiError(
            "offer_closed", "This booking is no longer open", status_code=409
        )
    if offer.status != "pending":
        raise ApiError("offer_closed", "This offer is no longer open", status_code=409)
    expires_at = as_utc(offer.expires_at)
    if expires_at is not None and expires_at <= utcnow():
        await db.execute(
            update(BookingOffer)
            .where(BookingOffer.id == offer.id, BookingOffer.status == "pending")
            .values(status="expired", responded_at=utcnow())
            .execution_options(synchronize_session=False)
        )
        await db.flush()
        raise ApiError("offer_expired", "This offer has expired", status_code=409)

    # The offer row is not the only deadline. A scheduled booking's acceptance
    # cutoff is derived from the *current* OFFER_TTL_MINUTES, so an offer written
    # under an older/shorter TTL (or otherwise left live past the cutoff) must
    # not bypass it. Immediate bookings keep their offer-only window.
    scheduled_at = as_utc(booking.scheduled_at)
    if scheduled_at is not None and scheduling.acceptance_window_closed(
        scheduled_at,
        now=utcnow(),
        offer_ttl_minutes=get_settings().offer_ttl_minutes,
    ):
        raise ApiError(
            "booking_window_closed",
            "The acceptance window for this scheduled booking has closed",
            status_code=409,
        )

    booking_state.assert_transition(booking.status, "assigned", "system")
    now = utcnow()

    # Conditional claim. The row lock already serialises us, but requiring the
    # status we just validated makes the invariant explicit and protects the
    # SQLite/no-op-lock path used by the unit tests.
    claimed = await db.execute(
        update(Booking)
        .where(Booking.id == booking.id, Booking.status == "searching")
        .values(status="assigned", provider_id=provider.id, assigned_at=now)
        .execution_options(synchronize_session=False)
    )
    if (claimed.rowcount or 0) != 1:
        raise ApiError(
            "offer_closed", "This booking is no longer open", status_code=409
        )

    accepted = await db.execute(
        update(BookingOffer)
        .where(BookingOffer.id == offer.id, BookingOffer.status == "pending")
        .values(status="accepted", responded_at=now)
        .execution_options(synchronize_session=False)
    )
    if (accepted.rowcount or 0) != 1:
        # Never leave a booking assigned without its offer marked accepted.
        raise ApiError("offer_closed", "This offer is no longer open", status_code=409)

    # Close every competing offer atomically in the same transaction.
    await _close_pending_offers(db, booking.id, exclude_offer_id=offer.id)

    # Mirror the conditional writes onto the loaded objects so the response and
    # the single assignment event reflect what this transaction committed.
    booking.status = "assigned"
    booking.provider_id = provider.id
    booking.assigned_at = now
    offer.status = "accepted"
    offer.responded_at = now

    await _enqueue_notification(
        db,
        topic="notification.offer_accepted",
        user_id=booking.customer_id,
        booking_id=booking.id,
        title="Provider assigned",
        body=f"{provider.display_name} accepted your booking.",
        dedupe_key=f"notif:offer_accepted:{booking.id}:{offer.id}",
    )

    await _event(
        db,
        booking,
        actor_user_id=user.id,
        actor_role="provider",
        from_status="searching",
        to_status="assigned",
        note="offer accepted",
    )
    await db.flush()
    return booking


async def decline_offer(db: AsyncSession, offer_id, user: User) -> None:
    offer = await db.get(BookingOffer, offer_id)
    if offer is None:
        raise ApiError("not_found", "Offer not found", status_code=404)
    await provider_for_user(db, offer.provider_id, user.id)

    # Conditional, so a decline that loses to an accept cannot overwrite an
    # accepted offer with "declined". The read above is only for ownership and
    # the 404; the write is decided by the current committed status.
    result = await db.execute(
        update(BookingOffer)
        .where(BookingOffer.id == offer.id, BookingOffer.status == "pending")
        .values(status="declined", responded_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    if (result.rowcount or 0) != 1:
        raise ApiError("offer_closed", "This offer is no longer open", status_code=409)
    await db.flush()


def actor_for(booking: Booking, user: User, provider: Provider | None) -> str:
    roles = {assignment.role for assignment in user.roles}
    if "admin" in roles:
        return "admin"
    if provider is not None and str(booking.provider_id) == str(provider.id):
        return "provider"
    if str(booking.customer_id) == str(user.id):
        return "customer"
    raise ApiError("forbidden", "You cannot act on this booking", status_code=403)


def has_payable_invoice(booking: Booking) -> bool:
    """True only for a finalized, internally consistent, positive invoice.

    The money columns keep their zero defaults until ``finalize_quote`` writes
    them from the pricing engine. A booking moved through the generic status
    endpoint therefore cannot satisfy this predicate, even when a caller asks
    for ``payment_pending``. Checking the arithmetic as well as the total
    rejects a partially written or corrupted invoice, not just a zero amount.
    """
    service = booking.service_paise or 0
    distance = booking.distance_fee_paise or 0
    convenience = booking.convenience_fee_paise or 0
    cancellation = booking.cancellation_fee_paise or 0
    subtotal = booking.subtotal_paise or 0
    gst = booking.gst_paise or 0
    total = booking.total_paise or 0

    return (
        total > 0
        and subtotal > 0
        and min(service, distance, convenience, cancellation, gst) >= 0
        and subtotal == service + distance + convenience + cancellation
        and total == subtotal + gst
    )


async def transition(
    db: AsyncSession,
    booking: Booking,
    target: str,
    actor: str,
    *,
    user_id,
    note: str | None = None,
    reason: str | None = None,
    event_actor_role: str | None = None,
) -> Booking:
    current = booking.status
    booking_state.assert_transition(current, target, actor)

    # ``payment_pending`` is the payable state: it may only be entered with an
    # invoice that the pricing engine has already persisted. The provider mobile
    # app can reach this function through ``POST /bookings/{id}/status``; that
    # route must not be able to skip ``/finalize`` and wedge the booking with a
    # zero total. The check is state-based, not caller-based, so a future route
    # cannot opt out with a flag.
    if target == "payment_pending" and not has_payable_invoice(booking):
        raise ApiError(
            "invalid_status",
            "Finalise a valid invoice before the booking can await payment",
            status_code=409,
        )

    now = utcnow()
    booking.status = target
    if target == "en_route":
        pass
    elif target == "in_progress":
        booking.started_at = now
    elif target == "completed":
        booking.completed_at = now
    elif target == "cancelled":
        booking.cancelled_at = now
        booking.cancelled_by = actor
        booking.cancel_reason = reason or note

    await _event(
        db,
        booking,
        actor_user_id=user_id,
        actor_role=event_actor_role or actor,
        from_status=current,
        to_status=target,
        note=note,
    )
    await _enqueue_notification(
        db,
        topic="notification.booking_status",
        user_id=booking.customer_id,
        booking_id=booking.id,
        title="Booking updated",
        body=f"Your booking moved to {target.replace('_', ' ')}.",
        dedupe_key=f"notif:status:{booking.id}:{current}:{target}",
    )
    await db.flush()
    return booking


def _hours_notice(booking: Booking, now: datetime) -> float:
    scheduled = as_utc(booking.scheduled_at)
    if scheduled is None:
        return 0.0
    return max((scheduled - now).total_seconds() / 3600.0, 0.0)


async def cancel_booking(
    db: AsyncSession,
    booking: Booking,
    *,
    actor: str,
    user_id,
    reason: str,
    note: str | None = None,
) -> Booking:
    # Lock the booking row first so cancellation serialises with capture, which
    # also starts by locking the booking. Re-read after the lock so the invoice
    # we recalculate is the committed one.
    locked = (
        await db.execute(
            select(Booking)
            .where(Booking.id == booking.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if locked is not None:
        booking = locked

    now = utcnow()
    context = CancellationContext(
        cancelled_by=actor,
        provider_assigned=booking.provider_id is not None,
        hours_notice=_hours_notice(booking, now),
    )
    quote = build_quote(
        service_paise=0,
        distance_m=0,
        service_at=now,
        cancellation=context,
        apply_convenience_fee=False,
    )
    booking.service_paise = 0
    booking.distance_m = 0.0
    booking.distance_km = 0.0
    booking.distance_rate_paise_per_km = 0
    booking.distance_fee_paise = 0
    booking.convenience_fee_paise = quote.convenience_fee_paise
    booking.cancellation_fee_paise = quote.cancellation_fee_paise
    booking.subtotal_paise = quote.subtotal_paise
    booking.gst_rate_bp = quote.gst_rate_bp
    booking.gst_paise = quote.gst_paise
    booking.total_paise = quote.total_paise
    booking = await transition(
        db,
        booking,
        "cancelled",
        actor,
        user_id=user_id,
        note=note,
        reason=reason,
    )

    # Close any still-pending offers in the same transaction so a cancelled
    # booking can never remain actionable in a provider's offer list.
    await _close_pending_offers(db, booking.id)

    # Invalidate open payment intents in the same transaction. A late gateway
    # capture for one of these is routed to refund/reconciliation by the
    # payment service rather than settling against the cancelled invoice.
    await db.execute(
        update(Payment)
        .where(
            Payment.booking_id == booking.id,
            Payment.status.in_(("created", "pending")),
        )
        .values(status="cancelled", failure_reason="booking_cancelled")
        .execution_options(synchronize_session=False)
    )
    await db.flush()
    return booking


@dataclass(frozen=True)
class ExpirySweepResult:
    expired_offers: int
    expired_bookings: int


async def expire_stale_offers(
    db: AsyncSession, *, limit: int = 500
) -> ExpirySweepResult:
    """Expire lapsed offers and close searching bookings left with none.

    Run as a short-lived job (``python -m app.jobs.expire_offers``) on a
    systemd timer or a compose one-shot service. It is idempotent: every write
    is conditional on the state it replaces, and each booking is locked before
    it is closed so the sweep cannot race a provider accepting the offer.

    Lock order is booking first, then that booking's offers, for exactly the
    same reason as ``accept_offer`` and ``cancel_booking``. A single bulk
    ``UPDATE BookingOffer`` across all bookings used to run before any booking
    lock; an accept that already held the booking row and was closing competing
    offers could then deadlock with the sweep. Candidates are therefore every
    booking that either needs closing or still has a lapsed pending offer, and
    each is locked and handled one at a time.
    """
    now = utcnow()
    settings = get_settings()
    # A scheduled booking stays searching until its own cutoff. Excluding a
    # future cutoff here keeps it out of the limited candidate window, so a
    # backlog of future bookings cannot starve an immediate booking that is
    # genuinely ready to expire. ``scheduled_at - TTL <= now`` is the same test
    # as ``scheduled_at <= now + TTL`` without a database-specific interval.
    cutoff = now + scheduling.acceptance_window(settings.offer_ttl_minutes)
    cutoff_reached = or_(
        Booking.scheduled_at.is_(None),
        Booking.scheduled_at <= cutoff,
    )

    live_offer = exists(
        select(BookingOffer.id).where(
            BookingOffer.booking_id == Booking.id,
            BookingOffer.status == "pending",
            BookingOffer.expires_at > now,
        )
    )
    lapsed_offer = exists(
        select(BookingOffer.id).where(
            BookingOffer.booking_id == Booking.id,
            BookingOffer.status == "pending",
            BookingOffer.expires_at <= now,
        )
    )
    candidate_ids = (
        (
            await db.execute(
                select(Booking.id)
                .where(
                    or_(
                        # A searching booking with no live offer must be closed,
                        # but only once its own acceptance window has closed.
                        and_(
                            Booking.status == "searching",
                            ~live_offer,
                            cutoff_reached,
                        ),
                        # Any booking carrying a lapsed pending offer needs the
                        # offer expired, even if the booking itself is settled.
                        # Future scheduled bookings are left alone entirely: their
                        # offers are already hidden by ``expires_at`` and are
                        # expired at the cutoff in one pass.
                        and_(lapsed_offer, cutoff_reached),
                    )
                )
                .order_by(Booking.created_at.asc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    expired_offers = 0
    expired_bookings = 0
    for booking_id in candidate_ids:
        # Lock and re-check: an accept or cancel may have changed the booking
        # between the candidate query and this statement.
        booking = (
            await db.execute(
                select(Booking)
                .where(Booking.id == booking_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if booking is None:
            continue

        lapsed = await db.execute(
            update(BookingOffer)
            .where(
                BookingOffer.booking_id == booking.id,
                BookingOffer.status == "pending",
                BookingOffer.expires_at <= now,
            )
            .values(status="expired", responded_at=now)
            .execution_options(synchronize_session=False)
        )
        expired_offers += lapsed.rowcount or 0

        # Only a still-searching booking with no remaining live offer is closed.
        if booking.status != "searching":
            continue
        still_live = await db.scalar(
            select(
                exists(
                    select(BookingOffer.id).where(
                        BookingOffer.booking_id == booking.id,
                        BookingOffer.status == "pending",
                        BookingOffer.expires_at > now,
                    )
                )
            )
        )
        if still_live:
            continue

        # A scheduled booking must not close before its own acceptance cutoff,
        # even if its offer rows are missing or were written with a shorter TTL
        # by an older build. This is the "no live offer" edge, not the normal
        # scheduled path (where expires_at already is scheduled_at - TTL).
        if not scheduling.acceptance_window_closed(
            as_utc(booking.scheduled_at),
            now=now,
            offer_ttl_minutes=get_settings().offer_ttl_minutes,
        ):
            continue

        booking.status = "expired"
        await _event(
            db,
            booking,
            actor_user_id=None,
            actor_role="system",
            from_status="searching",
            to_status="expired",
            note="no provider accepted before the offers expired",
        )
        await _enqueue_notification(
            db,
            topic="notification.offer_expired",
            user_id=booking.customer_id,
            booking_id=booking.id,
            title="Booking expired",
            body="No provider accepted before the offer window closed.",
            dedupe_key=f"notif:expired:{booking.id}",
        )
        expired_bookings += 1

    await db.flush()
    return ExpirySweepResult(
        expired_offers=expired_offers, expired_bookings=expired_bookings
    )


async def finalize_quote(
    db: AsyncSession,
    booking: Booking,
    provider: Provider,
    service_paise: int,
    *,
    actor_user_id,
) -> Booking:
    """Write the server-derived invoice and enter ``payment_pending`` once.

    Two finalization taps can arrive together with different service amounts.
    The booking row is locked with ``SELECT ... FOR UPDATE`` *before* the status
    is checked and before any money column is written, and the row is re-read
    through ``populate_existing`` so the caller's earlier lookup cannot be used
    to bypass the check with stale ``in_progress`` state. PostgreSQL serialises
    the two transactions on that row: the loser blocks until the winner commits,
    re-reads ``payment_pending`` and is rejected with a 409, so it never
    overwrites the winning invoice or records a second event.

    Assignment and the owner-only invoicing rule are re-checked from the locked
    row for the same reason: the route authorised against an earlier read.
    ``has_payable_invoice`` still gates the transition below, so this lock only
    adds serialisation and does not weaken the PR #10 invariant.

    Lock order stays booking-only, matching ``cancel_booking``; it does not take
    the payment lock, so it cannot deadlock with capture.
    """
    # The first read only tells us which booking to lock. It is not trusted.
    locked = (
        await db.execute(
            select(Booking)
            .where(Booking.id == booking.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if locked is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    booking = locked

    if str(booking.provider_id) != str(provider.id):
        raise ApiError("forbidden", "You are not assigned to this booking", status_code=403)
    if str(provider.owner_user_id) != str(actor_user_id):
        raise ApiError(
            "forbidden", "Only the assigned provider can invoice", status_code=403
        )
    if booking.status != "in_progress":
        raise ApiError(
            "invalid_status",
            "Mark the job in progress before finalising the invoice",
            status_code=409,
        )

    distance_m = haversine_m(
        booking.location_lat,
        booking.location_lon,
        provider.base_lat,
        provider.base_lon,
    )
    quote = build_quote(
        service_paise=service_paise,
        distance_m=distance_m,
        service_at=utcnow(),
    )
    # A pricing policy that produces nothing payable must fail before the
    # invoice is written. The transition guard is the second line of defence.
    if quote.total_paise <= 0:
        raise ApiError(
            "invalid_status",
            "The invoice total must be positive before payment can be requested",
            status_code=409,
        )
    booking.service_paise = quote.service_paise
    booking.distance_m = quote.distance_m
    booking.distance_km = quote.distance_km
    booking.distance_rate_paise_per_km = quote.distance_rate_paise_per_km
    booking.distance_fee_paise = quote.distance_fee_paise
    booking.convenience_fee_paise = quote.convenience_fee_paise
    booking.cancellation_fee_paise = quote.cancellation_fee_paise
    booking.subtotal_paise = quote.subtotal_paise
    booking.gst_rate_bp = quote.gst_rate_bp
    booking.gst_paise = quote.gst_paise
    booking.total_paise = quote.total_paise

    await transition(
        db,
        booking,
        "payment_pending",
        "provider",
        user_id=provider.owner_user_id,
        note="invoice finalized",
    )
    return booking


async def add_review(
    db: AsyncSession,
    booking: Booking,
    customer: User,
    *,
    rating: int,
    comment: str | None,
) -> Review:
    if str(booking.customer_id) != str(customer.id):
        raise ApiError("forbidden", "Only the customer can review", status_code=403)
    if booking.status != "completed":
        raise ApiError("invalid_status", "The booking is not completed", status_code=409)
    if booking.provider_id is None:
        raise ApiError("invalid_status", "The booking has no provider", status_code=409)

    existing = await db.execute(select(Review).where(Review.booking_id == booking.id))
    if existing.scalar_one_or_none() is not None:
        raise ApiError("already_reviewed", "This booking is already reviewed", status_code=409)

    provider = await db.get(Provider, booking.provider_id)
    review = Review(
        booking_id=booking.id,
        customer_id=customer.id,
        provider_id=booking.provider_id,
        rating=rating,
        comment=comment,
    )
    db.add(review)
    if provider is not None:
        total = provider.rating * provider.rating_count + rating
        provider.rating_count += 1
        provider.rating = round(total / provider.rating_count, 3)
    await db.flush()
    return review


def review_payload(review: Review) -> dict:
    return {
        "id": review.id,
        "booking_id": review.booking_id,
        "provider_id": review.provider_id,
        "rating": review.rating,
        "comment": review.comment,
        "created_at": review.created_at,
    }


__all__ = [
    "Booking",
    "ExpirySweepResult",
    "Review",
    "ReviewOut",
    "accept_offer",
    "actor_for",
    "add_review",
    "cancel_booking",
    "create_booking",
    "decline_offer",
    "dispatch_offers",
    "expire_stale_offers",
    "finalize_quote",
    "provider_for_user",
    "review_payload",
    "transition",
]
