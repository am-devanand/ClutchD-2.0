from __future__ import annotations

import os

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///./.pytest.db")
os.environ.setdefault("JWT_SECRET", "test-secret-" + "x" * 48)
os.environ.setdefault("PAYMENT_GATEWAY", "fake")
os.environ.setdefault("REDIS_URL", "memory://")
os.environ.setdefault("AUTH_DEBUG_CODES", "true")
# Generous limits so one test run never trips the production defaults.
os.environ.setdefault("RATE_LIMIT_REGISTER", "1000/minute")
os.environ.setdefault("RATE_LIMIT_LOGIN", "1000/minute")
os.environ.setdefault("RATE_LIMIT_WRITE", "1000/minute")

# Geocoding is off unless a test opts in: no test may reach a real provider.
# The outbound budget lives in Redis; tests that exercise it point at a real
# server through GEOCODER_TEST_REDIS_URL and skip loudly when none is running.
os.environ.setdefault("GEOCODER_UPSTREAM", "")
os.environ.setdefault("GEOCODER_REVERSE_UPSTREAM", "")
os.environ.setdefault("GEOCODER_CONTACT_URL", "")
os.environ.setdefault("GEOCODER_REDIS_URL", "memory://")

import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url


def _redacted(url: str | None) -> str:
    """Render a database URL without its password."""
    if not url:
        return "unset"
    try:
        return make_url(url).render_as_string(hide_password=True)
    except Exception:
        return "<unparseable URL>"


def pytest_report_header(config):
    """Say which database engine each group of tests ran against."""
    postgres_url = os.environ.get("TEST_POSTGRES_URL")
    return [
        "database engines:",
        f"  app tests       sqlite (aiosqlite) {_redacted(os.environ.get('DATABASE_URL'))}",
        "  migration tests "
        + (
            _redacted(postgres_url)
            if postgres_url
            else "skipped (TEST_POSTGRES_URL is not set)"
        ),
    ]


@pytest_asyncio.fixture
async def prepared_db():
    from app.db.base import Base
    from app.db.session import dispose_engine, get_engine

    engine = get_engine()
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    yield
    await dispose_engine()


@pytest_asyncio.fixture
async def app_client(prepared_db):
    from app.main import app

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


@pytest_asyncio.fixture
async def db_session(prepared_db):
    from app.db.session import get_session_factory

    async with get_session_factory()() as session:
        yield session


async def register(
    client: AsyncClient,
    *,
    email: str,
    password: str = "StrongPass1",
    name: str = "Test User",
) -> dict:
    response = await client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": name},
        headers={"X-Client-Type": "mobile"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}
