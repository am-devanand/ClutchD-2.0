"""Real concurrency tests for the booking offer lifecycle on PostgreSQL.

SQLite serialises writers and treats ``SELECT ... FOR UPDATE`` as a no-op, so a
sequential test cannot prove that only one provider wins a job. These tests
build a disposable PostgreSQL database through the real Alembic migrations and
drive ``accept_offer`` / ``cancel_booking`` from independent ``AsyncSession``
objects so the row locks are genuinely contended.

They are skipped unless ``TEST_POSTGRES_URL`` is set, exactly like the payment
concurrency and migration tests. ``REQUIRE_POSTGRES=1`` turns a missing URL
into a failure so CI cannot silently skip them.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import types
import uuid
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import as_utc, utcnow
from app.domain import scheduling
from app.models import (  # noqa: F401 - importing registers every table
    Booking,
    BookingEvent,
    BookingOffer,
    Provider,
    User,
    Vehicle,
)
from app.services.bookings import (
    accept_offer,
    cancel_booking,
    expire_stale_offers,
    redispatch_offers,
)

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
        "JWT_SECRET": "concurrency-test-" + "s" * 40,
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
    name = f"clutchd_booking_conc_{uuid.uuid4().hex[:8]}"
    asyncio.run(_admin_execute(f'CREATE DATABASE "{name}"'))
    try:
        yield name
    finally:
        asyncio.run(_admin_execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest_asyncio.fixture
async def engine(concurrency_database):
    # Real migrations, so the constraints and indexes are the deployed ones.
    _alembic(concurrency_database, "upgrade", "head")
    engine = create_async_engine(_async_dsn(concurrency_database))
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def factory(engine):
    return async_sessionmaker(engine, expire_on_commit=False)


class Seeded:
    def __init__(
        self,
        *,
        customer_id,
        booking_id,
        offer_ids: dict[str, uuid.UUID],
        provider_ids: dict[str, uuid.UUID],
        owner_ids: dict[str, uuid.UUID],
    ) -> None:
        self.customer_id = customer_id
        self.booking_id = booking_id
        self.offer_ids = offer_ids
        self.provider_ids = provider_ids
        self.owner_ids = owner_ids


async def _seed_two_offers(factory) -> Seeded:
    """A searching booking with one pending offer for each of two providers."""
    async with factory() as session:
        customer = User(
            email=f"customer-{uuid.uuid4().hex[:10]}@example.com",
            full_name="Concurrency Customer",
            password_hash="x",
        )
        session.add(customer)
        await session.flush()
        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Honda",
            model="City",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()
        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="flat_tire",
            description="Front left tyre is flat",
            address="RS Puram, Coimbatore",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
        )
        session.add(booking)
        await session.flush()

        offers: dict[str, uuid.UUID] = {}
        providers: dict[str, uuid.UUID] = {}
        owners: dict[str, uuid.UUID] = {}
        for label in ("a", "b"):
            owner = User(
                email=f"provider-{label}-{uuid.uuid4().hex[:10]}@example.com",
                full_name=f"Provider {label.upper()}",
                password_hash="x",
            )
            session.add(owner)
            await session.flush()
            provider = Provider(
                owner_user_id=owner.id,
                kind="mechanic",
                display_name=f"Provider {label.upper()}",
                status="verified",
                verified=True,
                available=True,
                base_lat=11.02,
                base_lon=76.96,
            )
            session.add(provider)
            await session.flush()
            offer = BookingOffer(
                booking_id=booking.id,
                provider_id=provider.id,
                status="pending",
                expires_at=utcnow() + timedelta(minutes=10),
            )
            session.add(offer)
            await session.flush()
            offers[label] = offer.id
            providers[label] = provider.id
            owners[label] = owner.id

        await session.commit()
        return Seeded(
            customer_id=customer.id,
            booking_id=booking.id,
            offer_ids=offers,
            provider_ids=providers,
            owner_ids=owners,
        )


async def _count(factory, model, **filters) -> int:
    async with factory() as session:
        statement = select(func.count()).select_from(model)
        for column, value in filters.items():
            statement = statement.where(getattr(model, column) == value)
        return (await session.scalar(statement)) or 0


async def _booking(factory, booking_id) -> Booking:
    async with factory() as session:
        return await session.get(Booking, booking_id)


async def _attempt_accept(factory, offer_id, owner_id) -> str | int:
    """Run one accept in its own transaction; return its outcome, never raise."""
    async with factory() as session, session.begin():
        try:
            await accept_offer(session, offer_id, types.SimpleNamespace(id=owner_id))
            return "accepted"
        except ApiError as exc:
            return exc.status_code


# ── two providers, one job ────────────────────────────────────────────────


async def test_two_simultaneous_accepts_assign_exactly_one_provider(factory) -> None:
    seeded = await _seed_two_offers(factory)

    # A barrier releases both attempts into accept_offer at the same instant.
    # The booking row lock then decides the winner; the loser blocks until the
    # winner commits and must observe the committed "assigned" state.
    barrier = asyncio.Barrier(2)

    async def attempt(label: str) -> str | int:
        async with factory() as session, session.begin():
            await barrier.wait()
            try:
                await accept_offer(
                    session,
                    seeded.offer_ids[label],
                    types.SimpleNamespace(id=seeded.owner_ids[label]),
                )
                return "accepted"
            except ApiError as exc:
                return exc.status_code

    outcomes = await asyncio.gather(attempt("a"), attempt("b"))

    assert sorted(outcomes, key=str) == [409, "accepted"], outcomes

    winner = "a" if outcomes[0] == "accepted" else "b"
    loser = "b" if winner == "a" else "a"

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "assigned"
    assert booking.provider_id == seeded.provider_ids[winner]
    assert booking.assigned_at is not None

    # Exactly one accepted offer, and the competing offer is closed.
    assert (
        await _count(factory, BookingOffer, booking_id=seeded.booking_id, status="accepted")
        == 1
    )
    assert (
        await _count(factory, BookingOffer, booking_id=seeded.booking_id, status="declined")
        == 1
    )
    accepted_offer = (
        await _read_offer(factory, seeded.offer_ids[winner])
    )
    assert accepted_offer.status == "accepted"
    assert (await _read_offer(factory, seeded.offer_ids[loser])).status == "declined"

    # Exactly one assignment event: the loser never wrote a second one.
    assert (
        await _count(
            factory,
            BookingEvent,
            booking_id=seeded.booking_id,
            to_status="assigned",
        )
        == 1
    )


async def _read_offer(factory, offer_id) -> BookingOffer:
    async with factory() as session:
        return await session.get(BookingOffer, offer_id)


# ── accept versus cancel ──────────────────────────────────────────────────


async def test_cancel_that_wins_the_lock_cannot_be_resurrected_by_accept(
    factory,
) -> None:
    seeded = await _seed_two_offers(factory)

    cancel_locked = asyncio.Event()
    accept_started = asyncio.Event()

    async def do_cancel() -> str:
        async with factory() as session, session.begin():
            # Hold the booking row, then let the accept attempt start and block.
            await session.execute(
                select(Booking)
                .where(Booking.id == seeded.booking_id)
                .with_for_update()
            )
            cancel_locked.set()
            await accept_started.wait()
            booking = await session.get(Booking, seeded.booking_id)
            await cancel_booking(
                session,
                booking,
                actor="customer",
                user_id=seeded.customer_id,
                reason="changed_mind",
            )
        return "cancelled"

    async def do_accept() -> str | int:
        await cancel_locked.wait()
        accept_started.set()
        return await _attempt_accept(
            factory, seeded.offer_ids["a"], seeded.owner_ids["a"]
        )

    cancel_outcome, accept_outcome = await asyncio.gather(do_cancel(), do_accept())

    assert cancel_outcome == "cancelled"
    assert accept_outcome == 409, accept_outcome

    booking = await _booking(factory, seeded.booking_id)
    # The cancellation is final: no provider, no assignment event, and the
    # offer was closed by the cancellation transaction.
    assert booking.status == "cancelled"
    assert booking.provider_id is None
    assert (
        await _count(factory, BookingEvent, booking_id=seeded.booking_id, to_status="assigned")
        == 0
    )
    assert (
        await _count(factory, BookingOffer, booking_id=seeded.booking_id, status="accepted")
        == 0
    )
    assert (await _read_offer(factory, seeded.offer_ids["a"])).status == "declined"


async def test_accept_that_wins_the_lock_is_cancellable_afterwards(factory) -> None:
    seeded = await _seed_two_offers(factory)

    accept_locked = asyncio.Event()
    cancel_started = asyncio.Event()

    async def do_accept() -> str:
        async with factory() as session, session.begin():
            await session.execute(
                select(Booking)
                .where(Booking.id == seeded.booking_id)
                .with_for_update()
            )
            accept_locked.set()
            await cancel_started.wait()
            await accept_offer(
                session,
                seeded.offer_ids["a"],
                types.SimpleNamespace(id=seeded.owner_ids["a"]),
            )
        return "accepted"

    async def do_cancel() -> str:
        await accept_locked.wait()
        cancel_started.set()
        async with factory() as session, session.begin():
            booking = await session.get(Booking, seeded.booking_id)
            await cancel_booking(
                session,
                booking,
                actor="customer",
                user_id=seeded.customer_id,
                reason="changed_mind",
            )
        return "cancelled"

    accept_outcome, cancel_outcome = await asyncio.gather(do_accept(), do_cancel())

    assert accept_outcome == "accepted"
    assert cancel_outcome == "cancelled"

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "cancelled"
    # The provider assignment from the winning accept is preserved on the
    # cancelled record; it is not erased or re-opened.
    assert booking.provider_id == seeded.provider_ids["a"]
    assert (
        await _count(factory, BookingEvent, booking_id=seeded.booking_id, to_status="assigned")
        == 1
    )
    assert (
        await _count(factory, BookingEvent, booking_id=seeded.booking_id, to_status="cancelled")
        == 1
    )


async def test_accepting_an_already_cancelled_booking_never_assigns(factory) -> None:
    seeded = await _seed_two_offers(factory)

    async with factory() as session, session.begin():
        booking = await session.get(Booking, seeded.booking_id)
        await cancel_booking(
            session,
            booking,
            actor="customer",
            user_id=seeded.customer_id,
            reason="changed_mind",
        )

    outcome = await _attempt_accept(
        factory, seeded.offer_ids["a"], seeded.owner_ids["a"]
    )
    assert outcome == 409, outcome

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "cancelled"
    assert booking.provider_id is None
    assert (
        await _count(factory, BookingEvent, booking_id=seeded.booking_id, to_status="assigned")
        == 0
    )


# ── accept versus the expiry sweep ────────────────────────────────────────


async def test_accept_and_expiry_sweep_do_not_deadlock(factory) -> None:
    """The sweep and an accept must acquire rows in the same order.

    The sweep used to expire offers with one global ``UPDATE`` before it
    touched any booking row. That is the reverse of accept (booking, then
    offer), so a sweep holding an offer could wait on a booking an accept held
    while the accept waited on that same offer. Here one offer is lapsed and the
    other is live, so the sweep has real work on the booking while an accept for
    the live offer runs. A deadlock would surface as a PostgreSQL error (or a
    hang caught by the timeout) instead of a clean outcome.
    """
    seeded = await _seed_two_offers(factory)

    async with factory() as session, session.begin():
        await session.execute(
            update(BookingOffer)
            .where(BookingOffer.id == seeded.offer_ids["a"])
            .values(expires_at=utcnow() - timedelta(minutes=1))
        )

    async def do_accept() -> str | int:
        # Let the sweep enter its candidate loop first.
        await asyncio.sleep(0)
        return await _attempt_accept(
            factory, seeded.offer_ids["b"], seeded.owner_ids["b"]
        )

    async def do_sweep() -> str:
        async with factory() as session, session.begin():
            await expire_stale_offers(session)
        return "swept"

    accept_outcome, sweep_outcome = await asyncio.wait_for(
        asyncio.gather(do_accept(), do_sweep()), timeout=15
    )

    assert sweep_outcome == "swept"
    # Offer B never lapses, so the accept must still succeed whichever
    # transaction reaches the booking row first. The sweep only expires offer A
    # and correctly sees B as live.
    assert accept_outcome == "accepted", accept_outcome

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "assigned"
    assert booking.provider_id == seeded.provider_ids["b"]
    assert (await _read_offer(factory, seeded.offer_ids["b"])).status == "accepted"

    # Either "expired" (sweep first) or "declined" (accept first), never
    # "pending": no offer may be left actionable.
    assert (await _read_offer(factory, seeded.offer_ids["a"])).status in {
        "expired",
        "declined",
    }
    assert (
        await _count(
            factory, BookingOffer, booking_id=seeded.booking_id, status="pending"
        )
        == 0
    )


# ── scheduled instant survives a timestamptz round-trip ───────────────────


async def test_scheduled_instant_survives_a_postgres_timestamptz_round_trip(
    factory,
) -> None:
    """SQLite drops the offset; PostgreSQL must keep the exact instant.

    The policy derives an offer cutoff from ``scheduled_at``. If a non-UTC
    offset were stored as a wall clock, a booking made at 09:00 IST would expire
    at the wrong instant. This test writes through one session and reads through
    another so the value genuinely round-trips through ``timestamptz``.
    """
    ist = timezone(timedelta(hours=5, minutes=30))
    scheduled_ist = datetime(2026, 12, 8, 9, 0, tzinfo=ist)

    async with factory() as session:
        customer = User(
            email=f"tz-customer-{uuid.uuid4().hex[:10]}@example.com",
            full_name="Timezone Customer",
            password_hash="x",
        )
        session.add(customer)
        await session.flush()
        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Honda",
            model="City",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()
        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="flat_tire",
            description="Front left tyre is flat",
            address="RS Puram, Coimbatore",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
            scheduled_at=scheduled_ist,
        )
        session.add(booking)
        await session.flush()
        booking_id = booking.id
        await session.commit()

    async with factory() as session:
        stored = await session.get(Booking, booking_id)
        assert stored is not None
        assert stored.scheduled_at.tzinfo is not None
        assert as_utc(stored.scheduled_at) == scheduled_ist.astimezone(UTC)

        expires = scheduling.offer_expires_at(
            created_at=utcnow(),
            scheduled_at=as_utc(stored.scheduled_at),
            offer_ttl_minutes=15,
        )
        assert expires == scheduled_ist.astimezone(UTC) - timedelta(minutes=15)



# ── redispatch versus accept / cancel / sweep ─────────────────────────────


async def test_redispatch_and_accept_cannot_assign_two_providers(factory) -> None:
    """Redispatch locks the booking before dispatching, like accept does.

    Whichever transaction wins the lock decides the outcome: an accept makes
    the booking non-searching so redispatch is rejected, while a redispatch
    that wins first still leaves exactly one provider able to accept.
    """
    seeded = await _seed_two_offers(factory)
    barrier = asyncio.Barrier(2)

    async def do_accept() -> str | int:
        async with factory() as session, session.begin():
            await barrier.wait()
            try:
                await accept_offer(
                    session,
                    seeded.offer_ids["a"],
                    types.SimpleNamespace(id=seeded.owner_ids["a"]),
                )
                return "accepted"
            except ApiError as exc:
                return exc.status_code

    async def do_redispatch() -> str | int:
        async with factory() as session, session.begin():
            await barrier.wait()
            try:
                await redispatch_offers(
                    session,
                    seeded.booking_id,
                    user_id=seeded.customer_id,
                    is_admin=False,
                )
                return "redispatched"
            except ApiError as exc:
                return exc.status_code

    outcomes = await asyncio.wait_for(
        asyncio.gather(do_accept(), do_redispatch()), timeout=15
    )

    accepted_outcome, redispatch_outcome = outcomes
    # Redispatch never assigns a provider, so the accept always succeeds. If
    # redispatch won the lock first the booking is still `searching` when the
    # accept runs; if accept won, redispatch re-reads `assigned` and gets 409.
    # Both orderings are safe and must end with exactly one accepted offer.
    assert accepted_outcome == "accepted", outcomes
    assert redispatch_outcome in {"redispatched", 409}, outcomes

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "assigned"
    assert (
        await _count(
            factory, BookingOffer, booking_id=seeded.booking_id, status="accepted"
        )
        == 1
    )
    assert (
        await _count(
            factory, BookingOffer, booking_id=seeded.booking_id, status="pending"
        )
        == 0
    )


async def test_redispatch_and_cancel_are_mutually_safe(factory) -> None:
    seeded = await _seed_two_offers(factory)
    barrier = asyncio.Barrier(2)

    async def do_cancel() -> str:
        async with factory() as session, session.begin():
            booking = await session.get(Booking, seeded.booking_id)
            await barrier.wait()
            await cancel_booking(
                session,
                booking,
                actor="customer",
                user_id=seeded.customer_id,
                reason="changed_mind",
            )
        return "cancelled"

    async def do_redispatch() -> str | int:
        async with factory() as session, session.begin():
            await barrier.wait()
            try:
                await redispatch_offers(
                    session,
                    seeded.booking_id,
                    user_id=seeded.customer_id,
                    is_admin=False,
                )
                return "redispatched"
            except ApiError as exc:
                return exc.status_code

    cancel_outcome, redispatch_outcome = await asyncio.wait_for(
        asyncio.gather(do_cancel(), do_redispatch()), timeout=15
    )

    assert cancel_outcome == "cancelled"
    assert redispatch_outcome in {"redispatched", 409}, redispatch_outcome

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "cancelled"
    # Cancellation closes any offers that redispatch may have inserted first.
    assert (
        await _count(
            factory, BookingOffer, booking_id=seeded.booking_id, status="pending"
        )
        == 0
    )


async def test_redispatch_and_sweep_do_not_deadlock(factory) -> None:
    """Redispatch takes the booking row first, matching the sweep's lock order."""
    seeded = await _seed_two_offers(factory)

    async with factory() as session, session.begin():
        await session.execute(
            update(BookingOffer)
            .where(BookingOffer.id == seeded.offer_ids["a"])
            .values(expires_at=utcnow() - timedelta(minutes=1))
        )

    async def do_redispatch() -> str | int:
        await asyncio.sleep(0)
        async with factory() as session, session.begin():
            try:
                await redispatch_offers(
                    session,
                    seeded.booking_id,
                    user_id=seeded.customer_id,
                    is_admin=False,
                )
                return "redispatched"
            except ApiError as exc:
                return exc.status_code

    async def do_sweep() -> str:
        async with factory() as session, session.begin():
            await expire_stale_offers(session)
        return "swept"

    redispatch_outcome, sweep_outcome = await asyncio.wait_for(
        asyncio.gather(do_redispatch(), do_sweep()), timeout=15
    )

    assert sweep_outcome == "swept"
    assert redispatch_outcome in {"redispatched", 409}, redispatch_outcome

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "searching"
    # Offer B was live throughout, so it stays actionable; offer A is expired.
    assert (await _read_offer(factory, seeded.offer_ids["b"])).status == "pending"
    assert (await _read_offer(factory, seeded.offer_ids["a"])).status == "expired"


# ── scheduled sweep exclusion and idempotency ─────────────────────────────


async def _seed_scheduled_booking(
    factory,
    *,
    scheduled_at: datetime,
    with_lapsed_offer: bool,
) -> uuid.UUID:
    async with factory() as session:
        customer = User(
            email=f"scheduled-{uuid.uuid4().hex[:10]}@example.com",
            full_name="Scheduled Sweep Customer",
            password_hash="x",
        )
        session.add(customer)
        await session.flush()
        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Honda",
            model="City",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()
        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="flat_tire",
            description="Front left tyre is flat",
            address="RS Puram, Coimbatore",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
            scheduled_at=scheduled_at,
        )
        session.add(booking)
        await session.flush()
        if with_lapsed_offer:
            owner = User(
                email=f"scheduled-provider-{uuid.uuid4().hex[:10]}@example.com",
                full_name="Scheduled Provider",
                password_hash="x",
            )
            session.add(owner)
            await session.flush()
            provider = Provider(
                owner_user_id=owner.id,
                kind="mechanic",
                display_name="Scheduled Provider",
                status="verified",
                verified=True,
                available=True,
                base_lat=11.02,
                base_lon=76.96,
            )
            session.add(provider)
            await session.flush()
            session.add(
                BookingOffer(
                    booking_id=booking.id,
                    provider_id=provider.id,
                    status="pending",
                    expires_at=utcnow() - timedelta(minutes=1),
                )
            )
        await session.commit()
        return booking.id


async def test_repeated_scheduled_sweeps_exclude_future_and_are_idempotent(
    factory,
) -> None:
    now = utcnow()
    future_id = await _seed_scheduled_booking(
        factory, scheduled_at=now + timedelta(days=2), with_lapsed_offer=False
    )
    # Its cutoff (scheduled_at - 15 min) is already in the past, so it is due.
    due_id = await _seed_scheduled_booking(
        factory, scheduled_at=now + timedelta(minutes=5), with_lapsed_offer=True
    )

    async with factory() as session, session.begin():
        first = await expire_stale_offers(session)
    assert first.expired_offers == 1
    assert first.expired_bookings == 1

    async with factory() as session, session.begin():
        second = await expire_stale_offers(session)
    assert second.expired_offers == 0
    assert second.expired_bookings == 0

    assert (await _booking(factory, future_id)).status == "searching"
    assert (await _booking(factory, due_id)).status == "expired"


# ── a live offer cannot bypass the scheduled booking cutoff ───────────────


async def _seed_scheduled_live_offers(
    factory, *, scheduled_at: datetime, offer_expires_at: datetime
) -> Seeded:
    """A scheduled booking with two pending offers that outlive its cutoff."""
    async with factory() as session:
        customer = User(
            email=f"cutoff-customer-{uuid.uuid4().hex[:10]}@example.com",
            full_name="Cutoff Customer",
            password_hash="x",
        )
        session.add(customer)
        await session.flush()
        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Honda",
            model="City",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()
        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            status="searching",
            issue_tag="flat_tire",
            description="Front left tyre is flat",
            address="RS Puram, Coimbatore",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
            scheduled_at=scheduled_at,
        )
        session.add(booking)
        await session.flush()

        offers: dict[str, uuid.UUID] = {}
        providers: dict[str, uuid.UUID] = {}
        owners: dict[str, uuid.UUID] = {}
        for label in ("a", "b"):
            owner = User(
                email=f"cutoff-provider-{label}-{uuid.uuid4().hex[:10]}@example.com",
                full_name=f"Cutoff Provider {label.upper()}",
                password_hash="x",
            )
            session.add(owner)
            await session.flush()
            provider = Provider(
                owner_user_id=owner.id,
                kind="mechanic",
                display_name=f"Cutoff Provider {label.upper()}",
                status="verified",
                verified=True,
                available=True,
                base_lat=11.02,
                base_lon=76.96,
            )
            session.add(provider)
            await session.flush()
            offer = BookingOffer(
                booking_id=booking.id,
                provider_id=provider.id,
                status="pending",
                expires_at=offer_expires_at,
            )
            session.add(offer)
            await session.flush()
            offers[label] = offer.id
            providers[label] = provider.id
            owners[label] = owner.id

        await session.commit()
        return Seeded(
            customer_id=customer.id,
            booking_id=booking.id,
            offer_ids=offers,
            provider_ids=providers,
            owner_ids=owners,
        )


async def test_live_offers_past_the_scheduled_cutoff_are_rejected(factory) -> None:
    """The booking-level cutoff wins even when the offer row is still live.

    ``scheduled_at`` is written with a non-UTC offset so PostgreSQL stores and
    returns the exact instant, and the offers expire a day later. Two providers
    race to accept under ``FOR UPDATE``; both must be refused by the cutoff,
    never by the offer expiry, and neither may assign the booking.
    """
    ist = timezone(timedelta(hours=5, minutes=30))
    scheduled_at = (utcnow() - timedelta(minutes=5)).astimezone(ist)
    offer_expires_at = utcnow() + timedelta(days=1)
    seeded = await _seed_scheduled_live_offers(
        factory,
        scheduled_at=scheduled_at,
        offer_expires_at=offer_expires_at,
    )

    stored = await _booking(factory, seeded.booking_id)
    assert stored is not None
    assert stored.scheduled_at.tzinfo is not None
    assert as_utc(stored.scheduled_at) == scheduled_at.astimezone(UTC)
    # The offer is live while the booking's acceptance window is already shut.
    assert offer_expires_at > utcnow()
    assert scheduling.acceptance_window_closed(
        as_utc(stored.scheduled_at),
        now=utcnow(),
        offer_ttl_minutes=get_settings().offer_ttl_minutes,
    )

    barrier = asyncio.Barrier(2)

    async def attempt(label: str) -> str:
        async with factory() as session, session.begin():
            await barrier.wait()
            try:
                await accept_offer(
                    session,
                    seeded.offer_ids[label],
                    types.SimpleNamespace(id=seeded.owner_ids[label]),
                )
                return "accepted"
            except ApiError as exc:
                return exc.code

    outcomes = await asyncio.wait_for(
        asyncio.gather(attempt("a"), attempt("b")), timeout=15
    )

    assert outcomes == ["booking_window_closed", "booking_window_closed"], outcomes

    booking = await _booking(factory, seeded.booking_id)
    assert booking.status == "searching"
    assert booking.provider_id is None
    assert (
        await _count(
            factory, BookingOffer, booking_id=seeded.booking_id, status="pending"
        )
        == 2
    )
