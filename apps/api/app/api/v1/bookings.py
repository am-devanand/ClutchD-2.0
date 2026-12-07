from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Query
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep
from app.core.errors import ApiError
from app.db.base import utcnow
from app.models import (
    Booking,
    BookingEvent,
    BookingOffer,
    Provider,
    ProviderMember,
    Review,
)
from app.schemas import (
    BookingIn,
    BookingOut,
    BookingStatusIn,
    CancelIn,
    EstimateIn,
    EstimateOut,
    FinalizeIn,
    OfferBookingOut,
    OfferOut,
    QuoteOut,
    ReviewIn,
    ReviewOut,
)
from app.services import bookings as booking_service
from app.ws.manager import manager

router = APIRouter(tags=["bookings"])


async def _broadcast(booking: Booking) -> None:
    await manager.broadcast(
        str(booking.id),
        {
            "type": "booking.status",
            "payload": {
                "booking_id": str(booking.id),
                "status": booking.status,
                "provider_id": str(booking.provider_id) if booking.provider_id else None,
                "total_paise": booking.total_paise,
            },
        },
    )


async def _my_provider_ids(db, user_id) -> set[str]:
    owned = await db.execute(
        select(Provider.id).where(Provider.owner_user_id == user_id)
    )
    member = await db.execute(
        select(ProviderMember.provider_id).where(ProviderMember.user_id == user_id)
    )
    return {str(item) for item in owned.scalars()} | {
        str(item) for item in member.scalars()
    }


async def _load_booking(db, booking_id: UUID) -> Booking:
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    return booking


async def _authorize_party(db, booking: Booking, auth: AuthDep) -> Provider | None:
    if "admin" in auth.roles:
        return (
            await db.get(Provider, booking.provider_id)
            if booking.provider_id
            else None
        )
    if str(booking.customer_id) == str(auth.user_id):
        return None  # the customer is never the provider actor
    if booking.provider_id is not None and str(booking.provider_id) in await _my_provider_ids(
        db, auth.user_id
    ):
        return await db.get(Provider, booking.provider_id)
    raise ApiError("not_found", "Booking not found", status_code=404)


@router.post("/bookings", response_model=BookingOut, status_code=201)
async def create_booking(
    payload: BookingIn, auth: AuthDep, db: SessionDep
) -> Booking:
    booking = await booking_service.create_booking(db, auth.user, payload)
    await db.commit()
    await db.refresh(booking)
    return booking


@router.post("/bookings/estimate", response_model=EstimateOut)
async def estimate_booking(
    payload: EstimateIn, auth: AuthDep, db: SessionDep
) -> EstimateOut:
    """A server-derived price band for the booking wizard.

    This is deliberately not a quote: the confirmed amount is only produced
    after the provider submits the real service amount. The estimate exists so
    a customer is not asked to commit to a job blind, without ever letting the
    client propose money.
    """
    return await booking_service.estimate_booking(db, auth.user, payload)


def _booking_out(
    booking: Booking,
    *,
    provider: Provider | None,
    viewer_user_id: UUID,
) -> BookingOut:
    payload = BookingOut.model_validate(booking)
    owner_user_id = provider.owner_user_id if provider is not None else None
    payload.can_invoice = (
        owner_user_id is not None and str(owner_user_id) == str(viewer_user_id)
    )
    payload.provider_owner_user_id = owner_user_id
    if provider is not None:
        payload.provider_name = provider.display_name
        payload.provider_kind = provider.kind
        payload.provider_rating = provider.rating
        payload.provider_city = provider.city
    return payload


@router.get("/bookings", response_model=list[BookingOut])
async def list_bookings(
    auth: AuthDep,
    db: SessionDep,
    as_role: str = Query(default="customer", pattern="^(customer|provider)$"),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[BookingOut]:
    query = select(Booking).order_by(Booking.created_at.desc()).limit(limit)
    if "admin" in auth.roles:
        result = await db.execute(query)
    elif as_role == "provider":
        provider_ids = await _my_provider_ids(db, auth.user_id)
        if not provider_ids:
            return []
        result = await db.execute(
            query.where(Booking.provider_id.in_([UUID(item) for item in provider_ids]))
        )
    else:
        result = await db.execute(query.where(Booking.customer_id == auth.user_id))

    bookings = list(result.scalars())
    # Load the assigned provider for every row so the customer and provider
    # apps show a real identity, not an opaque id, in one query.
    assigned_ids = {
        booking.provider_id for booking in bookings if booking.provider_id is not None
    }
    providers_by_id: dict[str, Provider] = {}
    if assigned_ids:
        provider_rows = await db.execute(
            select(Provider).where(Provider.id.in_(assigned_ids))
        )
        providers_by_id = {str(item.id): item for item in provider_rows.scalars()}

    return [
        _booking_out(
            booking,
            provider=(
                providers_by_id.get(str(booking.provider_id))
                if booking.provider_id is not None
                else None
            ),
            viewer_user_id=auth.user_id,
        )
        for booking in bookings
    ]


@router.get("/bookings/{booking_id}", response_model=BookingOut)
async def get_booking(
    booking_id: UUID, auth: AuthDep, db: SessionDep
) -> BookingOut:
    booking = await _load_booking(db, booking_id)
    await _authorize_party(db, booking, auth)
    provider = (
        await db.get(Provider, booking.provider_id)
        if booking.provider_id is not None
        else None
    )
    return _booking_out(booking, provider=provider, viewer_user_id=auth.user_id)


@router.get("/bookings/{booking_id}/events")
async def booking_events(
    booking_id: UUID, auth: AuthDep, db: SessionDep
) -> list[dict]:
    booking = await _load_booking(db, booking_id)
    await _authorize_party(db, booking, auth)
    result = await db.execute(
        select(BookingEvent)
        .where(BookingEvent.booking_id == booking.id)
        .order_by(BookingEvent.created_at.asc())
    )
    return [
        {
            "id": event.id,
            "actor_role": event.actor_role,
            "from_status": event.from_status,
            "to_status": event.to_status,
            "event_type": event.event_type,
            "note": event.note,
            "created_at": event.created_at,
        }
        for event in result.scalars()
    ]


@router.post("/bookings/{booking_id}/status", response_model=BookingOut)
async def update_status(
    booking_id: UUID,
    payload: BookingStatusIn,
    auth: AuthDep,
    db: SessionDep,
) -> Booking:
    booking = await _load_booking(db, booking_id)
    provider = await _authorize_party(db, booking, auth)
    actor = booking_service.actor_for(booking, auth.user, provider)
    if actor == "customer":
        raise ApiError(
            "use_cancel",
            "Customers cancel via the cancellation endpoint",
            status_code=403,
        )
    if payload.status == "cancelled":
        booking = await booking_service.cancel_booking(
            db,
            booking,
            actor=actor,
            user_id=auth.user_id,
            reason=payload.reason or "other",
            note=payload.note,
        )
    else:
        booking = await booking_service.transition(
            db,
            booking,
            payload.status,
            actor,
            user_id=auth.user_id,
            note=payload.note,
        )
    await db.commit()
    await db.refresh(booking)
    await _broadcast(booking)
    return booking


@router.post("/bookings/{booking_id}/cancel", response_model=BookingOut)
async def cancel_booking(
    booking_id: UUID, payload: CancelIn, auth: AuthDep, db: SessionDep
) -> Booking:
    booking = await _load_booking(db, booking_id)
    provider = await _authorize_party(db, booking, auth)
    actor = booking_service.actor_for(booking, auth.user, provider)
    booking = await booking_service.cancel_booking(
        db,
        booking,
        actor=actor,
        user_id=auth.user_id,
        reason=payload.reason,
        note=payload.note,
    )
    await db.commit()
    await db.refresh(booking)
    await _broadcast(booking)
    return booking


@router.post("/bookings/{booking_id}/finalize", response_model=QuoteOut)
async def finalize(
    booking_id: UUID, payload: FinalizeIn, auth: AuthDep, db: SessionDep
) -> QuoteOut:
    booking = await _load_booking(db, booking_id)
    provider = await _authorize_party(db, booking, auth)
    if provider is None or str(provider.owner_user_id) != str(auth.user_id):
        raise ApiError(
            "forbidden", "Only the assigned provider can invoice", status_code=403
        )
    booking = await booking_service.finalize_quote(
        db, booking, provider, payload.service_paise
    )
    await db.commit()
    await db.refresh(booking)
    await _broadcast(booking)
    return QuoteOut(
        booking_id=booking.id,
        currency=booking.currency,
        service_paise=booking.service_paise,
        distance_km=booking.distance_km,
        distance_rate_paise_per_km=booking.distance_rate_paise_per_km,
        distance_fee_paise=booking.distance_fee_paise,
        convenience_fee_paise=booking.convenience_fee_paise,
        cancellation_fee_paise=booking.cancellation_fee_paise,
        subtotal_paise=booking.subtotal_paise,
        gst_rate_bp=booking.gst_rate_bp,
        gst_paise=booking.gst_paise,
        total_paise=booking.total_paise,
    )


@router.post("/bookings/{booking_id}/review", response_model=ReviewOut, status_code=201)
async def review_booking(
    booking_id: UUID, payload: ReviewIn, auth: AuthDep, db: SessionDep
) -> Review:
    booking = await _load_booking(db, booking_id)
    await _authorize_party(db, booking, auth)
    review = await booking_service.add_review(
        db, booking, auth.user, rating=payload.rating, comment=payload.comment
    )
    await db.commit()
    return review


@router.get("/offers/mine", response_model=list[OfferOut])
async def my_offers(auth: AuthDep, db: SessionDep) -> list[OfferOut]:
    """Live offers only.

    An expired offer is not actionable, and neither is an offer on a booking
    that is no longer searching (another provider accepted it, the customer
    cancelled it, or the sweep closed it). Filtering in the query means a stale
    row can never leak back into the provider's list before the sweep runs.
    """
    provider_ids = await _my_provider_ids(db, auth.user_id)
    if not provider_ids:
        return []
    now = utcnow()
    result = await db.execute(
        select(BookingOffer, Booking)
        .join(Booking, Booking.id == BookingOffer.booking_id)
        .where(
            BookingOffer.provider_id.in_([UUID(item) for item in provider_ids]),
            BookingOffer.status == "pending",
            BookingOffer.expires_at > now,
            Booking.status == "searching",
        )
        .order_by(BookingOffer.created_at.desc())
    )
    payloads: list[OfferOut] = []
    for offer, booking in result.all():
        item = OfferOut.model_validate(offer)
        item.booking = OfferBookingOut.model_validate(booking)
        payloads.append(item)
    return payloads


@router.post("/offers/{offer_id}/accept", response_model=BookingOut)
async def accept_offer(
    offer_id: UUID, auth: AuthDep, db: SessionDep
) -> Booking:
    booking = await booking_service.accept_offer(db, offer_id, auth.user)
    await db.commit()
    await db.refresh(booking)
    await _broadcast(booking)
    return booking


@router.post("/offers/{offer_id}/decline", status_code=204)
async def decline_offer(
    offer_id: UUID, auth: AuthDep, db: SessionDep
) -> None:
    await booking_service.decline_offer(db, offer_id, auth.user)
    await db.commit()


@router.post("/bookings/{booking_id}/redispatch", response_model=list[OfferOut])
async def redispatch(
    booking_id: UUID, auth: AuthDep, db: SessionDep
) -> list[BookingOffer]:
    booking = await _load_booking(db, booking_id)
    if "admin" not in auth.roles and str(booking.customer_id) != str(auth.user_id):
        raise ApiError("not_found", "Booking not found", status_code=404)
    if booking.status != "searching":
        raise ApiError(
            "invalid_status",
            "Only searching bookings can be re-dispatched",
            status_code=409,
        )
    offers = await booking_service.dispatch_offers(db, booking)
    await db.commit()
    return offers
