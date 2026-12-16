"""Offer-expiry sweep: state transitions, idempotency, worker and lease safety."""

from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app.db.base import utcnow
from app.db.session import get_session_factory
from app.jobs import expire_offers as sweep_job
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


# ── L-1: failed or cancelled sweeps roll back and release the lease ───────


async def test_failed_sweep_rolls_back_and_leaves_the_offer_pending(
    db_session, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_booking(db_session)

    async def failing_sweep(session):
        await session.execute(
            update(BookingOffer)
            .where(BookingOffer.id == offer_id)
            .values(status="expired")
        )
        raise RuntimeError("database went away mid-sweep")

    monkeypatch.setattr(sweep_job, "expire_stale_offers", failing_sweep)

    with pytest.raises(RuntimeError, match="database went away"):
        await run_once()

    # The half-written update must not commit.
    assert await _read_fresh(booking_id, offer_id) == ("searching", "pending", 0)


async def test_cancelled_sweep_rolls_back_and_releases_the_process_lease(
    db_session, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_booking(db_session)
    original = sweep_job.expire_stale_offers

    async def cancelling_sweep(session):
        await session.execute(
            update(BookingOffer)
            .where(BookingOffer.id == offer_id)
            .values(status="expired")
        )
        raise asyncio.CancelledError()

    monkeypatch.setattr(sweep_job, "expire_stale_offers", cancelling_sweep)
    with pytest.raises(asyncio.CancelledError):
        await run_once()

    assert await _read_fresh(booking_id, offer_id) == ("searching", "pending", 0)

    # A cancellation must not strand the in-process lease: the next sweep runs.
    monkeypatch.setattr(sweep_job, "expire_stale_offers", original)
    result = await run_once()
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (1, 1)
    assert await _read_fresh(booking_id, offer_id) == ("expired", "expired", 1)


# ── M-1: the lease and the sweep share one PostgreSQL connection ──────────


class _StubConnection:
    """Minimal asyncpg-like connection for the advisory-lock context manager."""

    def __init__(
        self,
        *,
        acquire: bool = True,
        fail_unlock: bool = False,
        cancel_commit: bool = False,
        fail_commit: bool = False,
    ) -> None:
        self._acquire = acquire
        self._fail_unlock = fail_unlock
        self._cancel_commit = cancel_commit
        self._fail_commit = fail_commit
        self.calls: list[str] = []

    async def scalar(self, statement, parameters):
        assert "pg_try_advisory_lock" in str(statement)
        return self._acquire

    async def commit(self) -> None:
        self.calls.append("commit")
        if self._cancel_commit:
            raise asyncio.CancelledError()
        if self._fail_commit:
            raise RuntimeError("post-acquire commit failed")

    async def rollback(self) -> None:
        self.calls.append("rollback")

    async def invalidate(self) -> None:
        self.calls.append("invalidate")

    async def execute(self, statement, parameters):
        self.calls.append(str(statement))
        if self._fail_unlock and "unlock" in str(statement):
            raise RuntimeError("unlock failed")
        return None


class _StubEngine:
    """Engine stand-in that reports PostgreSQL and yields a fixed connection."""

    class dialect:
        name = "postgresql"

    def __init__(self, connection: _StubConnection) -> None:
        self._connection = connection

    def connect(self):
        connection = self._connection

        class _Context:
            async def __aenter__(self):
                return connection

            async def __aexit__(self, *exc_info):
                return False

        return _Context()


async def test_sweep_session_is_bound_to_the_leased_connection() -> None:
    connection = _StubConnection()
    engine = _StubEngine(connection)

    async with sweep_job._sweep_lease(engine) as (acquired, factory):
        assert acquired is True
        assert factory is not None
        # The same connection that holds the lock also runs the sweep.
        assert factory.kw["bind"] is connection
        # The lock-acquisition transaction was closed before the sweep began.
        assert connection.calls[0] == "commit"

    assert any("pg_advisory_unlock" in call for call in connection.calls)
    # The connection is left clean for the pool before it is returned.
    assert "rollback" in connection.calls
    assert "pg_advisory_unlock" in connection.calls[-1]


async def test_skipped_postgres_lease_does_not_commit_or_unlock() -> None:
    connection = _StubConnection(acquire=False)
    engine = _StubEngine(connection)

    async with sweep_job._sweep_lease(engine) as (acquired, factory):
        assert acquired is False
        assert factory is None

    assert connection.calls == []


async def test_unlock_failure_does_not_mask_the_sweep_error() -> None:
    connection = _StubConnection(fail_unlock=True)
    engine = _StubEngine(connection)

    with pytest.raises(RuntimeError, match="sweep exploded"):
        async with sweep_job._sweep_lease(engine) as (acquired, factory):
            assert acquired is True
            assert factory is not None
            raise RuntimeError("sweep exploded")

    assert any("pg_advisory_unlock" in call for call in connection.calls)
    assert "invalidate" in connection.calls


# ── O-3: cancellation/failure of the post-acquire commit still cleans up ──


async def test_cancellation_during_post_acquire_commit_releases_the_lease() -> None:
    connection = _StubConnection(cancel_commit=True)
    engine = _StubEngine(connection)

    with pytest.raises(asyncio.CancelledError):
        async with sweep_job._sweep_lease(engine):
            pytest.fail("the lease must not be yielded when the commit is cancelled")

    # Cleanup ran on the same connection despite never entering the body.
    assert connection.calls[0] == "commit"
    assert "rollback" in connection.calls
    assert any("pg_advisory_unlock" in call for call in connection.calls)
    assert "invalidate" not in connection.calls


async def test_commit_failure_is_not_masked_by_a_failing_unlock() -> None:
    connection = _StubConnection(fail_commit=True, fail_unlock=True)
    engine = _StubEngine(connection)

    with pytest.raises(RuntimeError, match="post-acquire commit failed"):
        async with sweep_job._sweep_lease(engine):
            pytest.fail("the lease must not be yielded when the commit fails")

    assert "rollback" in connection.calls
    assert any("pg_advisory_unlock" in call for call in connection.calls)
    # The failed unlock drops the connection so the session lock cannot strand.
    assert "invalidate" in connection.calls


async def test_cancellation_during_post_acquire_commit_survives_a_failing_unlock() -> None:
    connection = _StubConnection(cancel_commit=True, fail_unlock=True)
    engine = _StubEngine(connection)

    with pytest.raises(asyncio.CancelledError):
        async with sweep_job._sweep_lease(engine):
            pytest.fail("the lease must not be yielded when the commit is cancelled")

    assert "invalidate" in connection.calls
