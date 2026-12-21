"""PostgreSQL transaction semantics for MFA enrolment (PR #21).

Proves on a real server that ``confirm_mfa_enrolment`` + session revocation
are atomic across connections: an uncommitted enrolment is invisible to other
connections and rolls back cleanly, while a committed one revokes the session
for everyone. SQLite cannot show cross-connection visibility.

Skipped unless ``TEST_POSTGRES_URL`` is set; ``REQUIRE_POSTGRES=1`` fails
instead of skipping so CI cannot hide a gap.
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
import pyotp
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.errors import ApiError
from app.core.security import decode_access_token, hash_password
from app.models import AuthSession, RoleAssignment, User
from app.services.auth import (
    confirm_mfa_enrolment,
    issue_session,
    rotate_refresh,
    start_mfa_enrolment,
)

API_DIR = Path(__file__).resolve().parents[1]
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"

pytestmark = [pytest.mark.postgres, pytest.mark.asyncio]


@pytest.fixture(autouse=True)
def require_postgres_server() -> None:
    if TEST_POSTGRES_URL:
        return
    if REQUIRE_POSTGRES:
        pytest.fail(
            "REQUIRE_POSTGRES=1 but TEST_POSTGRES_URL is not set; "
            "point it at a disposable PostgreSQL server"
        )
    pytest.skip("TEST_POSTGRES_URL is not set; PostgreSQL MFA tests skipped")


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
        "JWT_SECRET": "mfa-session-test-" + "s" * 40,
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
        f"alembic {' '.join(args)} failed on database {database}\n"
        f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )


@pytest.fixture
def mfa_database():
    name = f"clutchd_mfa_{uuid.uuid4().hex[:8]}"
    asyncio.run(_admin_execute(f'CREATE DATABASE "{name}"'))
    try:
        yield name
    finally:
        asyncio.run(_admin_execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest_asyncio.fixture
async def factory(mfa_database):
    _alembic(mfa_database, "upgrade", "head")
    engine = create_async_engine(_async_dsn(mfa_database))
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def _seed_user_with_session(factory) -> tuple[uuid.UUID, str, str]:
    """User with one unverified session + started (unconfirmed) enrolment."""
    async with factory() as session:
        user = User(
            email=f"mfa-{uuid.uuid4().hex[:8]}@example.com",
            full_name="MFA User",
            password_hash=hash_password("StrongPass1"),
        )
        user.roles.append(RoleAssignment(role="customer"))
        session.add(user)
        await session.flush()
        _access, refresh_plain, _csrf, _ttl = await issue_session(
            session, user, user_agent="test", ip_address="127.0.0.1"
        )
        secret, _uri = await start_mfa_enrolment(session, user)
        await session.commit()
        return user.id, refresh_plain, secret


async def test_uncommitted_enrolment_is_invisible_and_rolls_back(factory) -> None:
    user_id, refresh_plain, secret = await _seed_user_with_session(factory)
    code = pyotp.TOTP(secret).now()

    with pytest.raises(RuntimeError, match="operator abort"):
        async with factory() as writer, writer.begin():
            pending = await writer.get(User, user_id)
            await confirm_mfa_enrolment(writer, pending, code)

            # A second connection still sees the committed, pre-enrolment state.
            async with factory() as reader:
                seen = await reader.get(User, user_id)
                assert seen is not None
                assert seen.mfa_enabled is False
                session_row = await reader.scalar(
                    select(AuthSession)
                    .where(AuthSession.user_id == user_id)
                )
                assert session_row is not None
                assert session_row.revoked_at is None
            raise RuntimeError("operator abort")

    # Rolled back: MFA still disabled, session still usable, and rotating it
    # does NOT upgrade assurance now that nothing is enabled... then enable
    # for real below in the committed test. Here just assert state.
    async with factory() as reader:
        seen = await reader.get(User, user_id)
        assert seen is not None
        assert seen.mfa_enabled is False

    async with factory() as session:
        _user, access, _refresh, _csrf, _ttl = await rotate_refresh(
            session, refresh_plain, user_agent="test", ip_address="127.0.0.1"
        )
        await session.commit()
    payload = decode_access_token(access)
    assert payload is not None
    assert payload["mfa"] is False


async def test_committed_enrolment_revokes_session_for_other_connections(
    factory,
) -> None:
    user_id, refresh_plain, secret = await _seed_user_with_session(factory)

    async with factory() as writer, writer.begin():
        pending = await writer.get(User, user_id)
        await confirm_mfa_enrolment(
            writer, pending, pyotp.TOTP(secret).now()
        )

    async with factory() as reader:
        seen = await reader.get(User, user_id)
        assert seen is not None
        assert seen.mfa_enabled is True

    # The pre-enrolment refresh token is rejected on a fresh connection.
    async with factory() as session:
        with pytest.raises(ApiError) as exc:
            await rotate_refresh(
                session, refresh_plain, user_agent="test", ip_address="127.0.0.1"
            )
        assert exc.value.status_code == 401
        await session.rollback()
