"""Scheduled-booking offer expiry policy over the real ASGI app.

The offer TTL is the acceptance-window duration. An immediate booking keeps
``created_at + TTL``; a booking scheduled for a future slot expires one TTL
before that slot, so booking far ahead does not make the offer lapse 15 minutes
after confirm. The minimum notice is two TTLs: one full window for a provider to
act and one to expire before the slot.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.db.base import as_utc, utcnow
from app.models import Booking, BookingOffer, User, Vehicle
from app.services.bookings import expire_stale_offers
from tests.conftest import auth_header, register
from tests.test_booking_flow import (
    create_booking,
    create_vehicle,
    make_admin,
    onboard_provider,
)

COIMBATORE = {"lat": 11.0168, "lon": 76.9558}


def _ttl_minutes() -> int:
    return get_settings().offer_ttl_minutes


def _min_lead() -> timedelta:
    return timedelta(minutes=_ttl_minutes() * 2)


async def _create_scheduled(
    client, token: str, vehicle_id: str, scheduled_at: datetime
) -> dict:
    response = await client.post(
        "/api/v1/bookings",
        json={
            "vehicle_id": vehicle_id,
            "issue_tag": "flat_tire",
            "description": "Front left tyre is flat",
            "lat": COIMBATORE["lat"],
            "lon": COIMBATORE["lon"],
            "address": "RS Puram, Coimbatore",
            "scheduled_at": scheduled_at.isoformat(),
        },
        headers=auth_header(token),
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _offer_for(db_session, booking_id: str) -> BookingOffer:
    result = await db_session.execute(
        select(BookingOffer).where(BookingOffer.booking_id == UUID(booking_id))
    )
    offer = result.scalars().first()
    assert offer is not None
    return offer


async def _sweep(client, admin_token: str):
    response = await client.post(
        "/api/v1/admin/offers/sweep", headers=auth_header(admin_token)
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _detail(client, token: str, booking_id: str) -> dict:
    response = await client.get(
        f"/api/v1/bookings/{booking_id}", headers=auth_header(token)
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _seed(app_client, db_session, email: str):
    customer = await register(app_client, email=email)
    vehicle = await create_vehicle(app_client, customer["access_token"])
    provider_user = await register(
        app_client, email=email.replace("@", "-provider@")
    )
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )
    return customer["access_token"], vehicle, provider


@pytest.mark.asyncio
async def test_immediate_booking_offer_still_uses_the_offer_ttl(
    app_client, db_session
) -> None:
    token, vehicle, _provider = await _seed(app_client, db_session, "sched-now@example.com")
    booking = await create_booking(app_client, token, vehicle["id"])
    created_at = as_utc(datetime.fromisoformat(booking["created_at"]))
    offer = await _offer_for(db_session, booking["id"])

    delta = as_utc(offer.expires_at) - created_at
    assert abs(delta - timedelta(minutes=_ttl_minutes())) < timedelta(seconds=2)


@pytest.mark.asyncio
async def test_scheduled_booking_does_not_expire_after_the_immediate_ttl(
    app_client, db_session
) -> None:
    token, vehicle, _provider = await _seed(
        app_client, db_session, "sched-future@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    created_at = as_utc(datetime.fromisoformat(booking["created_at"]))
    offer = await _offer_for(db_session, booking["id"])

    expires_at = as_utc(offer.expires_at)
    assert expires_at - created_at > timedelta(minutes=_ttl_minutes())
    # Providers can accept until one TTL before the scheduled instant.
    assert abs(expires_at - (scheduled_at - timedelta(minutes=_ttl_minutes()))) < (
        timedelta(seconds=2)
    )


@pytest.mark.asyncio
async def test_scheduled_offer_is_visible_and_actionable_before_the_cutoff(
    app_client, db_session
) -> None:
    token, vehicle, provider = await _seed(
        app_client, db_session, "sched-visible@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)

    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert offers.status_code == 200, offers.text
    assert len(offers.json()) == 1
    offer_id = offers.json()[0]["id"]

    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept",
        headers=auth_header(provider["token"]),
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "assigned"
    accepted_at = as_utc(datetime.fromisoformat(accepted.json()["scheduled_at"]))
    assert accepted_at == as_utc(scheduled_at)


# ── accept enforces the booking cutoff, not just the offer expiry ─────────


async def _set_offer_expiry(db_session, booking_id: str, expires_at: datetime) -> None:
    await db_session.execute(
        BookingOffer.__table__.update()
        .where(BookingOffer.booking_id == UUID(booking_id))
        .values(expires_at=expires_at)
    )
    await db_session.commit()


async def _accept(client, provider_token: str, offer_id):
    return await client.post(
        f"/api/v1/offers/{offer_id}/accept",
        headers=auth_header(provider_token),
    )


@pytest.mark.asyncio
async def test_immediate_acceptance_is_unchanged_by_the_booking_cutoff_check(
    app_client, db_session
) -> None:
    """An immediate booking has no slot, so only its offer window applies."""
    token, vehicle, provider = await _seed(app_client, db_session, "accept-now@example.com")
    booking = await create_booking(app_client, token, vehicle["id"])
    offer = await _offer_for(db_session, booking["id"])

    accepted = await _accept(app_client, provider["token"], offer.id)
    assert accepted.status_code == 200, accepted.text
    body = accepted.json()
    assert body["status"] == "assigned"
    assert body["provider_id"] == provider["id"]
    assert body["scheduled_at"] is None
    db_session.expire_all()
    assert (await _offer_for(db_session, booking["id"])).status == "accepted"


@pytest.mark.asyncio
async def test_scheduled_acceptance_before_the_cutoff_succeeds(app_client, db_session) -> None:
    token, vehicle, provider = await _seed(
        app_client, db_session, "accept-before-cutoff@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    offer = await _offer_for(db_session, booking["id"])

    accepted = await _accept(app_client, provider["token"], offer.id)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "assigned"
    assert as_utc(datetime.fromisoformat(accepted.json()["scheduled_at"])) == as_utc(scheduled_at)


@pytest.mark.asyncio
@pytest.mark.parametrize("offset", [timedelta(0), timedelta(seconds=1)])
async def test_scheduled_acceptance_at_or_after_the_cutoff_is_rejected(
    app_client, db_session, monkeypatch, offset: timedelta
) -> None:
    token, vehicle, provider = await _seed(
        app_client, db_session, f"accept-cutoff-{uuid4().hex[:8]}@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    offer = await _offer_for(db_session, booking["id"])
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    # Keep the offer row itself live: this test isolates the booking-level
    # cutoff, which the offer expiry alone would not enforce.
    await _set_offer_expiry(db_session, booking["id"], scheduled_at)

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + offset,
    )
    rejected = await _accept(app_client, provider["token"], offer.id)

    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "booking_window_closed"
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    db_session.expire_all()
    assert (await _offer_for(db_session, booking["id"])).status == "pending"
    assert (await _detail(app_client, token, booking["id"]))["provider_id"] is None


@pytest.mark.asyncio
async def test_live_offer_past_the_booking_cutoff_is_rejected(
    app_client, db_session, monkeypatch
) -> None:
    """An offer whose expiry is later than the current cutoff must not win."""
    token, vehicle, provider = await _seed(
        app_client, db_session, "accept-live-past-cutoff@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    offer = await _offer_for(db_session, booking["id"])
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    # A malformed/manually extended offer can still be live at the cutoff.
    await _set_offer_expiry(db_session, booking["id"], scheduled_at + timedelta(hours=1))

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(minutes=1),
    )
    rejected = await _accept(app_client, provider["token"], offer.id)

    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "booking_window_closed"
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    db_session.expire_all()
    assert (await _offer_for(db_session, booking["id"])).status == "pending"


@pytest.mark.asyncio
async def test_legacy_offer_from_a_shorter_ttl_cannot_bypass_the_current_cutoff(
    app_client, db_session, monkeypatch
) -> None:
    """An offer written when OFFER_TTL_MINUTES was smaller expires too late.

    The booking cutoff is derived from the current TTL, so a legacy offer whose
    own expiry sits after that cutoff is still refused at acceptance time.
    """
    token, vehicle, provider = await _seed(app_client, db_session, "accept-legacy-ttl@example.com")
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    offer = await _offer_for(db_session, booking["id"])
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())
    legacy_ttl = max(1, _ttl_minutes() - 5)
    legacy_expiry = scheduled_at - timedelta(minutes=legacy_ttl)
    assert legacy_expiry > cutoff

    await _set_offer_expiry(db_session, booking["id"], legacy_expiry)

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    rejected = await _accept(app_client, provider["token"], offer.id)

    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "booking_window_closed"
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    db_session.expire_all()
    assert (await _offer_for(db_session, booking["id"])).status == "pending"


@pytest.mark.asyncio
async def test_sweep_waits_for_the_scheduled_acceptance_window(
    app_client, db_session, monkeypatch
) -> None:
    token, vehicle, provider = await _seed(
        app_client, db_session, "sched-sweep@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    # The default sweep runs long before the cutoff and must leave the job open.
    await _sweep(app_client, provider["admin_token"])
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    assert (await _offer_for(db_session, booking["id"])).status == "pending"

    # Even after the immediate-booking TTL would have elapsed, the scheduled
    # window is still open.
    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff - timedelta(minutes=1),
    )
    await _sweep(app_client, provider["admin_token"])
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    assert (await _offer_for(db_session, booking["id"])).status == "pending"

    # One second after the cutoff the acceptance window has genuinely ended.
    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    swept = await _sweep(app_client, provider["admin_token"])
    assert swept["expired_offers"] >= 1
    assert swept["expired_bookings"] >= 1
    assert (await _detail(app_client, token, booking["id"]))["status"] == "expired"
    assert (await _offer_for(db_session, booking["id"])).status == "expired"


@pytest.mark.asyncio
async def test_scheduled_booking_with_a_stale_short_offer_waits_for_the_cutoff(
    app_client, db_session, monkeypatch
) -> None:
    """A future scheduled booking is not a sweep candidate at all.

    An older build could have written an offer with the shorter immediate TTL
    (already lapsed). The sweep must not touch a booking whose own cutoff is
    still in the future: the offer stays hidden by ``expires_at`` until the
    cutoff, when both the offer and the booking are expired in one pass.
    """
    token, vehicle, provider = await _seed(
        app_client, db_session, "sched-legacy@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    await db_session.execute(
        BookingOffer.__table__.update()
        .where(BookingOffer.booking_id == UUID(booking["id"]))
        .values(expires_at=utcnow() - timedelta(minutes=1))
    )
    await db_session.commit()

    early = await _sweep(app_client, provider["admin_token"])
    assert early["expired_offers"] == 0
    assert early["expired_bookings"] == 0
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
    assert (await _offer_for(db_session, booking["id"])).status == "pending"

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    swept = await _sweep(app_client, provider["admin_token"])
    assert swept["expired_offers"] == 1
    assert swept["expired_bookings"] == 1
    assert (await _detail(app_client, token, booking["id"]))["status"] == "expired"
    assert (await _offer_for(db_session, booking["id"])).status == "expired"


@pytest.mark.asyncio
async def test_near_term_scheduled_booking_is_rejected_with_a_structured_error(
    app_client, db_session
) -> None:
    token, vehicle, _provider = await _seed(
        app_client, db_session, "sched-too-soon@example.com"
    )
    too_soon = (utcnow() + _min_lead() - timedelta(minutes=1)).replace(microsecond=0)

    create = await app_client.post(
        "/api/v1/bookings",
        json={
            "vehicle_id": vehicle["id"],
            "issue_tag": "flat_tire",
            "lat": COIMBATORE["lat"],
            "lon": COIMBATORE["lon"],
            "scheduled_at": too_soon.isoformat(),
        },
        headers=auth_header(token),
    )
    assert create.status_code == 422, create.text
    body = create.json()["error"]
    assert body["code"] == "scheduled_too_soon"
    assert body["details"]["minimum_lead_minutes"] == _ttl_minutes() * 2
    assert body["details"]["offer_ttl_minutes"] == _ttl_minutes()

    estimate = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "issue_tag": "flat_tire",
            "lat": COIMBATORE["lat"],
            "lon": COIMBATORE["lon"],
            "scheduled_at": too_soon.isoformat(),
        },
        headers=auth_header(token),
    )
    assert estimate.status_code == 422, estimate.text
    assert estimate.json()["error"]["code"] == "scheduled_too_soon"


@pytest.mark.asyncio
async def test_scheduled_at_with_a_non_utc_offset_keeps_the_same_instant(
    app_client, db_session
) -> None:
    token, vehicle, _provider = await _seed(
        app_client, db_session, "sched-ist@example.com"
    )
    ist = timezone(timedelta(hours=5, minutes=30))
    scheduled_ist = (utcnow() + timedelta(days=1)).astimezone(ist).replace(microsecond=0)
    booking = await _create_scheduled(
        app_client, token, vehicle["id"], scheduled_ist
    )
    offer = await _offer_for(db_session, booking["id"])

    raw = booking["scheduled_at"]
    assert raw is not None
    stored = datetime.fromisoformat(raw)
    # SQLite stores a wall clock without the offset, so the true instant
    # round-trip is proven against PostgreSQL in the concurrency suite. Here we
    # require the offset to be accepted and the expiry to be derived from the
    # real instant, not the wall clock.
    assert stored.replace(tzinfo=None) == scheduled_ist.replace(tzinfo=None)
    expected = scheduled_ist.astimezone(UTC) - timedelta(minutes=_ttl_minutes())
    assert abs(as_utc(offer.expires_at) - expected) < timedelta(seconds=2)


@pytest.mark.asyncio
async def test_estimate_reports_the_derived_minimum_lead(app_client, db_session) -> None:
    customer = await register(app_client, email="sched-lead@example.com")
    response = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "issue_tag": "flat_tire",
            "lat": COIMBATORE["lat"],
            "lon": COIMBATORE["lon"],
        },
        headers=auth_header(customer["access_token"]),
    )
    assert response.status_code == 200, response.text
    assert response.json()["scheduled_min_lead_minutes"] == _ttl_minutes() * 2


# ── a scheduled booking stays open until its own cutoff ───────────────────


@pytest.mark.asyncio
async def test_scheduled_booking_with_no_matching_providers_stays_open_before_cutoff(
    app_client, db_session, monkeypatch
) -> None:
    customer = await register(app_client, email="sched-no-match@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    # An admin is needed for the sweep, but no provider is onboarded, so this
    # booking dispatches zero offers.
    admin_token = await make_admin(db_session)

    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    assert (
        await db_session.scalar(
            select(func.count())
            .select_from(BookingOffer)
            .where(BookingOffer.booking_id == UUID(booking["id"]))
        )
    ) == 0

    swept = await _sweep(app_client, admin_token)
    assert swept["expired_bookings"] == 0
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    swept = await _sweep(app_client, admin_token)
    assert swept["expired_bookings"] == 1
    assert (await _detail(app_client, token, booking["id"]))["status"] == "expired"


@pytest.mark.asyncio
async def test_scheduled_booking_with_all_offers_declined_stays_open_before_cutoff(
    app_client, db_session, monkeypatch
) -> None:
    token, vehicle, provider = await _seed(
        app_client, db_session, "sched-all-declined@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)
    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())

    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert offers.status_code == 200, offers.text
    assert len(offers.json()) == 1
    declined = await app_client.post(
        f"/api/v1/offers/{offers.json()[0]['id']}/decline",
        headers=auth_header(provider["token"]),
    )
    assert declined.status_code == 204, declined.text
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"

    swept = await _sweep(app_client, provider["admin_token"])
    assert swept["expired_bookings"] == 0
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"

    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    swept = await _sweep(app_client, provider["admin_token"])
    assert swept["expired_bookings"] == 1
    assert (await _detail(app_client, token, booking["id"]))["status"] == "expired"


@pytest.mark.asyncio
async def test_future_scheduled_bookings_do_not_starve_an_expired_immediate_booking(
    db_session, monkeypatch
) -> None:
    """The candidate window is ordered by ``created_at``; future scheduled jobs
    must not fill it while an immediate job is genuinely ready to expire."""
    fixed_now = utcnow().replace(microsecond=0)
    customer = User(
        email=f"starve-{uuid4().hex[:8]}@example.com",
        full_name="Starvation Customer",
        password_hash="x",
    )
    db_session.add(customer)
    await db_session.flush()
    vehicle = Vehicle(
        owner_user_id=customer.id,
        make="Honda",
        model="City",
        plate_normalized=uuid4().hex[:10],
    )
    db_session.add(vehicle)
    await db_session.flush()

    future_ids = []
    for index in range(3):
        future = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="flat_tire",
            location_lat=11.0168,
            location_lon=76.9558,
            scheduled_at=fixed_now + timedelta(days=2),
            created_at=fixed_now - timedelta(hours=3 - index),
        )
        db_session.add(future)
        await db_session.flush()
        future_ids.append(future.id)

    immediate = Booking(
        customer_id=customer.id,
        vehicle_id=vehicle.id,
        status="searching",
        issue_tag="flat_tire",
        location_lat=11.0168,
        location_lon=76.9558,
        created_at=fixed_now,
    )
    db_session.add(immediate)
    await db_session.flush()
    immediate_id = immediate.id
    await db_session.commit()

    monkeypatch.setattr("app.services.bookings.utcnow", lambda: fixed_now)
    # The future bookings sort first; with limit=1 they would consume the whole
    # window if they were still candidates.
    result = await expire_stale_offers(db_session, limit=1)
    await db_session.commit()

    assert result.expired_bookings == 1
    assert (
        await db_session.scalar(
            select(Booking.status).where(Booking.id == immediate_id)
        )
    ) == "expired"
    for booking_id in future_ids:
        assert (
            await db_session.scalar(
                select(Booking.status).where(Booking.id == booking_id)
            )
        ) == "searching"


# ── redispatch is a locked, cutoff-aware operation ────────────────────────


@pytest.mark.asyncio
async def test_redispatch_before_cutoff_reaches_a_newly_available_provider(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="redispatch-ok@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)

    provider_user = await register(app_client, email="redispatch-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    response = await app_client.post(
        f"/api/v1/bookings/{booking['id']}/redispatch",
        headers=auth_header(token),
    )
    assert response.status_code == 200, response.text
    offers = response.json()
    assert len(offers) == 1
    expires_at = as_utc(datetime.fromisoformat(offers[0]["expires_at"]))
    expected = scheduled_at - timedelta(minutes=_ttl_minutes())
    assert abs(expires_at - expected) < timedelta(seconds=2)

    visible = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert visible.status_code == 200, visible.text
    assert [item["id"] for item in visible.json()] == [offers[0]["id"]]
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"


@pytest.mark.asyncio
async def test_redispatch_after_cutoff_is_rejected_without_creating_offers(
    app_client, db_session, monkeypatch
) -> None:
    customer = await register(app_client, email="redispatch-late@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)

    provider_user = await register(app_client, email="late-provider@example.com")
    await onboard_provider(app_client, db_session, provider_user["access_token"])

    cutoff = scheduled_at - timedelta(minutes=_ttl_minutes())
    monkeypatch.setattr(
        "app.services.bookings.utcnow",
        lambda: cutoff + timedelta(seconds=1),
    )
    response = await app_client.post(
        f"/api/v1/bookings/{booking['id']}/redispatch",
        headers=auth_header(token),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "booking_window_closed"
    assert (
        await db_session.scalar(
            select(func.count())
            .select_from(BookingOffer)
            .where(BookingOffer.booking_id == UUID(booking["id"]))
        )
    ) == 0


@pytest.mark.asyncio
async def test_redispatch_rejects_a_non_owner(app_client, db_session) -> None:
    customer = await register(app_client, email="redispatch-owner@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)

    other = await register(app_client, email="redispatch-other@example.com")
    response = await app_client.post(
        f"/api/v1/bookings/{booking['id']}/redispatch",
        headers=auth_header(other["access_token"]),
    )
    assert response.status_code == 404, response.text


@pytest.mark.asyncio
async def test_redispatch_keeps_the_immediate_booking_behaviour(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="redispatch-now@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    booking = await create_booking(app_client, token, vehicle["id"])

    provider_user = await register(app_client, email="now-provider@example.com")
    await onboard_provider(app_client, db_session, provider_user["access_token"])

    response = await app_client.post(
        f"/api/v1/bookings/{booking['id']}/redispatch",
        headers=auth_header(token),
    )
    assert response.status_code == 200, response.text
    assert len(response.json()) == 1
    expires_at = as_utc(datetime.fromisoformat(response.json()[0]["expires_at"]))
    assert abs(expires_at - (utcnow() + timedelta(minutes=_ttl_minutes()))) < (
        timedelta(seconds=5)
    )
