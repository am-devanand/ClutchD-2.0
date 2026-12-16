"""Offer-expiry sweep: state transitions, idempotency and worker behaviour."""

from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from app.db.base import utcnow
from app.db.session import get_session_factory
from app.jobs.expire_offers import run_once
from app.jobs.expire_offers_worker import run_forever
from app.models import Booking, BookingEvent, BookingOffer, Provider, User, Vehicle


async def _seed_booking(
    session,
    *,
    offer_expires_in_minutes: int = -1,
    scheduled_at=None,
    status: str = "searching",
) -> tuple:
    suffix = utcnow().strftime("%H%M%S%f")
    customer = User(
        email=f"customer-{suffix}@example.com",
        full_name="Customer",
        password_hash="not-a-real-hash",
        is_active=True,
    )
    provider_user = User(
        email=f"provider-{suffix}@example.com",
        full_name="Provider",
        password_hash="not-a-real-hash",
        is_active=True,
    )
    session.add_all([customer, provider_user])
    await session.flush()

    provider = Provider(
        owner_user_id=provider_user.id,
        kind="mechanic",
        display_name="Provider",
        status="verified",
        verified=True,
        available=True,
        base_lat=11.0168,
        base_lon=76.9558,
    )
    vehicle = Vehicle(
        owner_user_id=customer.id,
        make="Maruti",
        model="Swift",
        year=2020,
        plate_normalized=f"TN{suffix[-6:]}",
    )
    session.add_all([provider, vehicle])
    await session.flush()

    booking = Booking(
        customer_id=customer.id,
        vehicle_id=vehicle.id,
        status=status,
        issue_tag="brakes",
        location_lat=11.0168,
        location_lon=76.9558,
        scheduled_at=scheduled_at,
    )
    session.add(booking)
    await session.flush()

    offer = BookingOffer(
        booking_id=booking.id,
        provider_id=provider.id,
        status="pending",
        expires_at=utcnow() + timedelta(minutes=offer_expires_in_minutes),
    )
    session.add(offer)
    await session.commit()
    return booking.id, offer.id


async def _read_fresh(booking_id, offer_id):
    factory = get_session_factory()
    async with factory() as session:
        booking = await session.get(Booking, booking_id)
        offer = await session.get(BookingOffer, offer_id)
        events = await session.scalar(
            select(func.count())
            .select_from(BookingEvent)
            .where(BookingEvent.booking_id == booking_id)
        )
        return booking.status, offer.status, int(events or 0)


async def test_expired_offer_closes_searching_booking_once(db_session) -> None:
    booking_id, offer_id = await _seed_booking(db_session)

    first = await run_once()
    assert first is not None
    assert (first.expired_offers, first.expired_bookings) == (1, 1)

    # A second tick must observe nothing left to do and must not append a
    # second event.
    second = await run_once()
    assert second is not None
    assert (second.expired_offers, second.expired_bookings) == (0, 0)
    assert await _read_fresh(booking_id, offer_id) == ("expired", "expired", 1)


async def test_live_offer_keeps_the_booking_searching(db_session) -> None:
    booking_id, offer_id = await _seed_booking(
        db_session, offer_expires_in_minutes=30
    )

    result = await run_once()
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (0, 0)
    assert await _read_fresh(booking_id, offer_id) == ("searching", "pending", 0)


async def test_future_scheduled_booking_is_not_closed_early(db_session) -> None:
    # A legacy offer written with an already-lapsed expiry must still wait for
    # the scheduled acceptance cutoff, not close the booking immediately.
    booking_id, offer_id = await _seed_booking(
        db_session,
        offer_expires_in_minutes=-1,
        scheduled_at=utcnow() + timedelta(hours=2),
    )

    result = await run_once()
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (0, 0)
    assert await _read_fresh(booking_id, offer_id) == ("searching", "pending", 0)


async def test_lapsed_offer_on_a_finished_booking_is_expired_only(db_session) -> None:
    booking_id, offer_id = await _seed_booking(
        db_session, status="completed"
    )

    result = await run_once()
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (1, 0)
    # The offer is closed for hygiene, but the booking's terminal state and
    # timeline are untouched.
    assert await _read_fresh(booking_id, offer_id) == ("completed", "expired", 0)


async def test_overlapping_runs_execute_at_most_one_sweep(db_session) -> None:
    booking_id, offer_id = await _seed_booking(db_session)

    results = await asyncio.gather(run_once(), run_once())

    assert sum(result is not None for result in results) == 1
    assert await _read_fresh(booking_id, offer_id) == ("expired", "expired", 1)


async def test_worker_stops_after_one_successful_sweep() -> None:
    calls = 0
    stop = asyncio.Event()

    async def sweep() -> None:
        nonlocal calls
        calls += 1
        stop.set()

    await run_forever(stop=stop, interval_seconds=60, retry_seconds=1, sweep=sweep)
    assert calls == 1


async def test_worker_retries_a_failed_sweep_then_stops() -> None:
    calls = 0
    stop = asyncio.Event()

    async def sweep() -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("database temporarily unavailable")
        stop.set()

    await run_forever(stop=stop, interval_seconds=60, retry_seconds=1, sweep=sweep)
    assert calls == 2


async def test_worker_does_not_start_after_stop_is_set() -> None:
    stop = asyncio.Event()
    stop.set()
    calls = 0

    async def sweep() -> None:
        nonlocal calls
        calls += 1

    await run_forever(stop=stop, interval_seconds=60, retry_seconds=1, sweep=sweep)
    assert calls == 0


@pytest.mark.parametrize("interval,retry", [(10, 1), (60, 10), (3600, 600)])
def test_scheduler_bounds_are_valid(interval: int, retry: int) -> None:
    from app.core.config import Settings

    settings = Settings(
        app_env="test",
        deployment_env="development",
        database_url="sqlite+aiosqlite:///./test.db",
        jwt_secret="t" * 32,
        offer_expiry_interval_seconds=interval,
        offer_expiry_retry_seconds=retry,
    )
    assert settings.offer_expiry_interval_seconds == interval
    assert settings.offer_expiry_retry_seconds == retry


def test_scheduler_interval_rejects_sub_minute_polling() -> None:
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError):
        Settings(
            app_env="test",
            deployment_env="development",
            database_url="sqlite+aiosqlite:///./test.db",
            jwt_secret="t" * 32,
            offer_expiry_interval_seconds=5,
        )
