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
import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")

# Named in every assertion so a failure says which engine produced it.
ENGINE = "PostgreSQL + PostGIS"

# Every table 0001_initial creates, apart from the PostGIS-owned objects.
APP_TABLES = {
    "audit_logs",
    "auth_sessions",
    "booking_events",
    "booking_offers",
    "bookings",
    "device_tokens",
    "notifications",
    "outbox_events",
    "password_reset_tokens",
    "payments",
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


def _index_definitions(database: str) -> dict[str, str]:
    rows = asyncio.run(
        _fetch(
            database,
            "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'",
        )
    )
    return {row["indexname"]: row["indexdef"] for row in rows}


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


def test_upgrade_check_downgrade_roundtrip(fresh_database: str) -> None:
    """The full migration lifecycle must survive a completely empty database."""
    assert _tables(fresh_database) == set(), (
        f"the disposable database is not empty on {ENGINE}; refusing to continue"
    )

    # 1. Extension + tables + functional indexes, in dependency order.
    _alembic(fresh_database, "upgrade", "head")

    assert _alembic_version(fresh_database) == "0001_initial", f"stamp on {ENGINE}"
    tables = _tables(fresh_database)
    assert tables >= APP_TABLES, f"missing tables on {ENGINE}: {sorted(APP_TABLES - tables)}"
    assert "spatial_ref_sys" in tables, f"PostGIS tables missing on {ENGINE}"

    # 2. No model drift. PostGIS-owned objects are filtered in migrations/env.py.
    _alembic(fresh_database, "check")

    # 3. Both functional GiST indexes exist and really are geography GiST indexes.
    indexes = _index_definitions(fresh_database)
    for name in POSTGIS_INDEXES:
        assert name in indexes, f"{name} missing on {ENGINE}: {sorted(indexes)}"
        definition = indexes[name]
        assert "USING gist" in definition, definition
        assert "geography" in definition, definition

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

    assert _alembic_version(fresh_database) == "0001_initial"
    assert _tables(fresh_database) >= APP_TABLES, f"re-upgrade incomplete on {ENGINE}"
    assert _postgis_installed(fresh_database), f"postgis missing after re-upgrade on {ENGINE}"
    assert set(POSTGIS_INDEXES) <= set(_index_definitions(fresh_database))
    _alembic(fresh_database, "check")


def test_upgrade_is_idempotent(fresh_database: str) -> None:
    """Re-running upgrade head on an up-to-date database must be a no-op."""
    _alembic(fresh_database, "upgrade", "head")
    before = _tables(fresh_database)

    _alembic(fresh_database, "upgrade", "head")

    assert _tables(fresh_database) == before, f"second upgrade changed the schema on {ENGINE}"
    assert _alembic_version(fresh_database) == "0001_initial"
