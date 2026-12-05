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

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url

#: Default address of the disposable Redis used by the geocoder-budget tests.
#: CI points GEOCODER_TEST_REDIS_URL at the Redis 7 service and sets REQUIRE_REDIS=1.
DEFAULT_TEST_REDIS_URL = "redis://127.0.0.1:6399/0"


def geocoder_redis_url() -> str:
    """The live Redis the Redis-backed tests must use."""
    return os.environ.get("GEOCODER_TEST_REDIS_URL", DEFAULT_TEST_REDIS_URL).strip()


def require_redis() -> bool:
    """True when a missing Redis must fail instead of skipping (CI)."""
    return os.environ.get("REQUIRE_REDIS", "").strip().lower() in {"1", "true", "yes", "on"}


def _redis_error(url: str) -> Exception | None:
    """Ping *url* once; return the failure instead of raising it."""
    import redis as redis_sync

    client = redis_sync.Redis.from_url(
        url, socket_connect_timeout=1, socket_timeout=2, decode_responses=True
    )
    try:
        client.ping()
    except Exception as error:  # noqa: BLE001 - reported by the caller
        return error
    finally:
        client.close()
    return None


def redis_unavailable_message(url: str, error: Exception) -> str:
    return (
        f"no Redis at {url} ({type(error).__name__}: {error}); "
        "start one with `redis-server --port 6399 --save '' --appendonly no` "
        "or set GEOCODER_TEST_REDIS_URL"
    )


@pytest.fixture
def redis_guard() -> None:
    """Prove Redis is live, or fail (CI) / skip with a reason (local).

    ``REQUIRE_REDIS=1`` is set by CI: a missing or unreachable server is then a
    test failure, so a green run can never hide skipped integration coverage.
    Locally, without Redis, the optional integration tests skip explicitly.
    """
    url = geocoder_redis_url()
    error = _redis_error(url)
    if error is None:
        return
    message = redis_unavailable_message(url, error)
    if require_redis():
        pytest.fail(f"{message} (REQUIRE_REDIS=1 forbids skipping)", pytrace=False)
    pytest.skip(message)


@pytest.fixture
def redis_budget(redis_guard) -> None:
    """A clean geocoder budget on a live Redis, emptied around each test."""
    import redis as redis_sync

    from app.core.geocoder_budget import budget_key

    client = redis_sync.Redis.from_url(
        geocoder_redis_url(),
        socket_connect_timeout=1,
        socket_timeout=2,
        decode_responses=True,
    )
    key = budget_key()
    client.delete(key)
    try:
        yield
    finally:
        client.delete(key)
        client.close()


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
        "  geocoder redis  "
        + geocoder_redis_url()
        + (" (REQUIRE_REDIS=1)" if require_redis() else " (optional; skips when absent)"),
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
