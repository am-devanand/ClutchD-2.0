"""Scheduled-booking offer expiry policy over the real ASGI app.

The offer TTL is the acceptance-window duration. An immediate booking keeps
``created_at + TTL``; a booking scheduled for a future slot expires one TTL
before that slot, so booking far ahead does not make the offer lapse 15 minutes
after confirm. The minimum notice is two TTLs: one full window for a provider to
act and one to expire before the slot.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from uuid import UUID

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.db.base import as_utc, utcnow
from app.models import BookingOffer
from tests.conftest import auth_header, register
from tests.test_booking_flow import create_booking, create_vehicle, onboard_provider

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
    app_client, db_session
) -> None:
    """A legacy offer written with the immediate TTL must not close the job.

    The offer row already lapsed, so the sweep has no live offer to keep the
    booking open. The scheduled-instant guard must still prevent an early
    ``expired`` transition until the real cutoff.
    """
    token, vehicle, provider = await _seed(
        app_client, db_session, "sched-legacy@example.com"
    )
    scheduled_at = (utcnow() + timedelta(days=1)).replace(microsecond=0)
    booking = await _create_scheduled(app_client, token, vehicle["id"], scheduled_at)

    await db_session.execute(
        BookingOffer.__table__.update()
        .where(BookingOffer.booking_id == UUID(booking["id"]))
        .values(expires_at=utcnow() - timedelta(minutes=1))
    )
    await db_session.commit()

    swept = await _sweep(app_client, provider["admin_token"])
    assert swept["expired_bookings"] == 0
    assert (await _detail(app_client, token, booking["id"]))["status"] == "searching"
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
