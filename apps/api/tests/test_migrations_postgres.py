"""PostgreSQL/PostGIS migration tests.

SQLite builds the test schema with ``Base.metadata.create_all``, so it can never
exercise the parts of ``0001_initial`` that are PostgreSQL-only: the PostGIS
extension, the functional GiST indexes and the extension ownership policy.
These tests run the real Alembic commands against a disposable PostgreSQL 16 +
PostGIS 3.4 server, on a database they create and drop themselves.

They are skipped unless ``TEST_POSTGRES_URL`` points at a server where the test
may create databases, e.g.::

    TEST_POSTGRES_URL=postgresql+asyncpg://clutchd:clutchd@127.0.0.1:5432/clutchd \
        .venv/bin/pytest -q tests/test_migrations_postgres.py

Never point this at a database holding real data: the tests drop the databases
they create, but a misconfigured URL would still be a production server.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
from sqlalchemy import CheckConstraint

from app.models import Payment, PaymentWebhookEvent

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")

# Named in every assertion so a failure says which engine produced it.
ENGINE = "PostgreSQL + PostGIS"

# The current Alembic head. Update this whenever a migration is added, so a
# forgotten revision is caught here instead of only in a deploy.
HEAD_REVISION = "0009_auth_session_mfa_verified"

# Every application table the migrations create, apart from PostGIS-owned objects.
APP_TABLES = {
    "audit_logs",
    "auth_sessions",
    "booking_events",
    "booking_offers",
    "bookings",
    "deployment_identity",
    "device_tokens",
    "kyc_grandfather_snapshot",
    "notifications",
    "outbox_events",
    "password_reset_tokens",
    "payments",
    "payment_checkout_sessions",
    "payment_webhook_events",
    "physical_garage_details",
    "provider_expertise",
    "provider_kyc_documents",
    "provider_members",
    "provider_services",
    "providers",
    "reviews",
    "role_assignments",
    "users",
    "vehicles",
    "virtual_garage_details",
}

POSTGIS_INDEXES = ("ix_providers_geog", "ix_bookings_geog")

# ``make verify-migrations`` sets this. Without it the suite skips quietly when
# no server is configured; with it a missing URL is a hard failure instead.
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"

pytestmark = [pytest.mark.postgres]


@pytest.fixture(autouse=True)
def require_postgres_server() -> None:
    """Skip by default, but fail loudly when a verify run demanded PostgreSQL."""
    if TEST_POSTGRES_URL:
        return
    if REQUIRE_POSTGRES:
        pytest.fail(
            "REQUIRE_POSTGRES=1 but TEST_POSTGRES_URL is not set; "
            "point it at a disposable PostgreSQL + PostGIS server"
        )
    pytest.skip("TEST_POSTGRES_URL is not set; PostgreSQL migration tests skipped")


# ── helpers ────────────────────────────────────────────────────────────────


def _dsn(database: str) -> str:
    """Asyncpg DSN for ``database`` on the same server as TEST_POSTGRES_URL."""
    parts = urlsplit(TEST_POSTGRES_URL)
    return urlunsplit(("postgresql", parts.netloc, f"/{database}", "", ""))


async def _admin_execute(statement: str) -> None:
    connection = await asyncpg.connect(_dsn("postgres"))
    try:
        await connection.execute(statement)
    finally:
        await connection.close()


async def _fetch(database: str, *statements: str):
    """Run the leading statements, then return the rows of the last one."""
    connection = await asyncpg.connect(_dsn(database))
    try:
        for statement in statements[:-1]:
            await connection.execute(statement)
        return await connection.fetch(statements[-1])
    finally:
        await connection.close()


def _alembic(database: str, *args: str) -> subprocess.CompletedProcess[str]:
    """Run ``alembic <args>`` in a subprocess so each command gets a fresh config."""
    env = {
        **os.environ,
        "APP_ENV": "development",
        "DATABASE_URL": _dsn(database).replace("postgresql://", "postgresql+asyncpg://", 1),
        "JWT_SECRET": "migration-test-" + "s" * 40,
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
        f"alembic {' '.join(args)} failed on {ENGINE} (database {database})\n"
        f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )
    return result


def _tables(database: str) -> set[str]:
    rows = asyncio.run(
        _fetch(database, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
    )
    return {row["tablename"] for row in rows}


def _alembic_version(database: str) -> str | None:
    rows = asyncio.run(_fetch(database, "SELECT version_num FROM alembic_version"))
    return rows[0]["version_num"] if rows else None


def _postgis_installed(database: str) -> bool:
    rows = asyncio.run(
        _fetch(database, "SELECT count(*) AS n FROM pg_extension WHERE extname = 'postgis'")
    )
    return rows[0]["n"] == 1


def _payment_columns(database: str) -> dict[str, dict]:
    rows = asyncio.run(
        _fetch(
            database,
            "SELECT column_name, data_type, is_nullable, character_maximum_length "
            "FROM information_schema.columns WHERE table_schema = 'public' "
            "AND table_name = 'payments'",
        )
    )
    return {row["column_name"]: dict(row) for row in rows}


def _index_definitions(database: str) -> dict[str, str]:
    rows = asyncio.run(
        _fetch(
            database,
            "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'",
        )
    )
    return {row["indexname"]: row["indexdef"] for row in rows}


def _model_check_constraint_names() -> set[str]:
    names: set[str] = set()
    for table in (Payment.__table__, PaymentWebhookEvent.__table__):
        for constraint in table.constraints:
            if isinstance(constraint, CheckConstraint) and constraint.name:
                names.add(constraint.name)
    return names


def _database_check_constraint_names(database: str) -> set[str]:
    rows = asyncio.run(
        _fetch(
            database,
            "SELECT conname FROM pg_constraint "
            "WHERE contype = 'c' AND conrelid IN "
            "('payments'::regclass, 'payment_webhook_events'::regclass)",
        )
    )
    return {row["conname"] for row in rows}


def _execute(database: str, *statements: str) -> None:
    asyncio.run(_execute_statements(database, statements))


async def _execute_statements(database: str, statements) -> None:
    connection = await asyncpg.connect(_dsn(database))
    try:
        for statement in statements:
            await connection.execute(statement)
    finally:
        await connection.close()


def _seed_legacy_payments(database: str) -> dict[str, uuid.UUID]:
    """Insert a booking with duplicate active intents and duplicate gateway ids.

    Runs after ``0001_initial`` so the rows exist before ``0002`` repairs them.
    """
    user_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    captured_id = uuid.uuid4()
    pending_id = uuid.uuid4()
    created_id = uuid.uuid4()

    _execute(
        database,
        f"""
        INSERT INTO users (id, email, full_name, password_hash, locale,
                           is_active, mfa_enabled, created_at, updated_at)
        VALUES ('{user_id}'::uuid, 'legacy-{user_id.hex[:8]}@example.com',
                'Legacy', 'x', 'en', true, false, now(), now())
        """,
        f"""
        INSERT INTO vehicles (id, owner_user_id, make, model, plate_normalized,
                              created_at, updated_at)
        VALUES ('{vehicle_id}'::uuid, '{user_id}'::uuid, 'Honda', 'City',
                '{vehicle_id.hex[:8]}', now(), now())
        """,
        f"""
        INSERT INTO bookings (id, customer_id, vehicle_id, status,
                              location_lat, location_lon, currency,
                              service_paise, distance_m, distance_km,
                              distance_rate_paise_per_km, distance_fee_paise,
                              convenience_fee_paise, cancellation_fee_paise,
                              subtotal_paise, gst_rate_bp, gst_paise,
                              total_paise, created_at, updated_at)
        VALUES ('{booking_id}'::uuid, '{user_id}'::uuid, '{vehicle_id}'::uuid,
                'payment_pending', 11.0, 76.9, 'INR', 100000, 0, 0, 0, 0, 0, 0,
                100000, 1800, 18000, 118000, now(), now())
        """,
        # Strongest attempt: captured, owns the gateway ids.
        f"""
        INSERT INTO payments (id, booking_id, method, status, amount_paise,
                              currency, gateway_order_id, gateway_payment_id,
                              idempotency_key, created_at, updated_at)
        VALUES ('{captured_id}'::uuid, '{booking_id}'::uuid, 'razorpay',
                'captured', 118000, 'INR', 'order_legacy_dup', 'pay_legacy_dup',
                'legacy-captured', now() - interval '3 minutes',
                now() - interval '3 minutes')
        """,
        # Duplicate active attempt with the same gateway ids.
        f"""
        INSERT INTO payments (id, booking_id, method, status, amount_paise,
                              currency, gateway_order_id, gateway_payment_id,
                              idempotency_key, created_at, updated_at)
        VALUES ('{pending_id}'::uuid, '{booking_id}'::uuid, 'razorpay',
                'pending', 118000, 'INR', 'order_legacy_dup', 'pay_legacy_dup',
                'legacy-pending', now() - interval '2 minutes',
                now() - interval '2 minutes')
        """,
        # A third active attempt with no gateway ids.
        f"""
        INSERT INTO payments (id, booking_id, method, status, amount_paise,
                              currency, idempotency_key, created_at, updated_at)
        VALUES ('{created_id}'::uuid, '{booking_id}'::uuid, 'cash', 'created',
                118000, 'INR', 'legacy-created', now() - interval '1 minute',
                now() - interval '1 minute')
        """,
    )
    return {
        "booking_id": booking_id,
        "captured_id": captured_id,
        "pending_id": pending_id,
        "created_id": created_id,
    }


def _insert_booking(database: str, *, total_paise: int = 118_000) -> uuid.UUID:
    """Insert a payment_pending booking and return its id."""
    user_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    _execute(
        database,
        f"""
        INSERT INTO users (id, email, full_name, password_hash, locale,
                           is_active, mfa_enabled, created_at, updated_at)
        VALUES ('{user_id}'::uuid, 'seed-{user_id.hex[:8]}@example.com',
                'Seed', 'x', 'en', true, false, now(), now())
        """,
        f"""
        INSERT INTO vehicles (id, owner_user_id, make, model, plate_normalized,
                              created_at, updated_at)
        VALUES ('{vehicle_id}'::uuid, '{user_id}'::uuid, 'Honda', 'City',
                '{vehicle_id.hex[:8]}', now(), now())
        """,
        f"""
        INSERT INTO bookings (id, customer_id, vehicle_id, status,
                              location_lat, location_lon, currency,
                              service_paise, distance_m, distance_km,
                              distance_rate_paise_per_km, distance_fee_paise,
                              convenience_fee_paise, cancellation_fee_paise,
                              subtotal_paise, gst_rate_bp, gst_paise,
                              total_paise, created_at, updated_at)
        VALUES ('{booking_id}'::uuid, '{user_id}'::uuid, '{vehicle_id}'::uuid,
                'payment_pending', 11.0, 76.9, 'INR', {total_paise}, 0, 0, 0, 0,
                0, 0, {total_paise}, 0, 0, {total_paise}, now(), now())
        """,
    )
    return booking_id


def _insert_captured_payment(
    database: str,
    *,
    booking_id: uuid.UUID,
    amount_paise: int = 118_000,
    currency: str = "INR",
    gateway_order_id: str,
    gateway_payment_id: str,
    created_at: str = "now()",
) -> uuid.UUID:
    payment_id = uuid.uuid4()
    _execute(
        database,
        f"""
        INSERT INTO payments (id, booking_id, method, status, amount_paise,
                              currency, gateway_order_id, gateway_payment_id,
                              idempotency_key, captured_at, created_at,
                              updated_at)
        VALUES ('{payment_id}'::uuid, '{booking_id}'::uuid, 'razorpay',
                'captured', {amount_paise}, '{currency}', '{gateway_order_id}',
                '{gateway_payment_id}', 'seed-{payment_id.hex[:10]}',
                {created_at}, {created_at}, {created_at})
        """,
    )
    return payment_id


def _insert_manual_payment(
    database: str,
    *,
    booking_id: uuid.UUID,
    reference: str,
    created_at: str = "now()",
) -> uuid.UUID:
    payment_id = uuid.uuid4()
    _execute(
        database,
        f"""
        INSERT INTO payments (id, booking_id, method, status, amount_paise,
                              currency, manual_reference, idempotency_key,
                              captured_at, created_at, updated_at)
        VALUES ('{payment_id}'::uuid, '{booking_id}'::uuid, 'qr', 'captured',
                118000, 'INR', '{reference}', 'seed-{payment_id.hex[:10]}',
                {created_at}, {created_at}, {created_at})
        """,
    )
    return payment_id


def _outbox(database: str) -> list[dict]:
    rows = asyncio.run(
        _fetch(
            database,
            "SELECT topic, payload::text AS payload FROM outbox_events "
            "ORDER BY created_at",
        )
    )
    return [
        {"topic": row["topic"], "payload": json.loads(row["payload"])}
        for row in rows
    ]


@pytest.fixture
def fresh_database():
    """A disposable, empty database on the test server."""
    name = f"clutchd_mig_{uuid.uuid4().hex[:10]}"
    asyncio.run(_admin_execute(f'CREATE DATABASE "{name}"'))
    try:
        yield name
    finally:
        asyncio.run(_admin_execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


# ── tests ──────────────────────────────────────────────────────────────────


def test_declared_head_matches_migration_scripts() -> None:
    """Guard against a stale ``HEAD_REVISION`` when a migration is added.

    The schema assertions below name the expected head explicitly. Reading the
    live script directory proves that constant still matches the real chain, so
    a new migration that forgets to update it fails here instead of in a deploy.
    """
    from alembic.script import ScriptDirectory

    script = ScriptDirectory(str(API_DIR / "migrations"))
    assert script.get_current_head() == HEAD_REVISION, (
        f"HEAD_REVISION is {HEAD_REVISION!r} but the migration chain head is "
        f"{script.get_current_head()!r}; update the constant"
    )


def test_upgrade_check_downgrade_roundtrip(fresh_database: str) -> None:
    """The full migration lifecycle must survive a completely empty database."""
    assert _tables(fresh_database) == set(), (
        f"the disposable database is not empty on {ENGINE}; refusing to continue"
    )

    # 1. Extension + tables + functional indexes, in dependency order.
    _alembic(fresh_database, "upgrade", "head")

    assert _alembic_version(fresh_database) == HEAD_REVISION, f"stamp on {ENGINE}"
    tables = _tables(fresh_database)
    assert tables >= APP_TABLES, f"missing tables on {ENGINE}: {sorted(APP_TABLES - tables)}"
    assert "spatial_ref_sys" in tables, f"PostGIS tables missing on {ENGINE}"

    # 1b. 0003 added the durable manual-settlement reference exactly once, as a
    #     nullable bounded string; cash and gateway rows legitimately leave it NULL.
    columns = _payment_columns(fresh_database)
    assert "manual_reference" in columns, f"manual_reference missing on {ENGINE}"
    manual_reference = columns["manual_reference"]
    assert manual_reference["data_type"] == "character varying"
    assert manual_reference["character_maximum_length"] == 120
    assert manual_reference["is_nullable"] == "YES"

    # 1c. 0004 adds the canonical reference used by the partial unique index.
    normalized = columns["manual_reference_normalized"]
    assert normalized["data_type"] == "character varying"
    assert normalized["character_maximum_length"] == 120
    assert normalized["is_nullable"] == "YES"
    webhook_columns = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_schema = 'public' "
            "AND table_name = 'payment_webhook_events'",
        )
    )
    webhook_by_name = {row["column_name"]: dict(row) for row in webhook_columns}
    assert webhook_by_name["attempts"]["is_nullable"] == "NO"
    assert webhook_by_name["attempts"]["column_default"] == "0"
    assert webhook_by_name["last_seen_at"]["is_nullable"] == "YES"

    # 2. No model drift. PostGIS-owned objects are filtered in migrations/env.py.
    _alembic(fresh_database, "check")

    # 2b. CHECK constraints use exactly the names in the model metadata; the
    #     naming convention must not double the ck_<table>_ prefix.
    expected_checks = _model_check_constraint_names()
    assert _database_check_constraint_names(fresh_database) == expected_checks, (
        f"CHECK constraint names drifted on {ENGINE}: "
        f"{_database_check_constraint_names(fresh_database)} != {expected_checks}"
    )
    assert expected_checks == {
        "ck_payments_status_valid",
        "ck_payments_method_valid",
        "ck_payment_webhook_events_status_valid",
    }, expected_checks
    assert not any(name.startswith("ck_payments_ck_") for name in expected_checks)

    # 3. Both functional GiST indexes exist and really are geography GiST indexes.
    indexes = _index_definitions(fresh_database)
    for name in POSTGIS_INDEXES:
        assert name in indexes, f"{name} missing on {ENGINE}: {sorted(indexes)}"
        definition = indexes[name]
        assert "USING gist" in definition, definition
        assert "geography" in definition, definition

    # 3b. Payment-integrity partial unique indexes exist with their predicates.
    for name in (
        "uq_payments_active_booking",
        "uq_payments_gateway_order_id",
        "uq_payments_gateway_payment_id",
        "uq_payments_manual_reference_normalized",
    ):
        assert name in indexes, f"{name} missing on {ENGINE}: {sorted(indexes)}"
        definition = indexes[name]
        assert "UNIQUE INDEX" in definition, definition
        assert " WHERE " in definition, definition
    assert "created" in indexes["uq_payments_active_booking"]
    assert "captured" in indexes["uq_payments_active_booking"]
    assert "refund_pending" not in indexes["uq_payments_active_booking"]
    assert "ix_payment_webhook_events_event_id" in indexes
    assert "UNIQUE INDEX" in indexes["ix_payment_webhook_events_event_id"]

    # 4. The indexes are usable for KNN proximity ordering, not just present.
    plan = asyncio.run(
        _fetch(
            fresh_database,
            "SET enable_seqscan = off",
            "EXPLAIN (COSTS OFF) SELECT id FROM providers ORDER BY "
            "geography(ST_SetSRID(ST_MakePoint(base_lon, base_lat), 4326)) <-> "
            "geography(ST_SetSRID(ST_MakePoint(76.9558, 11.0168), 4326)) LIMIT 5",
        )
    )
    plan_text = " ".join(row["QUERY PLAN"] for row in plan)
    assert "ix_providers_geog" in plan_text, f"index not used on {ENGINE}:\n{plan_text}"

    # 5. PostGIS is installed and its geography maths works.
    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT ST_Distance("
            "geography(ST_SetSRID(ST_MakePoint(76.9558, 11.0168), 4326)), "
            "geography(ST_SetSRID(ST_MakePoint(77.0, 11.0168), 4326))) AS metres",
        )
    )
    assert rows[0]["metres"] > 1000, f"geography distance broken on {ENGINE}"

    # 6. The renamed unique constraint exists (it used to collide with its table).
    constraints = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT conname FROM pg_constraint WHERE conrelid = 'provider_expertise'::regclass",
        )
    )
    names = {row["conname"] for row in constraints}
    assert "provider_expertise_unique" in names, f"constraints on {ENGINE}: {sorted(names)}"

    # 7. Downgrade removes application tables and their indexes, but must leave
    #    the database-level PostGIS extension installed for other users.
    _alembic(fresh_database, "downgrade", "base")

    leftovers = _tables(fresh_database) - {"alembic_version", "spatial_ref_sys"}
    assert leftovers == set(), f"tables left after downgrade on {ENGINE}: {sorted(leftovers)}"
    assert _postgis_installed(fresh_database), (
        f"downgrade removed the database-level postgis extension on {ENGINE}"
    )
    remaining_indexes = set(_index_definitions(fresh_database))
    assert not (set(POSTGIS_INDEXES) & remaining_indexes), (
        f"functional GiST indexes left after downgrade on {ENGINE}: "
        f"{sorted(set(POSTGIS_INDEXES) & remaining_indexes)}"
    )

    # 8. Re-upgrade works even though PostGIS was already installed, then
    #    re-check drift.
    _alembic(fresh_database, "upgrade", "head")

    assert _alembic_version(fresh_database) == HEAD_REVISION
    assert _tables(fresh_database) >= APP_TABLES, f"re-upgrade incomplete on {ENGINE}"
    assert _postgis_installed(fresh_database), f"postgis missing after re-upgrade on {ENGINE}"
    assert set(POSTGIS_INDEXES) <= set(_index_definitions(fresh_database))
    assert "manual_reference" in _payment_columns(fresh_database)
    assert _database_check_constraint_names(fresh_database) == expected_checks
    _alembic(fresh_database, "check")


def test_upgrade_is_idempotent(fresh_database: str) -> None:
    """Re-running upgrade head on an up-to-date database must be a no-op."""
    _alembic(fresh_database, "upgrade", "head")
    before = _tables(fresh_database)

    _alembic(fresh_database, "upgrade", "head")

    assert _tables(fresh_database) == before, f"second upgrade changed the schema on {ENGINE}"
    assert _alembic_version(fresh_database) == HEAD_REVISION
    assert "manual_reference" in _payment_columns(fresh_database)


def test_checkout_session_migration_shape(fresh_database: str) -> None:
    """0007 adds the hashed-token capability table and its constraints."""
    _alembic(fresh_database, "upgrade", "head")

    columns = {
        row["column_name"]: dict(row)
        for row in asyncio.run(
            _fetch(
                fresh_database,
                "SELECT column_name, data_type, is_nullable, "
                "character_maximum_length FROM information_schema.columns "
                "WHERE table_schema = 'public' "
                "AND table_name = 'payment_checkout_sessions'",
            )
        )
    }
    assert set(columns) == {
        "id",
        "payment_id",
        "booking_id",
        "customer_id",
        "token_hash",
        "method",
        "amount_paise",
        "currency",
        "expires_at",
        "consumed_at",
        "created_at",
    }, f"columns on {ENGINE}: {sorted(columns)}"
    assert columns["token_hash"]["character_maximum_length"] == 64
    assert columns["token_hash"]["is_nullable"] == "NO"
    assert columns["consumed_at"]["is_nullable"] == "YES"

    indexes = _index_definitions(fresh_database)
    token_index = next(
        definition
        for name, definition in indexes.items()
        if "payment_checkout_sessions" in name and "token_hash" in definition
    )
    assert "UNIQUE" in token_index, token_index

    constraints = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT conname FROM pg_constraint WHERE contype = 'c' "
            "AND conrelid = 'payment_checkout_sessions'::regclass",
        )
    )
    names = {row["conname"] for row in constraints}
    assert names == {
        "ck_payment_checkout_sessions_amount_positive",
        "ck_payment_checkout_sessions_method_razorpay",
    }, f"check constraints on {ENGINE}: {sorted(names)}"

    _alembic(fresh_database, "check")


def test_manual_reference_migration_adds_and_removes_only_its_column(
    fresh_database: str,
) -> None:
    """0003 must be reversible without touching settlement evidence."""
    _alembic(fresh_database, "upgrade", "0002_payment_integrity")
    assert "manual_reference" not in _payment_columns(fresh_database)
    columns_at_0002 = set(_payment_columns(fresh_database))

    _alembic(fresh_database, "upgrade", "0003_manual_qr_reference")
    columns_at_0003 = _payment_columns(fresh_database)
    assert set(columns_at_0003) == columns_at_0002 | {"manual_reference"}
    assert columns_at_0003["manual_reference"]["character_maximum_length"] == 120
    assert columns_at_0003["manual_reference"]["is_nullable"] == "YES"

    _alembic(fresh_database, "downgrade", "0002_payment_integrity")
    assert set(_payment_columns(fresh_database)) == columns_at_0002
    assert _alembic_version(fresh_database) == "0002_payment_integrity"

    # Re-applying must be a clean upgrade, not a partially stamped database.
    _alembic(fresh_database, "upgrade", "head")
    assert _alembic_version(fresh_database) == HEAD_REVISION
    assert "manual_reference_normalized" in _payment_columns(fresh_database)


def test_auth_session_mfa_verified_defaults_false_for_legacy_rows(
    fresh_database: str,
) -> None:
    """0009 must not upgrade any pre-existing session to MFA-verified."""
    _alembic(fresh_database, "upgrade", "0008_deployment_identity")
    user_id = uuid.uuid4()
    _execute(
        fresh_database,
        f"""
        INSERT INTO users (id, email, full_name, password_hash, locale,
                           is_active, mfa_enabled, created_at, updated_at)
        VALUES ('{user_id}'::uuid, 'legacy-{user_id.hex[:8]}@example.com',
                'Legacy', 'x', 'en', true, true, now(), now())
        """,
        f"""
        INSERT INTO auth_sessions (id, user_id, family_id, refresh_hash,
                                   created_at, expires_at)
        VALUES ('{uuid.uuid4()}'::uuid, '{user_id}'::uuid, '{uuid.uuid4()}'::uuid,
                'legacy-refresh-hash', now(), now() + interval '30 days')
        """,
    )

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    def _flag() -> str:
        rows = asyncio.run(
            _fetch(fresh_database, "SELECT mfa_verified::text AS flag FROM auth_sessions")
        )
        return rows[0]["flag"]

    # Even though the account has MFA enabled, the legacy session is unverified.
    assert _flag() == "false"

    # Downgrade drops the column; re-upgrading backfills false again rather
    # than restoring any trust.
    _alembic(fresh_database, "downgrade", "0008_deployment_identity")
    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT count(*) AS n FROM information_schema.columns "
            "WHERE table_name = 'auth_sessions' AND column_name = 'mfa_verified'",
        )
    )
    assert rows[0]["n"] == 0
    _alembic(fresh_database, "upgrade", "head")
    assert _flag() == "false"


def test_payment_integrity_migration_repairs_legacy_rows(fresh_database: str) -> None:
    """0002 must dedupe legacy payment rows before adding the unique indexes."""
    _alembic(fresh_database, "upgrade", "0001_initial")
    ids = _seed_legacy_payments(fresh_database)

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT id::text AS id, status, failure_reason, gateway_order_id, "
            "gateway_payment_id FROM payments ORDER BY created_at",
        )
    )
    by_id = {row["id"]: row for row in rows}

    captured = by_id[str(ids["captured_id"])]
    assert captured["status"] == "captured", f"captured row changed on {ENGINE}"
    assert captured["gateway_order_id"] == "order_legacy_dup"
    assert captured["gateway_payment_id"] == "pay_legacy_dup"

    for key in ("pending_id", "created_id"):
        row = by_id[str(ids[key])]
        assert row["status"] == "failed", f"{key} was not demoted on {ENGINE}: {row}"
        assert row["failure_reason"] == "duplicate_active_cleaned"
        assert row["gateway_order_id"] is None
        assert row["gateway_payment_id"] is None

    active = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT count(*) AS n FROM payments "
            f"WHERE booking_id = '{ids['booking_id']}'::uuid "
            "AND status IN ('created', 'pending', 'captured')",
        )
    )
    assert active[0]["n"] == 1, f"more than one active payment survived on {ENGINE}"

    # A second active attempt for the same booking is now rejected.
    with pytest.raises(asyncpg.exceptions.UniqueViolationError):
        _execute(
            fresh_database,
            f"""
            INSERT INTO payments (id, booking_id, method, status, amount_paise,
                                  currency, idempotency_key, created_at, updated_at)
            VALUES ('{uuid.uuid4()}'::uuid, '{ids['booking_id']}'::uuid, 'cash',
                    'created', 118000, 'INR', 'legacy-intruder', now(), now())
            """,
        )

    # A non-active attempt may exist, but a duplicate non-null gateway order id
    # is still rejected.
    with pytest.raises(asyncpg.exceptions.UniqueViolationError):
        _execute(
            fresh_database,
            f"""
            INSERT INTO payments (id, booking_id, method, status, amount_paise,
                                  currency, gateway_order_id, idempotency_key,
                                  created_at, updated_at)
            VALUES ('{uuid.uuid4()}'::uuid, '{ids['booking_id']}'::uuid, 'cash',
                    'failed', 118000, 'INR', 'order_legacy_dup',
                    'legacy-duplicate-order', now(), now())
            """,
        )


def test_legacy_duplicate_captured_payments_are_preserved_for_refund(
    fresh_database: str,
) -> None:
    """A second genuinely captured payment must never become ``failed``.

    Money may already have been collected for both rows. The migration keeps
    the strongest settlement and reclassifies the extra captured row as
    ``refund_pending`` with a durable reconciliation event that preserves the
    payment/booking/gateway identifiers and the expected invoice amount.
    """
    _alembic(fresh_database, "upgrade", "0001_initial")
    booking_id = _insert_booking(fresh_database, total_paise=118_000)
    canonical_id = _insert_captured_payment(
        fresh_database,
        booking_id=booking_id,
        gateway_order_id="order_capture_one",
        gateway_payment_id="pay_capture_one",
        created_at="now() - interval '3 minutes'",
    )
    extra_id = _insert_captured_payment(
        fresh_database,
        booking_id=booking_id,
        gateway_order_id="order_capture_two",
        gateway_payment_id="pay_capture_two",
        created_at="now() - interval '1 minute'",
    )

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT id::text AS id, status, failure_reason, amount_paise, "
            "currency, gateway_order_id, gateway_payment_id, "
            "gateway_amount_paise, gateway_currency, "
            "manual_reconciliation_required, captured_at, refunded_at "
            "FROM payments ORDER BY created_at",
        )
    )
    by_id = {row["id"]: row for row in rows}

    canonical = by_id[str(canonical_id)]
    assert canonical["status"] == "captured", f"canonical row changed on {ENGINE}"
    assert canonical["gateway_payment_id"] == "pay_capture_one"
    # Legacy gateway rows have no verified collected amount, so even the kept
    # settlement is flagged for reconciliation rather than pretending the
    # invoice amount was gateway-confirmed.
    assert canonical["manual_reconciliation_required"] is True
    assert canonical["gateway_amount_paise"] is None

    extra = by_id[str(extra_id)]
    assert extra["status"] == "refund_pending", (
        f"a captured extra charge was not preserved on {ENGINE}: {extra}"
    )
    assert extra["failure_reason"] == "legacy_duplicate_capture"
    assert extra["amount_paise"] == 118_000
    assert extra["currency"] == "INR"
    assert extra["gateway_order_id"] == "order_capture_two"
    assert extra["gateway_payment_id"] == "pay_capture_two"
    # The gateway amount is unknown for legacy rows, so the expected invoice
    # amount is kept separately and manual verification is required.
    assert extra["gateway_amount_paise"] is None
    assert extra["gateway_currency"] is None
    assert extra["manual_reconciliation_required"] is True
    assert extra["captured_at"] is not None
    assert extra["refunded_at"] is None, "the migration must never claim a refund"

    events = _outbox(fresh_database)
    refunds = [
        event for event in events if event["topic"] == "payment.refund_required"
    ]
    assert len(refunds) == 1, f"expected one refund event on {ENGINE}: {events}"
    payload = refunds[0]["payload"]
    assert payload["payment_id"] == str(extra_id)
    assert payload["booking_id"] == str(booking_id)
    assert payload["gateway_order_id"] == "order_capture_two"
    assert payload["gateway_payment_id"] == "pay_capture_two"
    assert payload["amount_paise"] == 118_000
    assert payload["currency"] == "INR"
    assert payload["expected_amount_paise"] == 118_000
    assert payload["gateway_amount_paise"] is None
    assert payload["amount_source"] == "invoice_expected"
    assert payload["manual_reconciliation_required"] is True
    assert payload["reason"] == "legacy_duplicate_capture"
    assert payload["canonical_payment_id"] == str(canonical_id)
    assert payload["refund_executed"] is False


def test_duplicate_gateway_payment_id_across_bookings_is_recorded(
    fresh_database: str,
) -> None:
    """Clearing a conflicting captured gateway id must leave durable evidence.

    Both rows represent captured money on different bookings. The migration may
    keep the id on only one row (the unique index requires it), but it must
    record the original id and both database references, keep both payments
    captured, and must not queue an automatic refund for the identifier clash.
    """
    _alembic(fresh_database, "upgrade", "0001_initial")
    first_booking = _insert_booking(fresh_database)
    second_booking = _insert_booking(fresh_database)
    first_payment = _insert_captured_payment(
        fresh_database,
        booking_id=first_booking,
        gateway_order_id="order_shared_one",
        gateway_payment_id="pay_shared",
        created_at="now() - interval '3 minutes'",
    )
    second_payment = _insert_captured_payment(
        fresh_database,
        booking_id=second_booking,
        gateway_order_id="order_shared_two",
        gateway_payment_id="pay_shared",
        created_at="now() - interval '1 minute'",
    )

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT id::text AS id, status, gateway_payment_id, "
            "manual_reconciliation_required FROM payments ORDER BY created_at",
        )
    )
    by_id = {row["id"]: row for row in rows}
    assert by_id[str(first_payment)]["status"] == "captured"
    assert by_id[str(second_payment)]["status"] == "captured"

    retained = [
        row for row in rows if row["gateway_payment_id"] == "pay_shared"
    ]
    cleared = [
        row for row in rows if row["gateway_payment_id"] is None
    ]
    assert len(retained) == 1, f"gateway id was not deduped on {ENGINE}: {rows}"
    assert len(cleared) == 1, rows
    assert cleared[0]["manual_reconciliation_required"] is True

    events = _outbox(fresh_database)
    conflicts = [
        event
        for event in events
        if event["topic"] == "payment.gateway_id_conflict"
    ]
    assert len(conflicts) == 1, f"conflict evidence missing on {ENGINE}: {events}"
    payload = conflicts[0]["payload"]
    assert payload["field"] == "gateway_payment_id"
    assert payload["gateway_id"] == "pay_shared"
    assert payload["payment_id"] == cleared[0]["id"]
    assert payload["kept_payment_id"] == retained[0]["id"]
    assert {payload["booking_id"], payload["kept_booking_id"]} == {
        str(first_booking),
        str(second_booking),
    }
    assert payload["action"] == "identifier_released"
    assert payload["refund_executed"] is False

    # A duplicate identifier is not proof of a second collection, so the
    # migration must not queue an automatic refund for this case.
    assert not [
        event for event in events if event["topic"] == "payment.refund_required"
    ], events


def test_legacy_captured_payment_with_unknown_gateway_amount_is_flagged(
    fresh_database: str,
) -> None:
    """A retained legacy gateway capture must produce a reconciliation event.

    The migration cannot know what the gateway really collected. It must not
    invent an amount, but it must make the retained settlement visible to an
    operator with the expected invoice value clearly labelled.
    """
    _alembic(fresh_database, "upgrade", "0001_initial")
    booking_id = _insert_booking(fresh_database, total_paise=118_000)
    payment_id = _insert_captured_payment(
        fresh_database,
        booking_id=booking_id,
        gateway_order_id="order_legacy_unknown",
        gateway_payment_id="pay_legacy_unknown",
    )

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT id::text AS id, status, manual_reconciliation_required, "
            "gateway_amount_paise FROM payments",
        )
    )
    assert rows[0]["id"] == str(payment_id)
    assert rows[0]["status"] == "captured"
    assert rows[0]["manual_reconciliation_required"] is True
    assert rows[0]["gateway_amount_paise"] is None

    events = _outbox(fresh_database)
    reconciliations = [
        event
        for event in events
        if event["topic"] == "payment.reconciliation_required"
    ]
    assert len(reconciliations) == 1, events
    payload = reconciliations[0]["payload"]
    assert payload["payment_id"] == str(payment_id)
    assert payload["booking_id"] == str(booking_id)
    assert payload["gateway_payment_id"] == "pay_legacy_unknown"
    assert payload["gateway_amount_paise"] is None
    assert payload["amount_paise"] == 118_000
    assert payload["expected_amount_paise"] == 118_000
    assert payload["amount_source"] == "invoice_expected"
    assert payload["manual_reconciliation_required"] is True
    assert payload["reason"] == "legacy_gateway_amount_unknown"
    assert payload["refund_executed"] is False


def test_legacy_captured_payment_amount_mismatch_is_flagged(
    fresh_database: str,
) -> None:
    """A retained legacy capture whose amount differs from the invoice is flagged."""
    _alembic(fresh_database, "upgrade", "0001_initial")
    booking_id = _insert_booking(fresh_database, total_paise=118_000)
    payment_id = _insert_captured_payment(
        fresh_database,
        booking_id=booking_id,
        amount_paise=100_000,
        gateway_order_id="order_legacy_short",
        gateway_payment_id="pay_legacy_short",
    )

    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    events = _outbox(fresh_database)
    reconciliations = [
        event
        for event in events
        if event["topic"] == "payment.reconciliation_required"
    ]
    assert len(reconciliations) == 1, events
    payload = reconciliations[0]["payload"]
    assert payload["payment_id"] == str(payment_id)
    assert payload["payment_amount_paise"] == 100_000
    assert payload["expected_amount_paise"] == 118_000
    assert payload["gateway_amount_paise"] is None
    assert payload["amount_source"] == "invoice_expected"
    assert payload["amount_matches_invoice"] is False
    assert payload["reason"] == "legacy_gateway_amount_mismatch"


def test_manual_reference_normalization_repairs_legacy_duplicates(
    fresh_database: str,
) -> None:
    """0004 must keep one canonical owner and report every legacy duplicate.

    A duplicate reference is evidence of a possible double settlement, so the
    migration must never delete it or rewrite the operator's original text.
    """
    _alembic(fresh_database, "upgrade", "0003_manual_qr_reference")
    first_booking = _insert_booking(fresh_database)
    second_booking = _insert_booking(fresh_database)
    third_booking = _insert_booking(fresh_database)
    keeper = _insert_manual_payment(
        fresh_database,
        booking_id=first_booking,
        reference="  UPI  ABC123 ",
        created_at="now() - interval '3 minutes'",
    )
    duplicate = _insert_manual_payment(
        fresh_database,
        booking_id=second_booking,
        reference="upi abc123",
        created_at="now() - interval '1 minute'",
    )
    unique = _insert_manual_payment(
        fresh_database,
        booking_id=third_booking,
        reference="UPI-ZZZ-999",
    )
    _alembic(fresh_database, "upgrade", "head")
    _alembic(fresh_database, "check")

    rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT id::text AS id, manual_reference, "
            "manual_reference_normalized, manual_reconciliation_required, "
            "failure_reason "
            "FROM payments ORDER BY created_at",
        )
    )
    by_id = {row["id"]: row for row in rows}

    assert by_id[str(keeper)]["manual_reference_normalized"] == "upi abc123"
    assert by_id[str(keeper)]["manual_reference"] == "  UPI  ABC123 "
    assert by_id[str(keeper)]["manual_reconciliation_required"] is False
    assert by_id[str(keeper)]["failure_reason"] is None

    assert by_id[str(duplicate)]["manual_reference"] == "upi abc123"
    assert by_id[str(duplicate)]["manual_reference_normalized"] is None
    assert by_id[str(duplicate)]["manual_reconciliation_required"] is True
    assert by_id[str(duplicate)]["failure_reason"] == "duplicate_manual_reference"

    assert by_id[str(unique)]["manual_reference_normalized"] == "upi-zzz-999"
    assert by_id[str(unique)]["failure_reason"] is None

    events = _outbox(fresh_database)
    reports = [
        event
        for event in events
        if event["topic"] == "payment.manual_reference_duplicate"
    ]
    assert len(reports) == 1, f"expected one duplicate report on {ENGINE}: {events}"
    payload = reports[0]["payload"]
    assert payload["payment_id"] == str(duplicate)
    assert payload["kept_payment_id"] == str(keeper)
    assert payload["manual_reference"] == "upi abc123"
    assert payload["kept_manual_reference"] == "  UPI  ABC123 "
    assert payload["normalized_reference"] == "upi abc123"
    assert payload["manual_reconciliation_required"] is True
    assert payload["refund_executed"] is False

    # The index makes the invariant structural.
    with pytest.raises(asyncpg.exceptions.UniqueViolationError):
        _execute(
            fresh_database,
            f"""
            INSERT INTO payments (id, booking_id, method, status, amount_paise,
                                  currency, manual_reference,
                                  manual_reference_normalized, idempotency_key,
                                  captured_at, created_at, updated_at)
            VALUES ('{uuid.uuid4()}'::uuid, '{_insert_booking(fresh_database)}'::uuid,
                    'qr', 'captured', 118000, 'INR', 'another',
                    'upi abc123', 'intruder-{uuid.uuid4().hex[:10]}',
                    now(), now(), now())
            """,
        )

    # Downgrade removes only the new column/index and leaves the evidence text.
    _alembic(fresh_database, "downgrade", "0003_manual_qr_reference")
    assert "manual_reference_normalized" not in _payment_columns(fresh_database)
    remaining = asyncio.run(
        _fetch(fresh_database, "SELECT count(*) AS n FROM payments")
    )
    assert remaining[0]["n"] == 3
    _alembic(fresh_database, "upgrade", "head")

    # Re-applying the revision must be idempotent: the evidence written by the
    # first run survives the downgrade, so 0004 must not insert it a second time.
    revived = [
        event
        for event in _outbox(fresh_database)
        if event["topic"] == "payment.manual_reference_duplicate"
    ]
    assert len(revived) == 1, f"duplicate reports were re-inserted on {ENGINE}: {revived}"
    assert revived[0]["payload"]["payment_id"] == str(duplicate)
    duplicated_keys = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT dedupe_key, count(*) AS n FROM outbox_events "
            "WHERE dedupe_key IS NOT NULL GROUP BY dedupe_key HAVING count(*) > 1",
        )
    )
    assert duplicated_keys == [], f"duplicate outbox keys on {ENGINE}: {duplicated_keys}"
    revived_rows = asyncio.run(
        _fetch(
            fresh_database,
            "SELECT manual_reference, manual_reference_normalized, "
            "manual_reconciliation_required, failure_reason "
            "FROM payments ORDER BY created_at",
        )
    )
    revived_by_reference = {row["manual_reference"]: row for row in revived_rows}
    revived_keeper = revived_by_reference["  UPI  ABC123 "]
    assert revived_keeper["manual_reference_normalized"] == "upi abc123"
    assert revived_keeper["failure_reason"] is None
    revived_duplicate = revived_by_reference["upi abc123"]
    assert revived_duplicate["manual_reference_normalized"] is None
    assert revived_duplicate["manual_reconciliation_required"] is True
    assert revived_duplicate["failure_reason"] == "duplicate_manual_reference"
