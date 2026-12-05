"""The shared Redis budget, from the Python tier.

Every concurrency test here runs against a **real Redis server**, not a mock:
the finding this module fixes was a race between processes, and a mock would
have reproduced the mock's assumptions rather than the race. When no server is
reachable the tests skip locally with a message naming the URL; CI sets
`REQUIRE_REDIS=1`, which turns that same situation into a failure so a green
run can never be mistaken for coverage that did not happen.

    redis-server --port 6399 --save "" --appendonly no
    GEOCODER_TEST_REDIS_URL=redis://127.0.0.1:6399/0 pytest tests/test_geocoder_budget.py
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest
import pytest_asyncio

from app.core.config import Settings
from app.core.geocoder_budget import (
    BUDGET_SCRIPT,
    DEFAULT_MIN_INTERVAL_MS,
    UPSTREAM_BUCKET,
    budget_key,
    budget_url,
    policy_interval,
    reserve_slot,
)

REDIS_URL = os.environ.get("GEOCODER_TEST_REDIS_URL", "redis://127.0.0.1:6399/0")
LUA_PATH = Path(__file__).resolve().parents[3] / "scripts" / "geocoder-budget.lua"


def _settings(**overrides) -> Settings:
    values: dict = {
        "app_env": "test",
        "database_url": "sqlite+aiosqlite:///./.pytest.db",
        "jwt_secret": "test-secret-" + "x" * 48,
        "payment_gateway": "fake",
        "geocoder_redis_url": REDIS_URL,
    }
    values.update(overrides)
    return Settings(**values)


@pytest_asyncio.fixture
async def redis_client(redis_guard):
    """A real async Redis client on the test's own event loop.

    ``redis_guard`` has already failed (CI) or skipped (local) if no server is
    reachable, so anything that goes wrong here is a real error, not a reason
    to pass quietly.
    """
    import redis.asyncio as redis_asyncio

    client = redis_asyncio.from_url(
        REDIS_URL, socket_connect_timeout=1, socket_timeout=2, decode_responses=True
    )
    await client.ping()
    await client.delete(budget_key())
    try:
        yield client
    finally:
        try:
            await client.delete(budget_key())
        finally:
            await client.aclose()


# ── Without a server ────────────────────────────────────────────────────────


def test_the_embedded_script_is_byte_identical_to_the_shared_lua_file() -> None:
    # The web tier runs the same text; drift would mean two separate budgets.
    canonical = LUA_PATH.read_text(encoding="utf-8")
    assert canonical.endswith("\n"), "the canonical script ends with one newline"
    assert not canonical.endswith("\n\n"), "exactly one trailing newline, not two"
    assert canonical == BUDGET_SCRIPT


def test_the_policy_floor_cannot_be_configured_away() -> None:
    assert DEFAULT_MIN_INTERVAL_MS == 1_000
    for raw in (None, "", "nonsense", 0, 200, "999", 999):
        assert policy_interval(raw) == 1_000
    assert policy_interval("1000") == 1_000
    assert policy_interval(2_500) == 2_500


def test_search_and_reverse_share_one_key() -> None:
    assert UPSTREAM_BUCKET == "upstream"
    assert budget_key() == "clutchd:geocoder:budget:upstream"


def test_memory_url_is_not_a_shared_budget() -> None:
    # slowapi's `memory://` sentinel is per process: using it here would be the
    # per-process timer bug in disguise.
    assert budget_url(_settings(redis_url="memory://", geocoder_redis_url="")) == ""
    assert budget_url(_settings(geocoder_redis_url="redis://example:6379/0")) == (
        "redis://example:6379/0"
    )
    assert budget_url(_settings(redis_url="redis://x:6379/0", geocoder_redis_url="")) == (
        "redis://x:6379/0"
    )


@pytest.mark.asyncio
async def test_no_configured_budget_refuses_instead_of_allowing() -> None:
    decision = await reserve_slot(_settings(redis_url="memory://", geocoder_redis_url=""))
    assert decision.allowed is False
    assert decision.degraded is True
    assert decision.retry_after_ms > 0


@pytest.mark.asyncio
async def test_an_unreachable_redis_refuses_and_does_not_hang() -> None:
    decision = await reserve_slot(_settings(geocoder_redis_url="redis://127.0.0.1:6398/0"))
    assert decision.allowed is False
    assert decision.degraded is True


# ── Real Redis ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_concurrent_python_reservations_grant_exactly_one(redis_client) -> None:
    settings = _settings()
    decisions = await asyncio.gather(
        *(
            reserve_slot(settings, min_interval_ms=3_000, client=redis_client)
            for _ in range(24)
        )
    )

    granted = [decision for decision in decisions if decision.allowed]
    assert len(granted) == 1, "one slot per window, whatever the concurrency"
    for denied in (decision for decision in decisions if not decision.allowed):
        assert 0 < denied.retry_after_ms <= 3_000
        assert denied.degraded is False, "a budgeted refusal is not degraded"


@pytest.mark.asyncio
async def test_the_window_expires_without_anyone_releasing_it(redis_client) -> None:
    settings = _settings()
    first = await reserve_slot(settings, min_interval_ms=1_000, client=redis_client)
    second = await reserve_slot(settings, min_interval_ms=1_000, client=redis_client)
    assert first.allowed is True
    assert second.allowed is False

    await asyncio.sleep(second.retry_after_ms / 1000 + 0.03)
    third = await reserve_slot(settings, min_interval_ms=1_000, client=redis_client)
    assert third.allowed is True


@pytest.mark.asyncio
async def test_a_later_caller_cannot_free_an_earlier_claim(redis_client) -> None:
    """The lease-file race: reclaiming a "stale" lock must not admit anyone."""

    settings = _settings()
    assert (await reserve_slot(settings, min_interval_ms=2_000, client=redis_client)).allowed
    # 120 ms later, well inside the window: nothing a second caller does can
    # shorten the first claim, because there is no lock to reclaim.
    await asyncio.sleep(0.12)
    second = await reserve_slot(settings, min_interval_ms=2_000, client=redis_client)
    assert second.allowed is False
    assert second.retry_after_ms > 1_500


@pytest.mark.asyncio
async def test_a_corrupted_timestamp_fails_closed(redis_client) -> None:
    await redis_client.set(budget_key(), "not-a-number")

    decision = await reserve_slot(_settings(), client=redis_client)

    assert decision.allowed is False, "garbage must never grant a slot"
    assert decision.corrupt is True
    assert decision.degraded is True
    assert await redis_client.get(budget_key()) == "not-a-number", "state is not silently repaired"


@pytest.mark.asyncio
async def test_only_an_absent_key_is_first_use(redis_client) -> None:
    await redis_client.delete(budget_key())
    decision = await reserve_slot(_settings(), client=redis_client)
    assert decision.allowed is True


MALFORMED_STAMPS = [
    "",
    "nan",
    "NaN",
    "+nan",
    "inf",
    "Inf",
    "+inf",
    "-inf",
    "infinity",
    "Infinity",
    "-Infinity",
    "-1",
    "1.5",
    "1e3",
    " 123",
    "123 ",
    "+123",
    "0x10",
    "not-a-number",
    "9999999999999999",  # structurally numeric but implausibly far in the future
    "12345678901234567890",  # longer than any valid millisecond stamp
]


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", MALFORMED_STAMPS)
async def test_malformed_stored_values_fail_closed(redis_client, stored) -> None:
    await redis_client.set(budget_key(), stored)

    decision = await reserve_slot(_settings(), client=redis_client)

    assert decision.allowed is False, f"{stored!r} must never authorize a request"
    assert decision.corrupt is True, f"{stored!r} must be reported as corrupt"
    assert decision.degraded is True
    assert await redis_client.get(budget_key()) == stored, "state is not silently repaired"


@pytest.mark.asyncio
async def test_search_and_reverse_share_one_second(redis_client) -> None:
    settings = _settings()
    search = await reserve_slot(settings, bucket="upstream", client=redis_client)
    reverse = await reserve_slot(settings, bucket="upstream", client=redis_client)
    assert search.allowed is True
    assert reverse.allowed is False


@pytest.mark.asyncio
async def test_the_stamp_comes_from_redis_clock(redis_client) -> None:
    await reserve_slot(_settings(), client=redis_client)
    stamp = int(await redis_client.get(budget_key()))
    seconds, micros = await redis_client.time()
    now_ms = int(seconds) * 1000 + int(micros) // 1000
    assert abs(now_ms - stamp) < 5_000


# ── Future timestamps and absurd retry bounds ───────────────────────────────


@pytest.mark.asyncio
async def test_a_stamp_within_one_interval_ahead_is_a_bounded_wait(
    redis_client,
) -> None:
    seconds, micros = await redis_client.time()
    now_ms = int(seconds) * 1000 + int(micros) // 1000
    # Modest future skew is legitimate: accept it, but never turn it into an
    # unbounded wait.
    await redis_client.set(budget_key(), str(now_ms + 500))

    decision = await reserve_slot(_settings(), min_interval_ms=1_000, client=redis_client)

    assert decision.allowed is False
    assert decision.corrupt is False
    assert 1 <= decision.retry_after_ms <= 2_000


@pytest.mark.asyncio
async def test_a_stamp_more_than_one_interval_ahead_is_corrupt(
    redis_client,
) -> None:
    seconds, micros = await redis_client.time()
    now_ms = int(seconds) * 1000 + int(micros) // 1000
    await redis_client.set(budget_key(), str(now_ms + 6_000))  # 5s beyond a 1s window

    decision = await reserve_slot(_settings(), min_interval_ms=1_000, client=redis_client)

    assert decision.allowed is False
    assert decision.corrupt is True
    assert decision.retry_after_ms <= DEFAULT_MIN_INTERVAL_MS


@pytest.mark.asyncio
async def test_an_absurd_future_stamp_never_becomes_an_enormous_retry(
    redis_client,
) -> None:
    await redis_client.set(budget_key(), "9999999999999999")

    decision = await reserve_slot(_settings(), min_interval_ms=1_000, client=redis_client)

    assert decision.allowed is False
    assert decision.corrupt is True
    assert decision.retry_after_ms <= DEFAULT_MIN_INTERVAL_MS


@pytest.mark.asyncio
async def test_a_caller_clamps_an_oversized_value() -> None:
    """Defence in depth: a stale deployed script must not bypass the bound."""

    class Oversized:
        async def eval(self, *_args):
            return "9999999999999999"

    decision = await reserve_slot(_settings(), min_interval_ms=2_000, client=Oversized())

    assert decision.allowed is False
    assert decision.retry_after_ms <= 4_000
