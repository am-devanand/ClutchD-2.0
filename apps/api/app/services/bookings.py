"""Booking lifecycle: create, dispatch, accept, transition, finalize, review."""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import as_utc, utcnow
from app.domain import booking_state
from app.domain.geo import haversine_m, is_within_service_area, parse_service_area
from app.domain.pricing import CancellationContext, build_quote
from app.domain.taxonomy import (
    assert_known_issue,
    assert_known_service,
    estimate_band_paise,
)
from app.models import (
    Booking,
    BookingEvent,
    BookingOffer,
    Payment,
    Provider,
    Review,
    User,
    Vehicle,
)
from app.schemas import BookingIn, EstimateIn, EstimateOut, ReviewOut
from app.services.providers import search_providers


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
        except Exception as exc:
            raise ApiError("unknown_service", "Unknown service", status_code=422) from exc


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

    settings = get_settings()
    area = _service_area()
    band_min, band_max = estimate_band_paise(payload.issue_tag, payload.service_id)

    matches = await search_providers(
        db,
        lat=payload.lat,
        lon=payload.lon,
        issue_tag=payload.issue_tag,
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
        limit=settings.offers_per_booking,
    )
    offers: list[BookingOffer] = []
    expires_at = utcnow() + timedelta(minutes=settings.offer_ttl_minutes)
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
    await db.flush()
    return offers


async def provider_for_user(
    db: AsyncSession, provider_id, user_id
) -> Provider:
    from app.api.deps import owned_provider

    return await owned_provider(db, provider_id, user_id)


async def accept_offer(
    db: AsyncSession, offer_id, user: User
) -> Booking:
    offer = await db.get(BookingOffer, offer_id)
    if offer is None:
        raise ApiError("not_found", "Offer not found", status_code=404)
    provider = await provider_for_user(db, offer.provider_id, user.id)

    if str(provider.owner_user_id) != str(user.id):
        # Members may act on behalf of the provider.
        pass

    booking = await db.get(Booking, offer.booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)

    if offer.status != "pending":
        raise ApiError("offer_closed", "This offer is no longer open", status_code=409)
    expires_at = as_utc(offer.expires_at)
    if expires_at is not None and expires_at <= utcnow():
        offer.status = "expired"
        await db.flush()
        raise ApiError("offer_expired", "This offer has expired", status_code=409)

    booking_state.assert_transition(booking.status, "assigned", "system")
    booking.status = "assigned"
    booking.provider_id = provider.id
    booking.assigned_at = utcnow()
    offer.status = "accepted"
    offer.responded_at = utcnow()

    # Close the other offers for this booking.
    others = await db.execute(
        select(BookingOffer).where(
            BookingOffer.booking_id == booking.id,
            BookingOffer.id != offer.id,
            BookingOffer.status == "pending",
        )
    )
    for other in others.scalars():
        other.status = "declined"
        other.responded_at = utcnow()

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
    if offer.status != "pending":
        raise ApiError("offer_closed", "This offer is no longer open", status_code=409)
    offer.status = "declined"
    offer.responded_at = utcnow()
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


async def finalize_quote(
    db: AsyncSession, booking: Booking, provider: Provider, service_paise: int
) -> Booking:
    if str(booking.provider_id) != str(provider.id):
        raise ApiError("forbidden", "You are not assigned to this booking", status_code=403)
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
    "Review",
    "ReviewOut",
    "accept_offer",
    "actor_for",
    "add_review",
    "cancel_booking",
    "create_booking",
    "decline_offer",
    "dispatch_offers",
    "finalize_quote",
    "provider_for_user",
    "review_payload",
    "transition",
]
