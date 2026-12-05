"""The application-wide geocoder budget (Redis, shared with the web tier).

## The rule

The default provider (the public OpenStreetMap Nominatim instance) allows at
most **one request per second for the whole application**, and search and
reverse lookups share that one budget. ClutchD can answer geocoding from two
tiers — the Next.js server (``/api/geocode``) and FastAPI (``/api/v1/geocode``)
— and each tier can run several workers.

## Why Redis and not a lock file

A previous implementation used a lease *file* in a shared volume: create it
with ``O_EXCL``, stamp it, delete it in a ``finally``. Its stale-lock recovery
was not atomic — a waiter could observe an expired lease, a fresh owner could
create the same path, and the waiter's unconditional ``unlink`` then removed
*the new owner's* lock, letting two processes into the critical section. Final
cleanup had the same flaw, and an unreadable timestamp was read as "first use".

Redis closes that whole class of bug with one atomic script, embedded verbatim
in :data:`BUDGET_SCRIPT` (the canonical copy is ``scripts/geocoder-budget.lua``).
It accepts only a missing key or a plain non-negative integer stamp: NaN,
infinity, negative timestamps and every other malformed value fail closed.

There is **no lease to own and nothing to release**, so:

- exactly one caller can be granted a slot inside the window, across processes,
  containers, languages and hosts;
- no caller can ever delete or release another caller's reservation;
- expiry is data (the stored timestamp), not a lock that must be reclaimed;
- the clock is Redis's, not the caller's, so host clock skew buys nothing;
- a corrupted value is reported (``CORRUPT``) and the request is refused — it
  is never interpreted as "first use".

``apps/web/src/lib/geocoder-budget.ts`` embeds the identical script and uses the
same key, which is what makes the budget application-wide rather than
per-tier. ``scripts/geocoder-budget.lua`` is the shared copy the cross-language
test reads, and a test asserts all three are byte-identical.

## Failing closed

Every failure — no Redis URL configured, connection error, timeout, unusable
value — returns ``allowed=False``. A genuine rate refusal becomes ``429``; an
unavailable or corrupt budget becomes ``503``, because an infrastructure
failure must not be shown as a one-second wait. Either way the provider is not
called. A budget that cannot be consulted must never quietly stop limiting.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from dataclasses import dataclass

from app.core.config import Settings

logger = logging.getLogger("clutchd.geocoding.budget")

DEFAULT_MIN_INTERVAL_MS = 1_000

#: One bucket for both directions: the provider meters the application, not the
#: endpoint. Identical constant in the web tier.
UPSTREAM_BUCKET = "upstream"

KEY_PREFIX = "clutchd:geocoder:budget:"

#: Must stay byte-identical to the copy in
#: ``apps/web/src/lib/geocoder-budget.ts`` and ``scripts/geocoder-budget.lua``.
BUDGET_SCRIPT = """-- Canonical copy of the geocoder-budget script.
--
-- The Python (`apps/api/app/core/geocoder_budget.py`) and TypeScript
-- (`apps/web/src/lib/geocoder-budget.ts`) modules embed this exact text,
-- including the single trailing newline, and tests in both tiers compare the
-- three byte-for-byte. Keep the trailing newline.
--
-- Only a missing key is first use. Any present value must be a plain,
-- non-negative integer stamp; NaN, infinity, negative timestamps, decimals,
-- exponents, signs, whitespace and other malformed text fail closed.
--
-- A stamp more than one configured interval ahead of Redis's own clock is
-- treated as corrupt. It is structurally numeric but cannot be a real grant,
-- and accepting it would turn a bad value into an arbitrarily long retry.
-- A stamp within that one-interval window is tolerated for modest clock skew
-- and yields a bounded wait (at most twice the interval).
local last = redis.call('GET', KEYS[1])
if last then
  if not string.match(last, '^%d+$') or #last > 16 then
    return redis.error_reply('CORRUPT')
  end
  local stamp = tonumber(last)
  if not stamp or stamp ~= stamp or stamp == math.huge or stamp == -math.huge then
    return redis.error_reply('CORRUPT')
  end
  local interval = tonumber(ARGV[1])
  if not interval or interval < 1 then
    return redis.error_reply('CORRUPT')
  end
  local clock = redis.call('TIME')
  local now = (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000)
  if stamp - now > interval then
    return redis.error_reply('CORRUPT')
  end
  if (now - stamp) < interval then
    local wait = stamp + interval - now
    if wait < 1 then wait = 1 end
    return wait
  end
  redis.call('SET', KEYS[1], now)
  return 0
end
local clock = redis.call('TIME')
redis.call('SET', KEYS[1], (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000))
return 0
"""

BUDGET_CONNECT_TIMEOUT_SECONDS = 1.0
BUDGET_COMMAND_TIMEOUT_SECONDS = 1.0


@dataclass(frozen=True)
class BudgetDecision:
    """The outcome of asking for an outbound slot."""

    allowed: bool
    retry_after_ms: int = 0
    degraded: bool = False
    corrupt: bool = False


def budget_key(bucket: str = UPSTREAM_BUCKET) -> str:
    return f"{KEY_PREFIX}{bucket}"


def policy_interval(raw: object) -> int:
    """Clamp the configured interval to the policy floor.

    ``GEOCODER_MIN_INTERVAL_MS`` cannot be used to go under the provider's
    policy: a value below 1000 is treated as 1000 in both tiers.
    """

    try:
        value = int(float(str(raw)))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return DEFAULT_MIN_INTERVAL_MS
    if value < DEFAULT_MIN_INTERVAL_MS:
        return DEFAULT_MIN_INTERVAL_MS
    return value


def budget_url(settings: Settings) -> str:
    """The shared budget's connection string.

    ``GEOCODER_REDIS_URL`` wins so geocoding can point at a separate Redis; the
    default is the application's own ``REDIS_URL``, which compose supplies to
    both tiers. ``memory://`` is slowapi's "no server" sentinel and is treated
    as unconfigured here: a per-process store is exactly the bug this replaces.
    """

    candidate = (settings.geocoder_redis_url or "").strip()
    if not candidate:
        candidate = (settings.redis_url or "").strip()
    if candidate in {"", "memory://", "memory:"}:
        return ""
    return candidate


def _redis_client(url: str):
    import redis.asyncio as redis_asyncio

    return redis_asyncio.from_url(
        url,
        socket_connect_timeout=BUDGET_CONNECT_TIMEOUT_SECONDS,
        socket_timeout=BUDGET_COMMAND_TIMEOUT_SECONDS,
        retry_on_timeout=False,
        decode_responses=True,
    )


def _report_degraded(*, corrupt: bool) -> None:
    """Emit one structured, location-free event for operators.

    The event is a fixed code and a coarse reason only: no query, coordinate,
    key value or exception text reaches the log.
    """
    logger.warning(
        "geocoder_budget_degraded",
        extra={
            "event": "geocoder_budget_degraded",
            "reason": "corrupt" if corrupt else "unavailable",
            "path": "/api/v1/geocode",
        },
    )


async def reserve_slot(
    settings: Settings,
    *,
    min_interval_ms: int | None = None,
    bucket: str = UPSTREAM_BUCKET,
    client: object | None = None,
) -> BudgetDecision:
    """Ask for one outbound slot. Never raises.

    ``client`` is a test seam: any object with an async ``eval(script, numkeys,
    *keys_and_args)`` (a ``redis.asyncio.Redis``, or a stand-in) will do.
    """

    interval = policy_interval(
        settings.geocoder_min_interval_ms if min_interval_ms is None else min_interval_ms
    )
    key = budget_key(bucket)

    owned = client is None
    try:
        if owned:
            url = budget_url(settings)
            if not url:
                # No shared budget configured. Refusing is the only safe answer:
                # falling back to a local timer is the bug being replaced.
                return BudgetDecision(allowed=False, retry_after_ms=interval, degraded=True)
            client = _redis_client(url)

        raw = await asyncio.wait_for(
            client.eval(BUDGET_SCRIPT, 1, key, str(interval)),  # type: ignore[attr-defined]
            timeout=BUDGET_COMMAND_TIMEOUT_SECONDS,
        )
        value = int(str(raw))
        if value < 0:
            _report_degraded(corrupt=False)
            return BudgetDecision(allowed=False, retry_after_ms=interval, degraded=True)
        if value == 0:
            return BudgetDecision(allowed=True)
        # The script already rejects an implausible future stamp, but clamp here
        # too: a stale deployed script or a hostile Redis must not turn a
        # refusal into an enormous Retry-After. A skewed-but-valid stamp can
        # wait at most two intervals (one future window plus one interval).
        return BudgetDecision(
            allowed=False, retry_after_ms=max(1, min(value, interval * 2))
        )
    except TimeoutError:
        _report_degraded(corrupt=False)
        return BudgetDecision(allowed=False, retry_after_ms=interval, degraded=True)
    except Exception as error:  # noqa: BLE001 - every failure must fail closed
        corrupt = "CORRUPT" in str(error).upper()
        _report_degraded(corrupt=corrupt)
        return BudgetDecision(
            allowed=False, retry_after_ms=interval, degraded=True, corrupt=corrupt
        )
    finally:
        if owned and client is not None:
            closer = getattr(client, "aclose", None) or getattr(client, "close", None)
            if closer is not None:
                with contextlib.suppress(Exception):  # best-effort cleanup
                    await closer()
