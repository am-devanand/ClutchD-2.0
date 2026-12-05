"""Both tiers, one budget.

The finding this fixes is not "the script is wrong" — it is "the two tiers can
each spend their own second". A unit test in either language cannot show that,
so this test starts **real Node and real Python processes** that contend for the
same Redis key at the same moment, and asserts that a single slot is granted.

It runs the shared `scripts/geocoder-budget.lua` verbatim from both sides, which
is also what the production code embeds (asserted byte-for-byte elsewhere).

    redis-server --port 6399 --save "" --appendonly no
    GEOCODER_TEST_REDIS_URL=redis://127.0.0.1:6399/0 \
        pytest tests/test_geocoder_budget_cross_language.py
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
import pytest_asyncio
import redis.asyncio as redis_asyncio

REDIS_URL = os.environ.get("GEOCODER_TEST_REDIS_URL", "redis://127.0.0.1:6399/0")
ROOT = Path(__file__).resolve().parents[3]
LUA = (ROOT / "scripts" / "geocoder-budget.lua").read_text(encoding="utf-8")
KEY = "clutchd:geocoder:budget:upstream"
NODE = shutil.which("node")

#: How many workers per language race for the single slot.
WORKERS = 8

#: Each worker starts at the same wall-clock instant, so the claims genuinely
#: overlap instead of being serialised by process startup.
#: Configuration travels in the environment: `node -e` and `node file.js`
#: disagree about which argv index holds the first argument, and a misread argv
#: here would silently test the wrong thing.
NODE_WORKER = textwrap.dedent(
    """
    const { createClient } = require("redis");
    const { readFileSync } = require("node:fs");

    const { BUDGET_URL: url, BUDGET_KEY: key, BUDGET_LUA: luaPath, BUDGET_START: startAt } =
      process.env;
    const script = readFileSync(luaPath, "utf8");

    (async () => {
      const client = createClient({ url });
      client.on("error", () => undefined);
      await client.connect();
      // Spin until the shared start instant, then fire.
      while (Date.now() < Number(startAt)) {}
      const value = await client.eval(script, { keys: [key], arguments: ["2000"] });
      process.stdout.write(String(value));
      await client.quit();
    })().catch((error) => {
      process.stdout.write("ERR:" + error.message.split("\\n")[0]);
      process.exit(0);
    });
    """
)

PYTHON_WORKER = textwrap.dedent(
    """
    import sys, time
    import asyncio
    import redis.asyncio as redis_asyncio

    env = __import__("os").environ
    url, key, lua_path, start_at = (
        env["BUDGET_URL"], env["BUDGET_KEY"], env["BUDGET_LUA"], env["BUDGET_START"],
    )
    script = open(lua_path, encoding="utf-8").read()

    async def main():
        client = redis_asyncio.from_url(url, decode_responses=True)
        while time.time() < float(start_at):
            pass
        value = await client.eval(script, 1, key, "2000")
        await client.aclose()
        sys.stdout.write(str(value))

    asyncio.run(main())
    """
)


@pytest_asyncio.fixture
async def redis_client(redis_guard):
    client = redis_asyncio.from_url(
        REDIS_URL, socket_connect_timeout=1, socket_timeout=5, decode_responses=True
    )
    # `redis_guard` already failed (CI) or skipped (local) when no server was
    # reachable, so a failure here is a real error rather than a quiet pass.
    await client.ping()
    await client.delete(KEY)
    try:
        yield client
    finally:
        try:
            await client.delete(KEY)
        finally:
            await client.aclose()


def _worker_env(start) -> dict[str, str]:
    return {
        **os.environ,
        "BUDGET_URL": REDIS_URL,
        "BUDGET_KEY": KEY,
        "BUDGET_LUA": str(ROOT / "scripts" / "geocoder-budget.lua"),
        "BUDGET_START": str(start),
    }


def _spawn_python(start_at: float) -> subprocess.Popen:
    return subprocess.Popen(
        [sys.executable, "-c", PYTHON_WORKER],
        env=_worker_env(start_at),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def _spawn_node(start_at_ms: float) -> subprocess.Popen:
    # The worker resolves `redis` from the repo root, where npm ci installs it.
    return subprocess.Popen(
        [NODE, "-e", NODE_WORKER],
        cwd=ROOT,
        env=_worker_env(start_at_ms),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def _collect(processes: list[subprocess.Popen]) -> tuple[list[float], list[str]]:
    granted: list[float] = []
    errors: list[str] = []
    for process in processes:
        out, err = process.communicate(timeout=60)
        out = out.strip()
        if out.startswith("ERR"):
            errors.append(out)
            continue
        if not out:
            errors.append(f"worker produced no verdict: {err.strip()[:200]}")
            continue
        value = float(out)
        if value == 0:
            granted.append(value)
    return granted, errors


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_simultaneous_node_and_python_claims_grant_exactly_one(redis_client) -> None:
    """Eight Node workers and eight Python workers, one second, one winner."""

    import time

    start_at = time.time() + 0.75  # everyone is connected and spinning by then
    start_at_ms = start_at * 1000

    processes = [_spawn_node(start_at_ms) for _ in range(WORKERS)]
    processes += [_spawn_python(start_at) for _ in range(WORKERS)]

    granted, errors = _collect(processes)

    assert errors == [], f"a worker failed to reach Redis: {errors}"
    assert len(granted) == 1, (
        f"{len(granted)} slots granted to {len(processes)} simultaneous callers; "
        "the budget is not application-wide"
    )


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.asyncio
async def test_a_second_round_inside_the_window_is_refused_by_both_tiers(
    redis_client,
) -> None:
    import asyncio
    import time

    start_at = time.time() + 0.5
    processes = [_spawn_node(start_at * 1000), _spawn_python(start_at)]
    granted, errors = _collect(processes)
    assert errors == []
    assert len(granted) == 1

    # Immediately afterwards, both tiers must be told to wait — the winner's
    # claim is visible to the other language, not just to itself.
    from app.core.config import Settings
    from app.core.geocoder_budget import reserve_slot

    settings = Settings(
        app_env="test",
        database_url="sqlite+aiosqlite:///./.pytest.db",
        jwt_secret="test-secret-" + "x" * 48,
        payment_gateway="fake",
        geocoder_redis_url=REDIS_URL,
    )
    decision = await asyncio.wait_for(reserve_slot(settings, min_interval_ms=2_000), timeout=10)
    assert decision.allowed is False
    assert decision.retry_after_ms > 0


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.asyncio
async def test_node_then_python_grants_are_spaced_by_the_interval(redis_client) -> None:
    """Sequential grants from the two tiers are never closer than the interval.

    The contention test above proves one winner under a simultaneous burst; it
    says nothing about spacing in time. This starts a Node grant, then a Python
    claim immediately afterwards, and shows the Python claim is refused until
    the Node window has actually expired.
    """

    import asyncio
    import time

    interval_ms = 2_000
    first_at = time.time() + 1.0

    node = _spawn_node(first_at * 1000)
    python = _spawn_python(first_at + 0.5)
    node_out, node_err = node.communicate(timeout=60)
    py_out, py_err = python.communicate(timeout=60)

    assert node_out.strip() == "0", f"node grant failed: {node_out!r} {node_err!r}"
    retry = float(py_out.strip())
    assert retry > 0, f"python was not refused inside the window: {py_out!r} {py_err!r}"

    await asyncio.sleep(retry / 1000 + 0.05)

    third = _spawn_python(time.time())
    third_out, third_err = third.communicate(timeout=60)
    assert third_out.strip() == "0", (
        f"python was not granted after the interval: {third_out!r} {third_err!r}"
    )
    assert time.time() - first_at >= interval_ms / 1000 - 0.1, (
        "a grant landed before the previous window expired"
    )
