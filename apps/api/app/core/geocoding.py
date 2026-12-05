"""Geocoding policy and the shared outbound-request gate.

## Why this module exists

Place search and reverse geocoding call a third-party service. The default
provider — the public OpenStreetMap Nominatim instance — has a hard usage
policy: **no autocomplete**, and at most **one request per second** for an
application. That budget belongs to the application, not to an endpoint or a
process, so it cannot be enforced by a per-process timer.

ClutchD can answer geocoding from two places:

  1. the Next.js server (`/api/geocode`) — the canonical path the browser uses;
  2. this FastAPI service (`/api/v1/geocode`), for deployments that route
     `/api/*` straight to the API.

Both processes consult the **same lease file** in ``GEOCODER_GATE_DIR`` (the
compose file mounts one volume into both containers), and both use the **same
bucket name**, so search and reverse share a single second-by-second budget.
The TypeScript twin of this rule is ``apps/web/src/lib/geocoder-gate.ts``; the
file format is deliberately tiny so the two implementations can share it:

    <dir>/geocoder-<sha1(bucket)[:16]>.stamp   last permitted request (epoch ms)
    <dir>/geocoder-<sha1(bucket)[:16]>.lock    held while reserving a slot

## Guarantees and honest limits

- Enforced **across processes** sharing a POSIX filesystem; the winner writes
  its own stamp while holding an ``O_EXCL`` lock, so two simultaneous callers
  cannot both be told "go".
- Not distributed consensus. On a filesystem without ``O_EXCL`` semantics, or
  across hosts with unsynchronised clocks, it degrades to approximately one per
  second. A caller that cannot reserve a slot is **refused**, which is the safe
  direction.
- Only the application that *can* call upstream needs to run this: when a tier
  has no ``GEOCODER_*_UPSTREAM``, it does not serve geocoding and never takes a
  slot.
- Requested queries and coordinates are never logged. Only counts and
  decisions are.

## Where the data goes

The browser talks to ClutchD. ClutchD forwards the place query, or the
coordinates of a reverse lookup, to the configured provider. A same-origin
proxy removes the third party from the browser; it does **not** anonymise the
request or remove the external processing. See ``docs/CUSTOMER-APP.md``.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx

from app.core.config import Settings

logger = logging.getLogger("clutchd.geocoding")

#: One bucket for both directions: the provider meters the application, not the
#: endpoint, so search and reverse must not each get their own slot.
UPSTREAM_BUCKET = "upstream"

DEFAULT_MIN_INTERVAL_MS = 1_000
LOCK_STALE_SECONDS = 2.0
LOCK_WAIT_SECONDS = 0.3
MAX_QUERY_LENGTH = 120
MAX_RESULTS = 4


@dataclass(frozen=True)
class GateDecision:
    """The outcome of asking for an outbound slot."""

    allowed: bool
    retry_after_ms: int = 0
    degraded: bool = False


def _bucket_name(bucket: str) -> str:
    digest = hashlib.sha1(bucket.encode("utf-8")).hexdigest()[:16]
    return f"geocoder-{digest}"


def _reserve_sync(directory: Path, base: str, interval: int) -> GateDecision:
    """The lease logic. Synchronous so it can run off the event loop.

    The files are tiny and local (a shared volume), but a lock wait is a sleep:
    doing either on the event loop would stall every other request in the
    worker for the duration of the wait.
    """

    stamp = directory / f"{base}.stamp"
    lock = directory / f"{base}.lock"

    try:
        directory.mkdir(parents=True, exist_ok=True)
    except OSError:
        return GateDecision(allowed=False, retry_after_ms=interval, degraded=True)

    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    fd: int | None = None
    while fd is None:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            # A writer died mid-reservation; reclaim its lock so a crash cannot
            # wedge the gate permanently. `missing_ok` covers the race where the
            # lock vanishes between the stat and the unlink.
            try:
                stale = time.time() - lock.stat().st_mtime > LOCK_STALE_SECONDS
            except OSError:
                continue  # lock vanished: retry immediately
            if stale:
                lock.unlink(missing_ok=True)
                continue
            if time.monotonic() > deadline:
                return GateDecision(allowed=False, retry_after_ms=interval)
            time.sleep(0.025)
        except OSError:
            return GateDecision(allowed=False, retry_after_ms=interval, degraded=True)

    try:
        os.write(fd, str(os.getpid()).encode("utf-8"))
    except OSError:
        return GateDecision(allowed=False, retry_after_ms=interval, degraded=True)
    finally:
        os.close(fd)

    try:
        try:
            last = int(stamp.read_text(encoding="utf-8").strip() or "0")
        except (OSError, ValueError):
            # No usable stamp: this is the first request, which is always fine.
            last = 0
        now_ms = int(time.time() * 1000)
        elapsed = now_ms - last if last else interval
        if elapsed < interval:
            return GateDecision(allowed=False, retry_after_ms=interval - elapsed)

        # Write through a temp file and replace, so a reader never sees a
        # half-written timestamp and refuses traffic for the wrong reason.
        tmp = directory / f"{base}.{uuid4().hex}.tmp"
        try:
            tmp.write_text(str(now_ms), encoding="utf-8")
            os.replace(tmp, stamp)
        except OSError:
            tmp.unlink(missing_ok=True)
            return GateDecision(allowed=False, retry_after_ms=interval, degraded=True)
        return GateDecision(allowed=True)
    finally:
        with contextlib.suppress(OSError):  # best-effort cleanup
            lock.unlink(missing_ok=True)


async def reserve_upstream_slot(
    directory: Path,
    *,
    min_interval_ms: int = DEFAULT_MIN_INTERVAL_MS,
    bucket: str = UPSTREAM_BUCKET,
) -> GateDecision:
    """Reserve one outbound request slot, or report when the next one may start.

    Fails closed: any error reading or writing the lease refuses the request
    instead of silently removing the limit.
    """

    interval = max(DEFAULT_MIN_INTERVAL_MS, int(min_interval_ms))
    return await asyncio.to_thread(_reserve_sync, directory, _bucket_name(bucket), interval)


def contact_user_agent(settings: Settings) -> tuple[str, bool]:
    """Return the outbound User-Agent and whether a real contact is configured.

    The provider requires a UA that identifies the application and a way to
    reach its operator. There is deliberately **no** default contact value: an
    invented address would look compliant while pointing at nobody, which is
    worse than being visibly unconfigured.
    """

    explicit = settings.geocoder_user_agent.strip()
    if explicit:
        return explicit, True
    contact = settings.geocoder_contact_url.strip()
    if contact:
        return f"ClutchD/2.0 (customer map geocoding; +{contact})", True
    return "ClutchD/2.0 (customer map geocoding; contact not configured)", False


def search_upstream(settings: Settings) -> str:
    """The configured search endpoint, or "" when this tier does not geocode."""
    return settings.geocoder_upstream.strip().rstrip("/")


def reverse_upstream(settings: Settings) -> str:
    return settings.geocoder_reverse_upstream.strip().rstrip("/")


def parse_service_area(raw: str) -> tuple[float, float, float, float]:
    """Parse ``minLat,maxLat,minLon,maxLon``; falls back to a tight default."""
    default = (10.7, 11.4, 76.5, 77.4)
    try:
        parts = [float(part) for part in raw.split(",")]
    except ValueError:
        return default
    if len(parts) != 4:
        return default
    return parts[0], parts[1], parts[2], parts[3]


class _Cache:
    """A small TTL + size-bounded cache, per process.

    The cache is an optimisation, never the safety mechanism: a miss costs one
    gate slot, and the gate is what protects the provider.
    """

    def __init__(self, ttl_seconds: int, limit: int = 200) -> None:
        self._ttl = ttl_seconds
        self._limit = limit
        self._items: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        hit = self._items.get(key)
        if hit is None:
            return None
        stored_at, value = hit
        if self._ttl <= 0 or time.time() - stored_at >= self._ttl:
            self._items.pop(key, None)
            return None
        # Refresh recency so a hot query is the last to be evicted.
        self._items.pop(key, None)
        self._items[key] = hit
        return value

    def put(self, key: str, value: Any) -> None:
        if len(self._items) >= self._limit:
            oldest = next(iter(self._items), None)
            if oldest is not None:
                self._items.pop(oldest, None)
        self._items[key] = (time.time(), value)

    def clear(self) -> None:
        self._items.clear()


class GeocodingService:
    """Search and reverse lookups under one shared rate budget."""

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self._settings = settings
        self._client = client
        self._search_cache = _Cache(settings.geocoder_cache_ttl_seconds)
        self._reverse_cache = _Cache(settings.geocoder_cache_ttl_seconds)

    def clear_cache(self) -> None:
        self._search_cache.clear()
        self._reverse_cache.clear()

    async def _fetch(self, url: str, params: dict[str, str], user_agent: str) -> Any:
        if self._client is not None:
            response = await self._client.get(
                url, params=params, headers={"User-Agent": user_agent}
            )
            response.raise_for_status()
            return response.json()
        timeout = httpx.Timeout(self._settings.geocoder_timeout_seconds)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            response = await client.get(
                url, params=params, headers={"User-Agent": user_agent}
            )
            response.raise_for_status()
            return response.json()

    async def _reserve(self) -> GateDecision:
        return await reserve_upstream_slot(
            self._settings.geocoder_gate_dir,
            min_interval_ms=self._settings.geocoder_min_interval_ms,
            bucket=UPSTREAM_BUCKET,
        )

    async def search(self, query: str) -> dict[str, Any]:
        """A complete, explicitly submitted place query.

        A query shorter than two characters is a keystroke, not a search, and is
        refused before it can become a request: the provider forbids
        autocomplete and ClutchD must not be used as one.
        """

        raw = query.strip()
        if len(raw) < 2:
            return {"results": [], "tooShort": True}
        text = raw[:MAX_QUERY_LENGTH]
        cache_key = text.lower()

        cached = self._search_cache.get(cache_key)
        if cached is not None:
            return cached

        upstream = search_upstream(self._settings)
        if not upstream:
            return {"results": [], "notConfigured": True, "degraded": True}

        user_agent, configured = contact_user_agent(self._settings)
        if not configured:
            # Not a compliant client without a real contact value, so we do not
            # call at all. The map keeps working on local matches.
            return {"results": [], "notConfigured": True, "degraded": True}

        slot = await self._reserve()
        if not slot.allowed:
            return {
                "results": [],
                "limited": True,
                "retryAfterMs": slot.retry_after_ms,
                "degraded": slot.degraded,
            }

        try:
            rows = await self._fetch(
                upstream,
                {
                    "q": text,
                    "format": "jsonv2",
                    "limit": str(MAX_RESULTS),
                    "accept-language": "en",
                },
                user_agent,
            )
        except Exception:
            # A degraded provider is an answer, not an exception: the customer
            # can still pick a pin and the local provider list still works.
            logger.warning("geocoder search degraded", extra={"path": "/api/v1/geocode"})
            return {"results": [], "degraded": True}

        results: list[dict[str, Any]] = []
        for row in rows if isinstance(rows, list) else []:
            try:
                label = str(row.get("display_name") or "")
                lat = float(row["lat"])
                lon = float(row["lon"])
            except (KeyError, TypeError, ValueError):
                continue
            if label:
                results.append({"label": label, "lat": lat, "lon": lon})

        body: dict[str, Any] = {"results": results}
        self._search_cache.put(cache_key, body)
        return body

    async def reverse(self, lat: float, lon: float) -> dict[str, Any]:
        """Coordinates → an address, gated by the same budget as search."""

        min_lat, max_lat, min_lon, max_lon = parse_service_area(
            self._settings.geocoder_service_area
        )
        if not (min_lat <= lat <= max_lat and min_lon <= lon <= max_lon):
            return {"address": None, "outOfArea": True}

        cache_key = f"{lat:.4f},{lon:.4f}"
        cached = self._reverse_cache.get(cache_key)
        if cached is not None:
            return cached

        upstream = reverse_upstream(self._settings)
        if not upstream:
            return {"address": None, "notConfigured": True, "degraded": True}

        user_agent, configured = contact_user_agent(self._settings)
        if not configured:
            return {"address": None, "notConfigured": True, "degraded": True}

        slot = await self._reserve()
        if not slot.allowed:
            return {
                "address": None,
                "limited": True,
                "retryAfterMs": slot.retry_after_ms,
                "degraded": slot.degraded,
            }

        try:
            place = await self._fetch(
                upstream,
                {
                    "lat": str(lat),
                    "lon": str(lon),
                    "format": "jsonv2",
                    "zoom": "18",
                    "accept-language": "en",
                },
                user_agent,
            )
        except Exception:
            logger.warning("geocoder reverse degraded", extra={"path": "/api/v1/geocode"})
            return {"address": None, "degraded": True}

        parts = place.get("address") if isinstance(place, dict) else None
        parts = parts if isinstance(parts, dict) else {}
        label = ", ".join(
            part
            for part in (
                parts.get("road") or parts.get("pedestrian") or parts.get("neighbourhood"),
                parts.get("suburb") or parts.get("residential") or parts.get("village"),
                parts.get("city") or parts.get("town") or parts.get("county"),
            )
            if part
        )
        display = label or (place.get("display_name") if isinstance(place, dict) else "") or ""
        address = display[:160] or None
        body: dict[str, Any] = {"address": address}
        self._reverse_cache.put(cache_key, body)
        return body


_service: GeocodingService | None = None


def get_geocoding_service(settings: Settings | None = None) -> GeocodingService:
    """Process-wide service (its cache is per process, like the web tier's)."""
    global _service
    if _service is None:
        from app.core.config import get_settings

        _service = GeocodingService(settings or get_settings())
    return _service
