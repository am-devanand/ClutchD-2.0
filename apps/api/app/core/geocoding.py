"""Geocoding policy, built on the shared Redis budget.

## Why this module exists

Place search and reverse geocoding call a third-party service. The default
provider — the public OpenStreetMap Nominatim instance — has a hard usage
policy: **no autocomplete**, and at most **one request per second** for an
application. That budget belongs to the application, not to an endpoint or a
process, so it cannot be enforced by a per-process timer.

ClutchD can answer geocoding from two places:

  1. the Next.js server (``/api/geocode``) — the canonical path the browser
     uses;
  2. this FastAPI service (``/api/v1/geocode``), for deployments that route
     ``/api/*`` straight to the API.

Both tiers claim the **same Redis key with the same atomic Lua script**
(``app/core/geocoder_budget.py`` and, on the web side,
``apps/web/src/lib/geocoder-budget.ts``), and both use the **same bucket**, so
search and reverse share one second-by-second budget application-wide. See
``geocoder_budget`` for why a lock file could not provide that guarantee.

## Guarantees and honest limits

- Exactly one reservation can be granted inside the window, across processes,
  containers, languages and hosts: Redis executes the claim atomically.
- There is no lease to own and nothing to release, so no caller can ever delete
  or release another caller's reservation.
- A corrupted stored value is reported and refused; it is never read as
  "first use".
- Every failure (no URL, connection error, timeout) **fails closed**: the
  request is refused, not allowed without a limit.
- Only a tier that *can* call upstream needs a budget: when a tier has no
  ``GEOCODER_*_UPSTREAM``, it does not serve geocoding and never takes a slot.
- Requested queries and coordinates are never logged. Only counts and
  decisions are.

## Where the data goes

The browser talks to ClutchD. ClutchD forwards the place query, or the
coordinates of a reverse lookup, to the configured provider. A same-origin
proxy removes the third party from the browser; it does **not** anonymise the
request or remove the external processing. See ``docs/CUSTOMER-APP.md``.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.core.config import Settings
from app.core.geocoder_budget import (
    UPSTREAM_BUCKET,
    BudgetDecision,
    reserve_slot,
)

logger = logging.getLogger("clutchd.geocoding")

DEFAULT_MIN_INTERVAL_MS = 1_000
MAX_QUERY_LENGTH = 120
MAX_RESULTS = 4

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

    async def _reserve(self) -> BudgetDecision:
        return await reserve_slot(
            self._settings,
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
            if slot.degraded:
                # An unreachable or corrupt budget is an infrastructure
                # failure, not a one-second rate limit. It must be answered as
                # unavailable so the customer is not told to retry in a moment.
                return {"results": [], "unavailable": True, "degraded": True}
            return {
                "results": [],
                "limited": True,
                "retryAfterMs": slot.retry_after_ms,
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
            if slot.degraded:
                # Same distinction as search: the shared budget being
                # unavailable is not a short rate-limit wait.
                return {"address": None, "unavailable": True, "degraded": True}
            return {
                "address": None,
                "limited": True,
                "retryAfterMs": slot.retry_after_ms,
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
