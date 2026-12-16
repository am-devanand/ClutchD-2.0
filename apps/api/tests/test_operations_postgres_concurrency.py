"""Real PostgreSQL concurrency tests for the staging operations.

SQLite serialises writers, and it has neither advisory locks nor real row locks,
so it cannot prove that two bootstrap attempts or two sweep workers behave
correctly when they genuinely race. These tests build a disposable PostgreSQL
database through the real Alembic migrations and drive independent sessions, so
``pg_advisory_xact_lock`` / ``pg_try_advisory_lock`` are real.

They are skipped unless ``TEST_POSTGRES_URL`` is set, exactly like the other
PostgreSQL suites. ``REQUIRE_POSTGRES=1`` turns a missing URL into a failure so
CI cannot silently skip them.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncConnection, async_sessionmaker, create_async_engine

from app.db.base import utcnow
from app.jobs import expire_offers as sweep_job
from app.jobs.expire_offers import run_once
from app.models import (
    AuditLog,
    Booking,
    BookingOffer,
    DeploymentIdentity,
    Provider,
    RoleAssignment,
    User,
    Vehicle,
)
from app.services.admin_bootstrap import AdminBootstrapError, bootstrap_admin
from app.services.bookings import expire_stale_offers

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.asyncio,
]


@pytest.fixture(autouse=True)
def require_postgres_server() -> None:
    if TEST_POSTGRES_URL:
        return
    if REQUIRE_POSTGRES:
        pytest.fail(
            "REQUIRE_POSTGRES=1 but TEST_POSTGRES_URL is not set; "
            "point it at a disposable PostgreSQL server"
        )
    pytest.skip("TEST_POSTGRES_URL is not set; PostgreSQL concurrency tests skipped")


def _dsn(database: str) -> str:
    parts = urlsplit(TEST_POSTGRES_URL)
    return urlunsplit(("postgresql", parts.netloc, f"/{database}", "", ""))


def _async_dsn(database: str) -> str:
    return _dsn(database).replace("postgresql://", "postgresql+asyncpg://", 1)


async def _admin_execute(statement: str) -> None:
    connection = await asyncpg.connect(_dsn("postgres"))
    try:
        await connection.execute(statement)
    finally:
        await connection.close()


def _alembic(database: str, *args: str) -> None:
    env = {
        **os.environ,
        "APP_ENV": "development",
        "DATABASE_URL": _async_dsn(database),
        "JWT_SECRET": "operations-test-" + "s" * 40,
        "REDIS_URL": "memory://",
        "PAYMENT_GATEWAY": "fake",
    }
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=API_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert result.returncode == 0, (
        f"alembic {' '.join(args)} failed on PostgreSQL (database {database})\n"
        f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )


@pytest.fixture
def concurrency_database():
    name = f"clutchd_ops_conc_{uuid.uuid4().hex[:8]}"
    asyncio.run(_admin_execute(f'CREATE DATABASE "{name}"'))
    try:
        yield name
    finally:
        asyncio.run(_admin_execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest_asyncio.fixture
async def engine(concurrency_database):
    _alembic(concurrency_database, "upgrade", "head")
    engine = create_async_engine(_async_dsn(concurrency_database))
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def factory(engine):
    return async_sessionmaker(engine, expire_on_commit=False)


async def _add_eligible_user(factory, label: str) -> str:
    async with factory() as session:
        user = User(
            email=f"{label}-{uuid.uuid4().hex[:8]}@example.com",
            full_name=label,
            password_hash="x",
            is_active=True,
            mfa_enabled=True,
        )
        user.roles.append(RoleAssignment(role="customer"))
        session.add(user)
        await session.commit()
        return user.email


async def _seed_identity(factory, environment: str = "staging") -> None:
    async with factory() as session:
        session.add(DeploymentIdentity(id=1, environment=environment))
        await session.commit()


async def _count(factory, model, *conditions) -> int:
    async with factory() as session:
        value = await session.scalar(
            select(func.count()).select_from(model).where(*conditions)
        )
        return int(value or 0)


async def _seed_expired_offer(factory) -> tuple[uuid.UUID, uuid.UUID]:
    async with factory() as session:
        suffix = uuid.uuid4().hex[:10]
        customer = User(
            email=f"customer-{suffix}@example.com",
            full_name="Customer",
            password_hash="x",
        )
        provider_owner = User(
            email=f"provider-{suffix}@example.com",
            full_name="Provider",
            password_hash="x",
        )
        session.add_all([customer, provider_owner])
        await session.flush()

        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Maruti",
            model="Swift",
            plate_normalized=suffix[:15],
        )
        provider = Provider(
            owner_user_id=provider_owner.id,
            kind="mechanic",
            display_name="Provider",
            status="verified",
            verified=True,
            available=True,
            base_lat=11.0168,
            base_lon=76.9558,
        )
        session.add_all([vehicle, provider])
        await session.flush()

        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="brakes",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
        )
        session.add(booking)
        await session.flush()

        offer = BookingOffer(
            booking_id=booking.id,
            provider_id=provider.id,
            status="pending",
            expires_at=utcnow() - timedelta(minutes=1),
        )
        session.add(offer)
        await session.commit()
        return booking.id, offer.id


async def _offer_state(factory, booking_id, offer_id) -> tuple[str, str]:
    async with factory() as session:
        booking = await session.get(Booking, booking_id)
        offer = await session.get(BookingOffer, offer_id)
        return booking.status, offer.status


def _use_test_engine(monkeypatch, engine, factory) -> None:
    """Point the job module at the disposable database."""
    monkeypatch.setattr(sweep_job, "get_engine", lambda: engine)
    monkeypatch.setattr(sweep_job, "get_session_factory", lambda: factory)


# ── M-2.1: concurrent bootstrap ───────────────────────────────────────────


async def test_concurrent_bootstrap_creates_exactly_one_admin(factory) -> None:
    await _seed_identity(factory)
    emails = [
        await _add_eligible_user(factory, "first"),
        await _add_eligible_user(factory, "second"),
    ]

    async def attempt(email: str):
        async with factory() as session:
            try:
                result = await bootstrap_admin(
                    session, email=email, deployment_env="staging"
                )
                await session.commit()
                return ("ok", result.email)
            except AdminBootstrapError as exc:
                await session.rollback()
                return ("refused", exc.code)

    outcomes = await asyncio.wait_for(
        asyncio.gather(*(attempt(email) for email in emails)), timeout=30
    )

    assert sorted(outcome[0] for outcome in outcomes) == ["ok", "refused"]
    refused = [outcome[1] for outcome in outcomes if outcome[0] == "refused"]
    assert refused == ["admin_exists"]
    assert await _count(factory, RoleAssignment, RoleAssignment.role == "admin") == 1
    assert (
        await _count(factory, AuditLog, AuditLog.action == "admin.bootstrap") == 1
    )


# ── M-2.2: rollback after a failed transaction ────────────────────────────


async def test_bootstrap_rolls_back_when_the_transaction_aborts(factory) -> None:
    await _seed_identity(factory)
    email = await _add_eligible_user(factory, "aborted")

    with pytest.raises(RuntimeError, match="operator aborted"):
        async with factory() as session, session.begin():
            await bootstrap_admin(session, email=email, deployment_env="staging")
            raise RuntimeError("operator aborted before commit")

    assert await _count(factory, RoleAssignment, RoleAssignment.role == "admin") == 0
    assert (
        await _count(factory, AuditLog, AuditLog.action == "admin.bootstrap") == 0
    )


# ── M-2.3: simultaneous sweeps ────────────────────────────────────────────


async def test_two_simultaneous_sweeps_execute_only_once(
    factory, engine, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_expired_offer(factory)
    _use_test_engine(monkeypatch, engine, factory)

    started = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def slow_sweep(session):
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        return await expire_stale_offers(session)

    monkeypatch.setattr(sweep_job, "expire_stale_offers", slow_sweep)

    first = asyncio.create_task(run_once())
    await asyncio.wait_for(started.wait(), timeout=15)
    # The first sweep holds the lease; this second worker must skip.
    second = await asyncio.wait_for(run_once(), timeout=15)
    release.set()
    first_result = await asyncio.wait_for(first, timeout=30)

    assert first_result is not None
    assert (first_result.expired_offers, first_result.expired_bookings) == (1, 1)
    assert second is None
    assert calls == 1
    assert await _offer_state(factory, booking_id, offer_id) == ("expired", "expired")


# ── M-2.4/5: the lease is released after failure and cancellation ─────────


async def test_lease_is_released_after_a_failed_sweep(
    factory, engine, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_expired_offer(factory)
    _use_test_engine(monkeypatch, engine, factory)

    calls = 0

    async def flaky_sweep(session):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("database temporarily unavailable")
        return await expire_stale_offers(session)

    monkeypatch.setattr(sweep_job, "expire_stale_offers", flaky_sweep)

    with pytest.raises(RuntimeError, match="temporarily unavailable"):
        await run_once()

    # If the failed run stranded the advisory lock, this would return None.
    result = await asyncio.wait_for(run_once(), timeout=30)
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (1, 1)
    assert calls == 2
    assert await _offer_state(factory, booking_id, offer_id) == ("expired", "expired")


async def test_lease_is_released_after_a_cancelled_sweep(
    factory, engine, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_expired_offer(factory)
    _use_test_engine(monkeypatch, engine, factory)

    started = asyncio.Event()

    async def blocking_sweep(session):
        started.set()
        await asyncio.sleep(30)
        return await expire_stale_offers(session)

    monkeypatch.setattr(sweep_job, "expire_stale_offers", blocking_sweep)

    task = asyncio.create_task(run_once())
    await asyncio.wait_for(started.wait(), timeout=15)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    # The cancelled task released the lock, so a fresh sweep can run.
    monkeypatch.setattr(sweep_job, "expire_stale_offers", expire_stale_offers)
    result = await asyncio.wait_for(run_once(), timeout=30)
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (1, 1)
    assert await _offer_state(factory, booking_id, offer_id) == ("expired", "expired")


# ── O-3: cancellation of the post-acquire commit releases the lock ─────────


async def test_lease_is_released_when_the_post_acquire_commit_is_cancelled(
    factory, engine, monkeypatch
) -> None:
    booking_id, offer_id = await _seed_expired_offer(factory)
    _use_test_engine(monkeypatch, engine, factory)

    real_commit = AsyncConnection.commit
    cancelled_once = False

    async def cancelling_commit(self) -> None:
        nonlocal cancelled_once
        if not cancelled_once:
            cancelled_once = True
            raise asyncio.CancelledError()
        await real_commit(self)

    monkeypatch.setattr(AsyncConnection, "commit", cancelling_commit)

    # Hold a probe connection open for the whole attempt: it is a different
    # physical session from the lease connection, so acquiring the lock on it
    # afterwards proves the lease was released, not merely re-entrant.
    async with engine.connect() as probe:
        with pytest.raises(asyncio.CancelledError):
            await run_once()

        acquired = await probe.scalar(
            text("SELECT pg_try_advisory_lock(:key)"),
            {"key": sweep_job.SWEEP_LOCK_KEY},
        )
        assert acquired is True
        await probe.execute(
            text("SELECT pg_advisory_unlock(:key)"),
            {"key": sweep_job.SWEEP_LOCK_KEY},
        )
        await probe.commit()

    # And a normal sweep still runs afterwards.
    monkeypatch.undo()
    _use_test_engine(monkeypatch, engine, factory)
    result = await asyncio.wait_for(run_once(), timeout=30)
    assert result is not None
    assert (result.expired_offers, result.expired_bookings) == (1, 1)
    assert await _offer_state(factory, booking_id, offer_id) == ("expired", "expired")
