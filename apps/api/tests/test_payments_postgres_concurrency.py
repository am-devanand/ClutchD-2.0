"""Real concurrency tests for payment integrity on PostgreSQL.

SQLite serialises writers, so the locking and unique-constraint guarantees can
only be proven with independent PostgreSQL sessions. These tests create their
own disposable database, build the schema from the models, and never touch the
application's SQLite test database or any external payment gateway.

They are skipped unless ``TEST_POSTGRES_URL`` is set, exactly like the migration
tests. ``REQUIRE_POSTGRES=1`` turns a missing URL into a failure.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import types
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import utcnow
from app.models import (  # noqa: F401 - importing registers every table
    AuditLog,
    Booking,
    OutboxEvent,
    Payment,
    PaymentCheckoutSession,
    PaymentWebhookEvent,
    User,
    Vehicle,
)
from app.services import payments as payment_service
from app.services.bookings import cancel_booking
from app.services.payments import (
    CaptureConflict,
    _add_outbox_once,
    cancel_intent,
    capture,
    confirm_qr_admin,
    create_checkout_session,
    create_intent,
    exchange_checkout_session,
    handle_razorpay_webhook,
)

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.asyncio,
]

TOTAL = 118_000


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
    name = f"clutchd_conc_{uuid.uuid4().hex[:10]}"
    asyncio.run(_admin_execute(f'CREATE DATABASE "{name}"'))
    try:
        yield name
    finally:
        asyncio.run(_admin_execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest_asyncio.fixture
async def engine(concurrency_database):
    # Build the schema through the real Alembic migrations, not
    # Base.metadata.create_all, so the constraints under test are exactly the
    # ones deployed by ``alembic upgrade head``.
    _alembic(concurrency_database, "upgrade", "head")
    engine = create_async_engine(_async_dsn(concurrency_database))
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def factory(engine):
    return async_sessionmaker(engine, expire_on_commit=False)


async def _seed_booking(factory, *, total: int = TOTAL):
    async with factory() as session:
        user = User(
            email=f"{uuid.uuid4().hex[:12]}@example.com",
            full_name="Concurrency",
            password_hash="x",
        )
        session.add(user)
        await session.flush()
        vehicle = Vehicle(
            owner_user_id=user.id,
            make="Honda",
            model="City",
            plate_normalized=uuid.uuid4().hex[:10],
        )
        session.add(vehicle)
        await session.flush()
        booking = Booking(
            customer_id=user.id,
            vehicle_id=vehicle.id,
            status="payment_pending",
            location_lat=11.0,
            location_lon=76.9,
            currency="INR",
            service_paise=total,
            subtotal_paise=total,
            gst_rate_bp=0,
            gst_paise=0,
            total_paise=total,
        )
        session.add(booking)
        await session.commit()
        return user.id, booking.id


async def _seed_payment(
    factory,
    booking_id,
    *,
    status: str,
    method: str = "cash",
    gateway_order_id: str | None = None,
):
    async with factory() as session:
        payment = Payment(
            booking_id=booking_id,
            method=method,
            status=status,
            amount_paise=TOTAL,
            currency="INR",
            gateway_order_id=gateway_order_id,
            idempotency_key=uuid.uuid4().hex,
        )
        session.add(payment)
        await session.commit()
        return payment.id


async def _count(factory, model, **filters) -> int:
    async with factory() as session:
        statement = select(func.count()).select_from(model)
        for column, value in filters.items():
            statement = statement.where(getattr(model, column) == value)
        return (await session.scalar(statement)) or 0


async def _booking_status(factory, booking_id) -> str:
    async with factory() as session:
        booking = await session.get(Booking, booking_id)
        return booking.status


async def _payment_status(factory, payment_id) -> str:
    async with factory() as session:
        payment = await session.get(Payment, payment_id)
        return payment.status


async def _payment(factory, payment_id) -> Payment:
    async with factory() as session:
        return await session.get(Payment, payment_id)


async def _outbox_payloads(factory, topic: str) -> list[dict]:
    async with factory() as session:
        rows = (
            await session.execute(
                select(OutboxEvent)
                .where(OutboxEvent.topic == topic)
                .order_by(OutboxEvent.created_at)
            )
        ).scalars()
        return [row.payload for row in rows]


# ── intent concurrency ─────────────────────────────────────────────────────


async def test_concurrent_intents_without_a_key_create_one_payment(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    user = types.SimpleNamespace(id=user_id)
    booking = types.SimpleNamespace(id=booking_id, customer_id=user_id)

    async def attempt():
        async with factory() as session, session.begin():
            payment, _client = await create_intent(
                session,
                booking=booking,
                user=user,
                method="cash",
                idempotency_key=None,
            )
            return payment.id

    results = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    failures = [r for r in results if isinstance(r, Exception)]
    assert not failures, failures
    assert len(set(results)) == 1, results

    active = await _count(factory, Payment, booking_id=booking_id, status="created")
    assert active == 1


async def test_concurrent_same_idempotency_key_creates_one_payment(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    user = types.SimpleNamespace(id=user_id)
    booking = types.SimpleNamespace(id=booking_id, customer_id=user_id)

    async def attempt():
        async with factory() as session, session.begin():
            payment, _client = await create_intent(
                session,
                booking=booking,
                user=user,
                method="cash",
                idempotency_key="race-key",
            )
            return payment.id

    results = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    failures = [r for r in results if isinstance(r, Exception)]
    assert not failures, failures
    assert len(set(results)) == 1, results

    async with factory() as session:
        count = await session.scalar(
            select(func.count())
            .select_from(Payment)
            .where(Payment.idempotency_key == "race-key")
        )
    assert count == 1


async def test_oversized_idempotency_key_is_rejected(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    user = types.SimpleNamespace(id=user_id)
    booking = types.SimpleNamespace(id=booking_id, customer_id=user_id)

    async with factory() as session, session.begin():
        with pytest.raises(ApiError) as raised:
            await create_intent(
                session,
                booking=booking,
                user=user,
                method="cash",
                idempotency_key="x" * 81,
            )
    assert raised.value.status_code == 422
    assert raised.value.code == "invalid_idempotency_key"
    assert await _count(factory, Payment, booking_id=booking_id) == 0


async def test_concurrent_incompatible_methods_cannot_coexist(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    user = types.SimpleNamespace(id=user_id)
    booking = types.SimpleNamespace(id=booking_id, customer_id=user_id)

    async def attempt(method: str):
        async with factory() as session, session.begin():
            payment, _client = await create_intent(
                session,
                booking=booking,
                user=user,
                method=method,
                idempotency_key=None,
            )
            return payment.id

    results = await asyncio.gather(
        attempt("cash"), attempt("razorpay"), return_exceptions=True
    )
    successes = [r for r in results if not isinstance(r, Exception)]
    failures = [r for r in results if isinstance(r, Exception)]
    assert len(successes) == 1, results
    assert len(failures) == 1, results
    error = failures[0]
    assert isinstance(error, ApiError)
    assert error.code in {"payment_method_conflict", "payment_conflict"}

    active = await _count(factory, Payment, booking_id=booking_id, status="created")
    assert active == 1


# ── capture concurrency ────────────────────────────────────────────────────


async def test_concurrent_captures_settle_once(factory) -> None:
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(factory, booking_id, status="created")

    async def attempt():
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            result = await capture(
                session,
                payment,
                gateway_payment_id="pay_same",
                confirmed_by="concurrency",
                amount_paise=TOTAL,
                currency="INR",
                gateway_confirmed=True,
            )
            return result.id

    results = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    failures = [r for r in results if isinstance(r, Exception)]
    assert not failures, failures
    assert set(results) == {payment_id}

    assert await _payment_status(factory, payment_id) == "captured"
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1


async def test_a_second_payment_cannot_settle_the_same_booking(factory) -> None:
    _user_id, booking_id = await _seed_booking(factory)
    first_id = await _seed_payment(factory, booking_id, status="created")
    second_id = await _seed_payment(factory, booking_id, status="failed")

    async def attempt(payment_id, gateway_payment_id):
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                result = await capture(
                    session,
                    payment,
                    gateway_payment_id=gateway_payment_id,
                    confirmed_by="concurrency",
                    amount_paise=TOTAL,
                    currency="INR",
                    gateway_confirmed=True,
                )
                return result.id
            except CaptureConflict as exc:
                # The service already wrote the reconciliation state; let the
                # outer transaction commit it instead of rolling it back.
                if not exc.recorded:
                    raise
                return exc.outcome

    results = await asyncio.gather(
        attempt(first_id, "pay_first"),
        attempt(second_id, "pay_second"),
        return_exceptions=True,
    )
    failures = [r for r in results if isinstance(r, Exception)]
    assert not failures, failures

    assert await _payment_status(factory, first_id) == "captured"
    # Money the gateway confirmed for the losing attempt is queued, not settled.
    assert await _payment_status(factory, second_id) == "refund_pending"
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, Payment, booking_id=booking_id, status="captured") == 1
    assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 1


async def _lock_booking_row(session, booking_id) -> None:
    """Take the same row lock the payment and cancellation services take."""
    await session.execute(
        select(Booking).where(Booking.id == booking_id).with_for_update()
    )


async def _capture_with_gateway(session, payment_id, gateway_payment_id: str):
    payment = await session.get(Payment, payment_id)
    try:
        await capture(
            session,
            payment,
            gateway_payment_id=gateway_payment_id,
            confirmed_by="concurrency",
            amount_paise=TOTAL,
            currency="INR",
            gateway_confirmed=True,
        )
        return "captured"
    except CaptureConflict as exc:
        # A recorded conflict (refund/reconciliation state) is committed by
        # swallowing it inside the transaction; an unrecorded one is a failure.
        if not exc.recorded:
            raise
        return exc.outcome


# Two barriers force the exact interleavings instead of relying on timing:
# 1. capture holds the booking row, cancellation blocks, then capture commits;
# 2. cancellation holds the booking row, capture blocks, then cancellation
#    commits. The second case is the dangerous one: the gateway may already
#    have charged, so the charge must be preserved for refund/reconciliation.


async def test_cancellation_that_loses_to_capture_sees_completed(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory, booking_id, status="created", gateway_order_id="order_cap_first"
    )

    capture_locked = asyncio.Event()
    cancel_started = asyncio.Event()

    async def do_capture():
        async with factory() as session, session.begin():
            await _lock_booking_row(session, booking_id)
            capture_locked.set()
            await cancel_started.wait()
            return await _capture_with_gateway(session, payment_id, "pay_cap_first")

    async def do_cancel():
        await capture_locked.wait()
        cancel_started.set()
        try:
            async with factory() as session, session.begin():
                booking = await session.get(Booking, booking_id)
                await cancel_booking(
                    session,
                    booking,
                    actor="admin",
                    user_id=user_id,
                    reason="other",
                )
            return "cancelled"
        except Exception as exc:  # noqa: BLE001 - the outcome is the assertion
            return type(exc).__name__

    capture_outcome, cancel_outcome = await asyncio.gather(
        do_capture(), do_cancel()
    )
    assert capture_outcome == "captured", capture_outcome
    assert cancel_outcome == "InvalidTransitionError", cancel_outcome

    assert await _booking_status(factory, booking_id) == "completed"
    assert await _payment_status(factory, payment_id) == "captured"
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1
    assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 0


async def test_capture_that_loses_to_cancellation_is_queued_for_refund(
    factory,
) -> None:
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory, booking_id, status="created", gateway_order_id="order_can_first"
    )

    cancel_locked = asyncio.Event()
    capture_started = asyncio.Event()

    async def do_cancel():
        async with factory() as session, session.begin():
            await _lock_booking_row(session, booking_id)
            cancel_locked.set()
            await capture_started.wait()
            booking = await session.get(Booking, booking_id)
            await cancel_booking(
                session,
                booking,
                actor="admin",
                user_id=user_id,
                reason="other",
            )
        return "cancelled"

    async def do_capture():
        await cancel_locked.wait()
        capture_started.set()
        async with factory() as session, session.begin():
            return await _capture_with_gateway(session, payment_id, "pay_can_first")

    cancel_outcome, capture_outcome = await asyncio.gather(
        do_cancel(), do_capture()
    )
    assert cancel_outcome == "cancelled"
    assert capture_outcome == "refund_required", capture_outcome

    assert await _booking_status(factory, booking_id) == "cancelled"
    assert await _payment_status(factory, payment_id) == "refund_pending"
    assert await _count(factory, Payment, booking_id=booking_id, status="captured") == 0
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 0
    assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 1

    payload = (await _outbox_payloads(factory, "payment.refund_required"))[0]
    assert payload["amount_paise"] == TOTAL
    assert payload["currency"] == "INR"
    assert payload["gateway_payment_id"] == "pay_can_first"
    # Cancellation invalidated the intent in the same transaction, so capture
    # can legitimately observe either the cancelled payment or the cancelled
    # booking first. Both must produce the same durable refund result.
    assert payload["reason"] in {"payment_not_active", "booking_not_payable"}
    assert payload["refund_executed"] is False


# ── webhook concurrency and evidence ───────────────────────────────────────


def _webhook_payload(
    order_id: str,
    payment_id: str,
    amount: int,
    currency: str = "INR",
    *,
    event: str = "payment.captured",
):
    return {
        "event": event,
        "payload": {
            "payment": {
                "entity": {
                    "order_id": order_id,
                    "id": payment_id,
                    "amount": amount,
                    "currency": currency,
                }
            }
        },
    }


async def test_duplicate_webhook_delivery_is_processed_once(factory) -> None:
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory, booking_id, status="created", gateway_order_id="order_webhook_dup"
    )
    payload = _webhook_payload("order_webhook_dup", "pay_webhook_dup", TOTAL)

    async def deliver():
        async with factory() as session, session.begin():
            result = await handle_razorpay_webhook(
                session, event_id="evt_concurrent_dup", payload=payload
            )
            return result.outcome

    outcomes = await asyncio.gather(deliver(), deliver(), return_exceptions=True)
    failures = [outcome for outcome in outcomes if isinstance(outcome, Exception)]
    assert not failures, failures
    assert sorted(outcomes) == ["duplicate", "processed"], outcomes

    assert await _payment_status(factory, payment_id) == "captured"
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, PaymentWebhookEvent, event_id="evt_concurrent_dup") == 1
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1


async def test_cash_confirmation_races_gateway_webhook(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="cash",
        gateway_order_id="order_cash_race",
    )
    payload = _webhook_payload("order_cash_race", "pay_cash_race", TOTAL)

    async def do_cash():
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                await capture(
                    session,
                    payment,
                    gateway_payment_id=None,
                    confirmed_by="provider_cash",
                    gateway_confirmed=False,
                    actor_user_id=user_id,
                    actor_role="provider",
                )
                return "captured"
            except CaptureConflict as exc:
                if not exc.recorded:
                    return exc.code
                return exc.outcome

    async def do_webhook():
        async with factory() as session, session.begin():
            result = await handle_razorpay_webhook(
                session, event_id="evt_cash_race", payload=payload
            )
            return result.outcome

    cash_outcome, webhook_outcome = await asyncio.gather(
        do_cash(), do_webhook(), return_exceptions=True
    )
    assert not isinstance(cash_outcome, Exception), cash_outcome
    assert not isinstance(webhook_outcome, Exception), webhook_outcome

    # Exactly one settlement of the booking, whichever path wins.
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _payment_status(factory, payment_id) == "captured"
    assert await _count(factory, Payment, booking_id=booking_id, status="captured") == 1
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1

    payment = await _payment(factory, payment_id)
    if payment.gateway_payment_id == "pay_cash_race":
        # The webhook won; a later cash confirmation must not look successful
        # and must leave a durable manual-conflict record.
        assert cash_outcome in {
            "already_paid",
            "manual_settlement_conflict",
        }, cash_outcome
        assert webhook_outcome == "processed"
        assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 0
        conflicts = await _outbox_payloads(
            factory, "payment.manual_settlement_conflict"
        )
        assert len(conflicts) == 1, conflicts
        assert conflicts[0]["reason"] == "already_settled_by_gateway"
    else:
        # Cash won first. The gateway charge is real money too, so it must be
        # queued for refund rather than silently ignored.
        assert cash_outcome == "captured", cash_outcome
        assert webhook_outcome == "processed", webhook_outcome
        refunds = await _outbox_payloads(factory, "payment.refund_required")
        assert len(refunds) == 1, refunds
        assert refunds[0]["gateway_payment_id"] == "pay_cash_race"
        assert refunds[0]["amount_paise"] == TOTAL


async def test_gateway_amount_mismatch_records_exact_outbox_values(factory) -> None:
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        gateway_order_id="order_pg_amount",
    )
    collected = 150_000
    payload = _webhook_payload("order_pg_amount", "pay_pg_amount", collected)

    async with factory() as session, session.begin():
        result = await handle_razorpay_webhook(
            session, event_id="evt_pg_amount", payload=payload
        )
    assert result.outcome == "refund_required"

    payment = await _payment(factory, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_amount_paise == collected
    assert payment.gateway_currency == "INR"

    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1
    assert refunds[0]["amount_paise"] == collected
    assert refunds[0]["expected_amount_paise"] == TOTAL
    assert refunds[0]["amount_source"] == "gateway"


async def test_duplicate_gateway_id_across_bookings_is_reconciled(factory) -> None:
    _first_user, first_booking = await _seed_booking(factory)
    _second_user, second_booking = await _seed_booking(factory)
    first_payment_id = await _seed_payment(
        factory,
        first_booking,
        status="created",
        method="razorpay",
        gateway_order_id="order_shared_first",
    )
    second_payment_id = await _seed_payment(
        factory,
        second_booking,
        status="created",
        method="razorpay",
        gateway_order_id="order_shared_second",
    )
    first_payload = _webhook_payload(
        "order_shared_first", "pay_shared_across_bookings", TOTAL
    )
    second_payload = _webhook_payload(
        "order_shared_second", "pay_shared_across_bookings", TOTAL
    )

    async with factory() as session, session.begin():
        first_result = await handle_razorpay_webhook(
            session, event_id="evt_shared_first", payload=first_payload
        )
    async with factory() as session, session.begin():
        second_result = await handle_razorpay_webhook(
            session, event_id="evt_shared_second", payload=second_payload
        )
    assert first_result.outcome == "processed"
    assert second_result.outcome == "reconciliation_required"

    first_payment = await _payment(factory, first_payment_id)
    second_payment = await _payment(factory, second_payment_id)
    assert first_payment.status == "captured"
    assert first_payment.gateway_payment_id == "pay_shared_across_bookings"
    assert second_payment.status == "refund_pending"
    assert second_payment.manual_reconciliation_required is True
    # The first row keeps the identifier; the second never erases it.
    assert second_payment.gateway_payment_id is None

    events = await _outbox_payloads(factory, "payment.reconciliation_required")
    assert len(events) == 1
    payload = events[0]
    assert payload["gateway_payment_id"] == "pay_shared_across_bookings"
    assert payload["conflicting_payment_id"] == str(first_payment_id)
    assert payload["conflicting_booking_id"] == str(first_booking)
    assert payload["refund_executed"] is False


async def test_gateway_currency_mismatch_records_exact_outbox_values(factory) -> None:
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        gateway_order_id="order_pg_currency",
    )
    payload = _webhook_payload(
        "order_pg_currency", "pay_pg_currency", TOTAL, currency="USD"
    )

    async with factory() as session, session.begin():
        result = await handle_razorpay_webhook(
            session, event_id="evt_pg_currency", payload=payload
        )
    assert result.outcome == "refund_required"

    payment = await _payment(factory, payment_id)
    assert payment.status == "refund_pending"
    assert payment.gateway_amount_paise == TOTAL
    assert payment.gateway_currency == "USD"

    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1
    assert refunds[0]["currency"] == "USD"
    assert refunds[0]["expected_currency"] == "INR"
    assert refunds[0]["reason"] == "currency_mismatch"


async def test_two_gateway_charges_on_refund_pending_are_both_preserved(factory) -> None:
    """A second real charge must be recorded without rewriting the first."""
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        gateway_order_id="order_two_charges",
    )
    first = _webhook_payload("order_two_charges", "pay_FIRST", 150_000)
    second = _webhook_payload("order_two_charges", "pay_SECOND", 160_000)

    async with factory() as session, session.begin():
        first_result = await handle_razorpay_webhook(
            session, event_id="evt_charge_first", payload=first
        )
    async with factory() as session, session.begin():
        second_result = await handle_razorpay_webhook(
            session, event_id="evt_charge_second", payload=second
        )

    assert first_result.outcome == "refund_required"
    assert second_result.outcome == "processed"

    payment = await _payment(factory, payment_id)
    assert payment.status == "refund_pending"
    # The original charge's evidence is immutable.
    assert payment.gateway_payment_id == "pay_FIRST"
    assert payment.gateway_amount_paise == 150_000
    assert payment.gateway_currency == "INR"

    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 2, refunds
    by_charge = {payload["gateway_payment_id"]: payload for payload in refunds}
    assert by_charge["pay_FIRST"]["amount_paise"] == 150_000
    assert by_charge["pay_SECOND"]["amount_paise"] == 160_000
    assert by_charge["pay_SECOND"]["previous_gateway_payment_id"] == "pay_FIRST"
    assert by_charge["pay_SECOND"]["expected_amount_paise"] == TOTAL
    assert by_charge["pay_SECOND"]["refund_executed"] is False


async def test_captured_and_order_paid_same_charge_queue_one_refund(factory) -> None:
    """Different webhook event types for one charge must not duplicate work."""
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="captured",
        method="cash",
        gateway_order_id="order_manual_settled",
    )
    captured = _webhook_payload(
        "order_manual_settled", "pay_manual_extra", TOTAL
    )
    order_paid = _webhook_payload(
        "order_manual_settled", "pay_manual_extra", TOTAL, event="order.paid"
    )

    async with factory() as session, session.begin():
        first = await handle_razorpay_webhook(
            session, event_id="evt_manual_captured", payload=captured
        )
    async with factory() as session, session.begin():
        second = await handle_razorpay_webhook(
            session, event_id="evt_manual_order_paid", payload=order_paid
        )
    assert first.outcome == "processed"
    assert second.outcome == "processed"

    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1, refunds
    assert refunds[0]["gateway_payment_id"] == "pay_manual_extra"
    assert refunds[0]["amount_paise"] == TOTAL
    # The settled row's own evidence is untouched.
    payment = await _payment(factory, payment_id)
    assert payment.status == "captured"
    assert payment.gateway_payment_id is None


async def test_concurrent_events_for_same_charge_queue_one_refund(factory) -> None:
    """Concurrent distinct event ids for one charge must create one instruction."""
    _user_id, booking_id = await _seed_booking(factory)
    await _seed_payment(
        factory,
        booking_id,
        status="captured",
        method="cash",
        gateway_order_id="order_concurrent_extra",
    )
    captured = _webhook_payload(
        "order_concurrent_extra", "pay_concurrent_extra", TOTAL
    )
    order_paid = _webhook_payload(
        "order_concurrent_extra",
        "pay_concurrent_extra",
        TOTAL,
        event="order.paid",
    )

    async def deliver(event_id: str, payload: dict) -> str:
        async with factory() as session, session.begin():
            result = await handle_razorpay_webhook(
                session, event_id=event_id, payload=payload
            )
            return result.outcome

    outcomes = await asyncio.gather(
        deliver("evt_concurrent_captured", captured),
        deliver("evt_concurrent_order_paid", order_paid),
        return_exceptions=True,
    )
    failures = [outcome for outcome in outcomes if isinstance(outcome, Exception)]
    assert not failures, failures
    assert sorted(outcomes) == ["processed", "processed"], outcomes

    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1, refunds
    assert refunds[0]["gateway_payment_id"] == "pay_concurrent_extra"
    assert await _count(factory, PaymentWebhookEvent) == 2


# ── manual settlement against refund statuses (F) ──────────────────────────


async def test_concurrent_manual_cash_against_refund_pending_records_once(
    factory,
) -> None:
    """F: concurrent manual attempts leave exactly one durable incident."""
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="refund_pending",
        method="cash",
        gateway_order_id="order_refund_race",
    )
    async with factory() as session, session.begin():
        payment = await session.get(Payment, payment_id)
        payment.gateway_payment_id = "pay_refund_race"
        payment.gateway_amount_paise = TOTAL
        payment.gateway_currency = "INR"

    async def attempt() -> str:
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                await capture(
                    session,
                    payment,
                    gateway_payment_id=None,
                    confirmed_by="provider_cash",
                    gateway_confirmed=False,
                    actor_user_id=user_id,
                    actor_role="provider",
                )
                return "captured"
            except CaptureConflict as exc:
                return exc.outcome if exc.recorded else exc.code

    outcomes = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    failures = [outcome for outcome in outcomes if isinstance(outcome, Exception)]
    assert not failures, failures
    assert outcomes == ["manual_settlement_conflict", "manual_settlement_conflict"]

    assert await _payment_status(factory, payment_id) == "refund_pending"
    conflicts = await _outbox_payloads(
        factory, "payment.manual_settlement_conflict"
    )
    assert len(conflicts) == 1, conflicts
    assert conflicts[0]["reason"] == "payment_awaiting_refund"
    assert conflicts[0]["gateway_payment_id"] == "pay_refund_race"
    assert await _count(factory, AuditLog, action="payment.manual_settlement_conflict") == 1


# ── outbox dedupe hardening (H) ────────────────────────────────────────────


async def test_concurrent_outbox_duplicates_create_one_row(factory) -> None:
    """H: concurrent duplicate instructions stay idempotent on real sessions."""
    payload = {"payment_id": str(uuid.uuid4()), "reason": "concurrent"}
    dedupe_key = "payment.refund_required:charge:pay_pg_duplicate"

    async def add() -> bool:
        async with factory() as session, session.begin():
            return await _add_outbox_once(
                session,
                topic="payment.refund_required",
                payload=payload,
                dedupe_key=dedupe_key,
            )

    results = await asyncio.gather(add(), add(), add(), return_exceptions=True)
    failures = [result for result in results if isinstance(result, Exception)]
    assert not failures, failures
    assert sorted(results) == [False, False, True], results
    assert await _count(factory, OutboxEvent, dedupe_key=dedupe_key) == 1


async def test_outbox_duplicate_leaves_session_usable(factory) -> None:
    """H: the expected duplicate path does not poison the transaction."""
    async with factory() as session, session.begin():
        first = await _add_outbox_once(
            session,
            topic="payment.refund_required",
            payload={"payment_id": str(uuid.uuid4())},
            dedupe_key="payment.refund_required:charge:pay_pg_usable",
        )
        duplicate = await _add_outbox_once(
            session,
            topic="payment.refund_required",
            payload={"payment_id": str(uuid.uuid4())},
            dedupe_key="payment.refund_required:charge:pay_pg_usable",
        )
        # A different instruction must still succeed in the same transaction.
        distinct = await _add_outbox_once(
            session,
            topic="payment.refund_required",
            payload={"payment_id": str(uuid.uuid4())},
            dedupe_key="payment.refund_required:charge:pay_pg_usable_2",
        )
    assert (first, duplicate, distinct) == (True, False, True)
    assert await _count(factory, OutboxEvent) == 2


async def test_outbox_unrelated_integrity_error_propagates(factory) -> None:
    """H: only the dedupe-index conflict is treated as already recorded."""
    async with factory() as session:
        with pytest.raises(IntegrityError):
            await _add_outbox_once(
                session,
                topic=None,  # NOT NULL violation, unrelated to dedupe
                payload={"payment_id": str(uuid.uuid4())},
                dedupe_key="payment.refund_required:charge:pay_pg_broken",
            )
        await session.rollback()
        # The session is still usable after the propagated failure.
        assert await session.scalar(select(func.count()).select_from(OutboxEvent)) == 0


# ── documented reconciliation queries (G) ──────────────────────────────────

DOC_PATH = Path(__file__).resolve().parents[3] / "docs" / "V2-DATABASE-PLAN.md"


def _documented_reconciliation_queries() -> tuple[str, str]:
    """Return the exact SQL blocks an operator would copy from the docs."""
    contents = DOC_PATH.read_text(encoding="utf-8")
    blocks = re.findall(r"```sql\n(.*?)```", contents, flags=re.S)
    outbox_first = next(block for block in blocks if "FROM outbox_events o" in block)
    legacy = next(block for block in blocks if "NOT EXISTS" in block)
    return outbox_first.strip(), legacy.strip()


def _payload(value) -> dict:
    return json.loads(value) if isinstance(value, str) else value


async def test_documented_reconciliation_queries_cover_all_instructions(
    factory,
) -> None:
    """G: the documented queries are outbox-first and keep a legacy fallback."""
    _user_id, booking_id = await _seed_booking(factory)
    captured_payment_id = await _seed_payment(
        factory, booking_id, status="captured", method="cash"
    )
    async with factory() as session, session.begin():
        session.add(
            OutboxEvent(
                topic="payment.refund_required",
                dedupe_key="payment.refund_required:charge:pay_doc_extra",
                payload={
                    "payment_id": str(captured_payment_id),
                    "booking_id": str(booking_id),
                    "gateway_payment_id": "pay_doc_extra",
                    "amount_paise": TOTAL,
                    "currency": "INR",
                    "refund_executed": False,
                },
            )
        )

    _other_user, other_booking_id = await _seed_booking(factory)
    other_payment_id = await _seed_payment(
        factory, other_booking_id, status="refund_pending"
    )
    async with factory() as session, session.begin():
        session.add(
            OutboxEvent(
                topic="payment.reconciliation_required",
                dedupe_key=(
                    "payment.reconciliation_required:payment:"
                    f"{other_payment_id}"
                ),
                payload={
                    "payment_id": str(other_payment_id),
                    "booking_id": str(other_booking_id),
                    "reason": "legacy_gateway_amount_unknown",
                    "refund_executed": False,
                },
            )
        )

    _legacy_user, legacy_booking_id = await _seed_booking(factory)
    legacy_payment_id = await _seed_payment(
        factory, legacy_booking_id, status="captured"
    )
    async with factory() as session, session.begin():
        legacy_payment = await session.get(Payment, legacy_payment_id)
        legacy_payment.manual_reconciliation_required = True
        legacy_payment.failure_reason = "legacy_gateway_amount_unknown"

    outbox_sql, legacy_sql = _documented_reconciliation_queries()
    async with factory() as session:
        outbox_rows = (await session.execute(text(outbox_sql))).mappings().all()
        topics = {row["topic"] for row in outbox_rows}
        assert "payment.refund_required" in topics
        assert "payment.reconciliation_required" in topics

        refund = next(
            row for row in outbox_rows if row["topic"] == "payment.refund_required"
        )
        # The refund instruction is visible even though the payment is captured.
        assert str(refund["payment_id"]) == str(captured_payment_id)
        assert refund["status"] == "captured"
        assert refund["dedupe_key"] == "payment.refund_required:charge:pay_doc_extra"
        assert _payload(refund["payload"])["gateway_payment_id"] == "pay_doc_extra"
        assert refund["instruction_created_at"] is not None
        assert all(
            str(row["payment_id"]) != str(legacy_payment_id)
            for row in outbox_rows
        )

        legacy_rows = (await session.execute(text(legacy_sql))).mappings().all()
        legacy_ids = {str(row["id"]) for row in legacy_rows}
        assert str(legacy_payment_id) in legacy_ids
        # Payments already represented by a durable instruction are not repeated.
        assert str(captured_payment_id) not in legacy_ids
        assert str(other_payment_id) not in legacy_ids


# ── customer-initiated intent cancellation races ──────────────────────────


async def test_customer_cancel_races_gateway_capture(factory) -> None:
    """Cancelling an intent must never discard a charge the gateway accepted.

    Whichever path takes the booking lock first, the outcome is consistent:
    either the capture settled the booking and the cancel is refused, or the
    cancel won and the later charge is preserved as ``refund_pending``.
    """
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="razorpay",
        gateway_order_id="order_cancel_capture",
    )

    async def do_cancel():
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                await cancel_intent(
                    session, payment, customer_user_id=user_id
                )
                return "cancelled"
            except ApiError as exc:
                return exc.code

    async def do_capture():
        async with factory() as session, session.begin():
            return await _capture_with_gateway(
                session, payment_id, "pay_cancel_capture"
            )

    cancel_outcome, capture_outcome = await asyncio.gather(
        do_cancel(), do_capture(), return_exceptions=True
    )
    assert not isinstance(cancel_outcome, Exception), cancel_outcome
    assert not isinstance(capture_outcome, Exception), capture_outcome

    if capture_outcome == "captured":
        assert cancel_outcome == "already_paid", cancel_outcome
        assert await _payment_status(factory, payment_id) == "captured"
        assert await _booking_status(factory, booking_id) == "completed"
        assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 0
    else:
        assert cancel_outcome == "cancelled", (cancel_outcome, capture_outcome)
        assert capture_outcome == "refund_required", capture_outcome
        assert await _payment_status(factory, payment_id) == "refund_pending"
        assert await _booking_status(factory, booking_id) == "payment_pending"
        assert await _count(factory, OutboxEvent, topic="booking.completed") == 0
        assert await _count(factory, OutboxEvent, topic="payment.refund_required") == 1


async def test_concurrent_customer_cancellation_is_idempotent(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(factory, booking_id, status="created")

    async def do_cancel():
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            result = await cancel_intent(
                session, payment, customer_user_id=user_id
            )
            return result.status

    outcomes = await asyncio.gather(
        do_cancel(), do_cancel(), return_exceptions=True
    )
    failures = [item for item in outcomes if isinstance(item, Exception)]
    assert not failures, failures
    assert outcomes == ["cancelled", "cancelled"], outcomes

    assert await _payment_status(factory, payment_id) == "cancelled"
    assert (
        await _count(
            factory, AuditLog, action="payment.cancelled_by_customer"
        )
        == 1
    )


# ── manual QR settlement races ─────────────────────────────────────────────


async def _confirm_qr(session, payment_id, *, actor, reference: str):
    payment = await session.get(Payment, payment_id)
    try:
        result = await confirm_qr_admin(
            session,
            payment,
            admin_user_id=actor,
            amount_paise=TOTAL,
            upi_reference=reference,
        )
        return result.status
    except CaptureConflict as exc:
        if not exc.recorded:
            raise
        return exc.outcome


async def test_concurrent_identical_qr_confirmations_settle_once(factory) -> None:
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory, booking_id, status="created", method="qr"
    )

    async def attempt():
        async with factory() as session, session.begin():
            return await _confirm_qr(
                session, payment_id, actor=user_id, reference="UTR-RACE-SAME"
            )

    outcomes = await asyncio.gather(
        attempt(), attempt(), return_exceptions=True
    )
    failures = [item for item in outcomes if isinstance(item, Exception)]
    assert not failures, failures
    assert outcomes == ["captured", "captured"], outcomes

    payment = await _payment(factory, payment_id)
    assert payment.status == "captured"
    assert payment.manual_reference == "UTR-RACE-SAME"
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1
    assert (
        await _count(factory, OutboxEvent, topic="payment.manual_settlement_conflict")
        == 0
    )


async def test_concurrent_different_qr_references_settle_once(factory) -> None:
    """Two admins submitting different references must not double-settle.

    Exactly one reference becomes the settlement evidence; the other is
    refused and recorded once for review.
    """
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory, booking_id, status="created", method="qr"
    )

    async def attempt(reference: str):
        async with factory() as session, session.begin():
            return await _confirm_qr(
                session, payment_id, actor=user_id, reference=reference
            )

    outcomes = await asyncio.gather(
        attempt("UTR-RACE-A"), attempt("UTR-RACE-B"), return_exceptions=True
    )
    failures = [item for item in outcomes if isinstance(item, Exception)]
    assert not failures, failures
    assert outcomes.count("captured") == 1, outcomes
    assert outcomes.count("manual_settlement_conflict") == 1, outcomes

    payment = await _payment(factory, payment_id)
    assert payment.status == "captured"
    assert payment.manual_reference in {"UTR-RACE-A", "UTR-RACE-B"}
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, Payment, booking_id=booking_id, status="captured") == 1
    conflicts = await _outbox_payloads(
        factory, "payment.manual_settlement_conflict"
    )
    assert len(conflicts) == 1, conflicts
    assert conflicts[0]["reason"] == "duplicate_manual_settlement"


async def test_late_gateway_charge_after_qr_settlement_is_refunded(factory) -> None:
    """A real gateway charge for an already QR-settled booking is preserved."""
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="qr",
        gateway_order_id="order_qr_then_gateway",
    )

    async with factory() as session, session.begin():
        await _confirm_qr(
            session, payment_id, actor=user_id, reference="UTR-QR-FIRST"
        )
    assert await _payment_status(factory, payment_id) == "captured"

    payload = _webhook_payload(
        "order_qr_then_gateway", "pay_after_qr", TOTAL
    )
    async with factory() as session, session.begin():
        result = await handle_razorpay_webhook(
            session, event_id="evt_after_qr", payload=payload
        )
    assert result.outcome == "processed"

    payment = await _payment(factory, payment_id)
    assert payment.status == "captured"
    assert payment.manual_reference == "UTR-QR-FIRST"
    assert await _booking_status(factory, booking_id) == "completed"
    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1, refunds
    assert refunds[0]["gateway_payment_id"] == "pay_after_qr"
    assert refunds[0]["reason"] == "extra_charge_after_settlement"


# ── L-4: manual QR settlement versus a valid gateway webhook ───────────────


async def test_qr_confirmation_races_gateway_webhook(factory) -> None:
    """Only one settlement may win; the loser keeps its own durable evidence."""
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="qr",
        gateway_order_id="order_qr_race",
    )
    payload = _webhook_payload("order_qr_race", "pay_qr_race", TOTAL)

    async def do_qr():
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                await confirm_qr_admin(
                    session,
                    payment,
                    admin_user_id=user_id,
                    amount_paise=TOTAL,
                    upi_reference="UTR-QR-RACE",
                )
                return "captured"
            except CaptureConflict as exc:
                return exc.outcome if exc.recorded else exc.code

    async def do_webhook():
        async with factory() as session, session.begin():
            result = await handle_razorpay_webhook(
                session, event_id="evt_qr_race", payload=payload
            )
            return result.outcome

    qr_outcome, webhook_outcome = await asyncio.gather(
        do_qr(), do_webhook(), return_exceptions=True
    )
    assert not isinstance(qr_outcome, Exception), qr_outcome
    assert not isinstance(webhook_outcome, Exception), webhook_outcome

    # Exactly one settlement and one completion, whichever path won the lock.
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _payment_status(factory, payment_id) == "captured"
    assert await _count(factory, Payment, booking_id=booking_id, status="captured") == 1
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1

    payment = await _payment(factory, payment_id)
    if payment.manual_reference == "UTR-QR-RACE":
        # QR won. The real gateway charge is a separate collection and must be
        # queued for refund without touching the manual settlement evidence.
        assert qr_outcome == "captured"
        assert webhook_outcome == "processed"
        assert payment.gateway_payment_id is None
        refunds = await _outbox_payloads(factory, "payment.refund_required")
        assert len(refunds) == 1, refunds
        assert refunds[0]["gateway_payment_id"] == "pay_qr_race"
        assert refunds[0]["reason"] == "extra_charge_after_settlement"
        assert await _count(
            factory, OutboxEvent, topic="payment.manual_settlement_conflict"
        ) == 0
    else:
        # The webhook won. The manual confirmation is a competing collection,
        # recorded as a conflict with the gateway evidence preserved.
        assert payment.gateway_payment_id == "pay_qr_race"
        assert payment.manual_reference is None
        assert webhook_outcome == "processed"
        assert qr_outcome in {"already_paid", "manual_settlement_conflict"}, qr_outcome
        conflicts = await _outbox_payloads(
            factory, "payment.manual_settlement_conflict"
        )
        assert len(conflicts) == 1, conflicts
        assert conflicts[0]["reason"] == "already_settled_by_gateway"
        assert conflicts[0]["attempted_reference"] == "UTR-QR-RACE"
        assert await _count(
            factory, OutboxEvent, topic="payment.refund_required"
        ) == 0


async def test_gateway_webhook_first_records_late_qr_attempt_as_conflict(
    factory,
) -> None:
    """Deterministic webhook-wins half of the same race, with real migrations."""
    _user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="qr",
        gateway_order_id="order_gateway_first",
    )
    payload = _webhook_payload("order_gateway_first", "pay_gateway_first", TOTAL)

    async with factory() as session, session.begin():
        result = await handle_razorpay_webhook(
            session, event_id="evt_gateway_first", payload=payload
        )
    assert result.outcome == "processed"

    async with factory() as session, session.begin():
        payment = await session.get(Payment, payment_id)
        try:
            await confirm_qr_admin(
                session,
                payment,
                admin_user_id=_user_id,
                amount_paise=TOTAL,
                upi_reference="UTR-LATE-QR",
            )
        except CaptureConflict as exc:
            assert exc.recorded
            assert exc.outcome == "manual_settlement_conflict"

    payment = await _payment(factory, payment_id)
    assert payment.gateway_payment_id == "pay_gateway_first"
    assert payment.manual_reference is None
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1
    conflicts = await _outbox_payloads(factory, "payment.manual_settlement_conflict")
    assert len(conflicts) == 1, conflicts
    assert conflicts[0]["reason"] == "already_settled_by_gateway"
    assert conflicts[0]["attempted_reference"] == "UTR-LATE-QR"


async def test_qr_first_records_late_gateway_charge_for_refund(factory) -> None:
    """Deterministic QR-wins half: the later charge is never lost."""
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="qr",
        gateway_order_id="order_qr_first",
    )

    async with factory() as session, session.begin():
        payment = await session.get(Payment, payment_id)
        await confirm_qr_admin(
            session,
            payment,
            admin_user_id=user_id,
            amount_paise=TOTAL,
            upi_reference="UTR-QR-FIRST-L4",
        )

    payload = _webhook_payload("order_qr_first", "pay_qr_first", TOTAL)
    async with factory() as session, session.begin():
        result = await handle_razorpay_webhook(
            session, event_id="evt_qr_first", payload=payload
        )
    assert result.outcome == "processed"

    payment = await _payment(factory, payment_id)
    assert payment.status == "captured"
    assert payment.manual_reference == "UTR-QR-FIRST-L4"
    assert payment.gateway_payment_id is None
    assert await _booking_status(factory, booking_id) == "completed"
    assert await _count(factory, OutboxEvent, topic="booking.completed") == 1
    refunds = await _outbox_payloads(factory, "payment.refund_required")
    assert len(refunds) == 1, refunds
    assert refunds[0]["gateway_payment_id"] == "pay_qr_first"
    assert refunds[0]["reason"] == "extra_charge_after_settlement"
    assert await _count(
        factory, OutboxEvent, topic="payment.manual_settlement_conflict"
    ) == 0


# ── duplicate normalized manual reference across bookings ──────────────────


async def test_concurrent_same_reference_settles_one_booking_only(factory) -> None:
    """The DB unique index, not just an application check, stops double use."""
    _user_a, booking_a = await _seed_booking(factory)
    _user_b, booking_b = await _seed_booking(factory)
    payment_a = await _seed_payment(factory, booking_a, status="created", method="qr")
    payment_b = await _seed_payment(factory, booking_b, status="created", method="qr")

    async def confirm(payment_id, reference: str):
        async with factory() as session, session.begin():
            payment = await session.get(Payment, payment_id)
            try:
                await confirm_qr_admin(
                    session,
                    payment,
                    admin_user_id=_user_a,
                    amount_paise=TOTAL,
                    upi_reference=reference,
                )
                return "captured"
            except CaptureConflict as exc:
                return exc.outcome if exc.recorded else exc.code

    outcomes = await asyncio.gather(
        confirm(payment_a, "UPI  SAME  REF"),
        confirm(payment_b, "upi same ref"),
        return_exceptions=True,
    )
    failures = [item for item in outcomes if isinstance(item, Exception)]
    assert not failures, failures
    assert sorted(outcomes) == ["captured", "manual_reference_conflict"], outcomes

    captured = await _count(factory, Payment, status="captured")
    assert captured == 1, captured
    statuses = [
        (await _payment(factory, payment_a)).status,
        (await _payment(factory, payment_b)).status,
    ]
    assert statuses.count("captured") == 1, statuses
    assert statuses.count("created") == 1, statuses

    conflicts = await _outbox_payloads(factory, "payment.manual_settlement_conflict")
    assert len(conflicts) == 1, conflicts
    assert conflicts[0]["reason"] == "duplicate_manual_reference"
    assert conflicts[0]["attempted_reference"] in {"UPI  SAME  REF", "upi same ref"}
    assert await _count(
        factory, OutboxEvent, topic="booking.completed"
    ) == 1


# ── public hosted checkout bridge ──────────────────────────────────────────


def _stub_checkout_settings(monkeypatch) -> None:
    base = get_settings()
    stub = base.model_copy(
        update={
            "payment_gateway": "razorpay",
            "razorpay_key_id": "rzp_test_public_key",
            "razorpay_key_secret": "test-secret",
            "razorpay_webhook_secret": "test-webhook-secret",
            "public_checkout_origin": "https://checkout.example.test",
        }
    )
    monkeypatch.setattr(payment_service, "get_settings", lambda: stub)


async def test_concurrent_checkout_session_creation_reuses_one_payment(
    factory, monkeypatch
) -> None:
    _stub_checkout_settings(monkeypatch)
    user_id, booking_id = await _seed_booking(factory)

    async def fake_order(booking, amount_paise):
        assert amount_paise == booking.total_paise
        return "order_checkout_race"

    monkeypatch.setattr(payment_service, "_razorpay_order", fake_order)

    async def attempt():
        async with factory() as session, session.begin():
            booking = await session.get(Booking, booking_id)
            user = await session.get(User, user_id)
            payment, _url, token, _expires = await create_checkout_session(
                session,
                booking=booking,
                user=user,
                method="razorpay",
                idempotency_key=None,
            )
            return str(payment.id), token

    results = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    failures = [item for item in results if isinstance(item, Exception)]
    assert not failures, failures
    payment_ids = {item[0] for item in results}
    tokens = {item[1] for item in results}
    assert len(payment_ids) == 1, results
    assert len(tokens) == 2, results

    assert await _count(factory, Payment, booking_id=booking_id) == 1
    payment = await _payment(factory, uuid.UUID(payment_ids.pop()))
    assert payment.gateway_order_id == "order_checkout_race"

    async with factory() as session:
        sessions = list(
            (
                await session.execute(
                    select(PaymentCheckoutSession).where(
                        PaymentCheckoutSession.payment_id == payment.id
                    )
                )
            ).scalars()
        )
    assert len(sessions) == 2
    assert sum(1 for row in sessions if row.consumed_at is None) == 1
    assert sum(1 for row in sessions if row.consumed_at is not None) == 1


async def test_concurrent_checkout_exchange_consumes_one_token(
    factory, monkeypatch
) -> None:
    _stub_checkout_settings(monkeypatch)
    user_id, booking_id = await _seed_booking(factory)
    payment_id = await _seed_payment(
        factory,
        booking_id,
        status="created",
        method="razorpay",
        gateway_order_id="order_checkout_exchange",
    )

    token = secrets.token_urlsafe(32)
    async with factory() as session:
        session.add(
            PaymentCheckoutSession(
                payment_id=payment_id,
                booking_id=booking_id,
                customer_id=user_id,
                token_hash=hashlib.sha256(token.encode()).hexdigest(),
                method="razorpay",
                amount_paise=TOTAL,
                currency="INR",
                expires_at=utcnow() + timedelta(minutes=15),
                created_at=utcnow(),
            )
        )
        await session.commit()

    async def attempt():
        async with factory() as session, session.begin():
            return await exchange_checkout_session(session, token=token)

    results = await asyncio.gather(attempt(), attempt(), return_exceptions=True)
    successes = [item for item in results if isinstance(item, dict)]
    failures = [item for item in results if isinstance(item, Exception)]
    assert len(successes) == 1, results
    assert len(failures) == 1, results
    assert isinstance(failures[0], ApiError)
    assert failures[0].code == "checkout_session_invalid", failures[0]

    assert await _payment_status(factory, payment_id) == "created"
    assert await _booking_status(factory, booking_id) == "payment_pending"

    async with factory() as session:
        rows = list(
            (
                await session.execute(
                    select(PaymentCheckoutSession).where(
                        PaymentCheckoutSession.payment_id == payment_id
                    )
                )
            ).scalars()
        )
    assert len(rows) == 1
    assert rows[0].consumed_at is not None
