"""Geocoding endpoints.

The browser's canonical geocoder is the web tier's same-origin ``/api/geocode``.
This router exposes the identical behaviour at ``/api/v1/geocode`` for a
deployment that routes ``/api/*`` to the API instead. Both tiers share one
outbound budget (``app/core/geocoding.py``), so neither can exceed the
provider's policy by being called at the same time as the other.

Nothing here logs a query or a coordinate.
"""

from __future__ import annotations

from fastapi import APIRouter, Query, Response

from app.core.geocoding import get_geocoding_service

router = APIRouter(prefix="/geocode", tags=["geocode"])

#: A limited answer carries the same shape a normal one does, so the client
#: shows a calm "try again in a moment" instead of an error page.
_LIMITED_HEADERS = {"cache-control": "no-store"}

#: An unavailable budget is an infrastructure failure. It is deliberately not
#: a 429: the customer must not be told that waiting a second will fix it.
_UNAVAILABLE_HEADERS = {"cache-control": "no-store"}


def _limited(response: Response, payload: dict, retry_after_ms: int) -> dict:
    seconds = max(1, -(-retry_after_ms // 1000))
    response.status_code = 429
    response.headers["retry-after"] = str(seconds)
    for key, value in _LIMITED_HEADERS.items():
        response.headers[key] = value
    return payload


def _unavailable(response: Response, payload: dict) -> dict:
    response.status_code = 503
    for key, value in _UNAVAILABLE_HEADERS.items():
        response.headers[key] = value
    return payload


@router.get("")
async def geocode(
    response: Response,
    q: str | None = Query(default=None, max_length=200),
    lat: float | None = Query(default=None, ge=-90, le=90),
    lon: float | None = Query(default=None, ge=-180, le=180),
) -> dict:
    """Search by ``q``, or reverse-geocode ``lat``/``lon``.

    The response is always a JSON envelope, never an exception: ``degraded``,
    ``notConfigured``, ``outOfArea``, ``tooShort``, ``limited`` and
    ``unavailable`` are all ordinary outcomes the map knows how to render.
    ``limited`` is a genuine rate refusal (429); ``unavailable`` is a failed or
    corrupt shared budget and is answered as 503, never as a short wait.
    """

    service = get_geocoding_service()

    if lat is not None and lon is not None:
        result = await service.reverse(lat, lon)
        if result.get("unavailable"):
            return _unavailable(response, result)
        if result.get("limited"):
            return _limited(response, result, int(result.get("retryAfterMs", 1_000)))
        response.headers["cache-control"] = "private, max-age=60"
        return result

    result = await service.search(q or "")
    if result.get("unavailable"):
        return _unavailable(response, result)
    if result.get("limited"):
        return _limited(response, result, int(result.get("retryAfterMs", 1_000)))
    response.headers["cache-control"] = "private, max-age=60"
    return result
