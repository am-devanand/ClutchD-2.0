"""Real concurrency regression test for invoice finalization on PostgreSQL.

``finalize_quote`` used to check the booking status and write the invoice
columns without a row lock, so two simultaneous taps could both read
``in_progress``, compute different totals and overwrite each other. SQLite
serialises writers and treats ``SELECT ... FOR UPDATE`` as a no-op, so a
sequential test cannot prove the fix. These tests build a disposable PostgreSQL
database through the real Alembic migrations and drive two independent
``AsyncSession`` objects into ``finalize_quote`` at the same instant.

They are skipped unless ``TEST_POSTGRES_URL`` is set, exactly like the offer and
payment concurrency tests. ``REQUIRE_POSTGRES=1`` turns a missing URL into a
failure so CI cannot silently skip them.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import types
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.errors import ApiError
from app.models import (  # noqa: F401 - importing registers every table
    Booking,
    BookingEvent,
    Payment,
    Provider,
    User,
    Vehicle,
)
from app.services.bookings import finalize_quote, has_payable_invoice
from app.services.payments import create_intent

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"

# Two distinct work amounts. The derived totals differ, so an overwrite by the
# losing request would be visible in the persisted money columns.
SERVICE_A = 100_000
SERVICE_B = 250_000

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
    """Apply the real migrations so tests exercise the deployed constraints."""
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
    name = f"clutchd_finalize_conc_{uuid.uuid4().hex[:8]}"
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


async def _seed_in_progress_booking(factory) -> types.SimpleNamespace:
    """One customer, one assigned provider, one ``in_progress`` booking."""
    async with factory() as session:
        customer = User(
            email=f"customer-{uuid.uuid4().hex[:12]}@example.com",
            full_name="Concurrency Customer",
            password_hash="x",
        )
        owner = User(
            email=f"provider-{uuid.uuid4().hex[:12]}@example.com",
            full_name="Concurrency Provider",
            password_hash="x",
        )
        session.add_all([customer, owner])
        await session.flush()

        vehicle = Vehicle(
            owner_user_id=customer.id,
            make="Honda",
            model="Activa",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()

        provider = Provider(
            owner_user_id=owner.id,
            kind="mechanic",
            display_name="Concurrency Mechanic",
            status="verified",
            verified=True,
            available=True,
            base_lat=11.0168,
            base_lon=76.9558,
        )
        session.add(provider)
        await session.flush()

        booking = Booking(
            customer_id=customer.id,
            vehicle_id=vehicle.id,
            provider_id=provider.id,
            status="in_progress",
            issue_tag="flat_tire",
            address="RS Puram, Coimbatore",
            location_lat=11.0168,
            location_lon=76.9558,
            currency="INR",
        )
        session.add(booking)
        await session.commit()
        return types.SimpleNamespace(
            booking_id=booking.id,
            provider_id=provider.id,
            customer_id=customer.id,
            owner_id=owner.id,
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


async def test_simultaneous_finalize_writes_exactly_one_invoice(factory) -> None:
    seeded = await _seed_in_progress_booking(factory)
    amounts = {"a": SERVICE_A, "b": SERVICE_B}
    barrier = asyncio.Barrier(2)

    async def attempt(label: str) -> tuple:
        async with factory() as session, session.begin():
            # Both requests read the booking before racing, exactly like the
            # route's unlocked ``_load_booking``. The service must re-read under
            # the lock instead of trusting this stale ``in_progress`` instance.
            booking = await session.get(Booking, seeded.booking_id)
            provider = await session.get(Provider, seeded.provider_id)
            await barrier.wait()
            try:
                finalized = await finalize_quote(
                    session,
                    booking,
                    provider,
                    amounts[label],
                    actor_user_id=seeded.owner_id,
                )
                return ("ok", label, finalized.total_paise)
            except ApiError as exc:
                return ("error", label, exc.status_code, exc.code)

    results = await asyncio.gather(
        attempt("a"),
        attempt("b"),
        return_exceptions=True,
    )

    assert not [r for r in results if isinstance(r, Exception)], results

    successes = [r for r in results if r[0] == "ok"]
    failures = [r for r in results if r[0] == "error"]

    # 1 + 2: exactly one winner and one structured 409 invalid_status loser.
    assert len(successes) == 1, results
    assert len(failures) == 1, results
    assert failures[0][2] == 409
    assert failures[0][3] == "invalid_status"

    winner_label, winner_total = successes[0][1], successes[0][2]
    loser_label = failures[0][1]

    # 3: exactly one invoice-finalized transition event.
    events = await _count(
        factory,
        BookingEvent,
        booking_id=seeded.booking_id,
        event_type="status_change",
        to_status="payment_pending",
        note="invoice finalized",
    )
    assert events == 1

    # 4 + 6: the persisted invoice belongs to the winner and stays payable.
    booking = await _booking(factory, seeded.booking_id)
    assert booking is not None
    assert booking.status == "payment_pending"
    assert has_payable_invoice(booking)
    assert booking.service_paise == amounts[winner_label]
    assert booking.service_paise != amounts[loser_label]
    assert booking.total_paise == winner_total
    assert booking.subtotal_paise == (
        booking.service_paise
        + booking.distance_fee_paise
        + booking.convenience_fee_paise
        + booking.cancellation_fee_paise
    )
    assert booking.total_paise == booking.subtotal_paise + booking.gst_paise

    # 5: a payment intent is minted from the persisted total, not a losing write.
    async with factory() as session, session.begin():
        locked = await session.get(Booking, seeded.booking_id)
        payment, _client = await create_intent(
            session,
            booking=locked,
            user=types.SimpleNamespace(id=seeded.customer_id),
            method="cash",
            idempotency_key=None,
        )
        payment_id = payment.id

    async with factory() as session:
        payment = await session.get(Payment, payment_id)
        assert payment is not None
        assert payment.amount_paise == booking.total_paise
        assert payment.amount_paise == winner_total
