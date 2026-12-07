"""Geospatial helpers used by dispatch and provider discovery."""

from __future__ import annotations

import math

EARTH_RADIUS_M = 6_371_000.0


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres. Pure; used by the SQLite fallback and tests."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, a)))


def is_within_service_area(
    lat: float,
    lon: float,
    area: tuple[float, float, float, float],
) -> bool:
    """True when a coordinate falls inside an inclusive bounding box.

    ``area`` is ``(min_lat, max_lat, min_lon, max_lon)``. The app and the API
    share this check so an out-of-city pin is rejected identically on both
    sides rather than only in one presentation layer.
    """
    min_lat, max_lat, min_lon, max_lon = area
    return min_lat <= lat <= max_lat and min_lon <= lon <= max_lon


DEFAULT_SERVICE_AREA = (10.7, 11.4, 76.5, 77.4)


def parse_service_area(raw: str | None) -> tuple[float, float, float, float]:
    """Parse ``minLat,maxLat,minLon,maxLon``; fail closed to the launch city.

    The API and the app use the same default so a malformed setting can never
    silently widen the market to the whole planet.
    """
    if not raw:
        return DEFAULT_SERVICE_AREA
    try:
        parts = [float(part) for part in raw.split(",")]
    except ValueError:
        return DEFAULT_SERVICE_AREA
    if len(parts) != 4:
        return DEFAULT_SERVICE_AREA
    return parts[0], parts[1], parts[2], parts[3]


def bounding_box(
    lat: float, lon: float, radius_km: float
) -> tuple[float, float, float, float]:
    """Return (min_lat, max_lat, min_lon, max_lon) for a cheap pre-filter.

    The box is intentionally conservative (it may include points slightly
    outside the radius); callers must still apply haversine/ST_DWithin.
    """
    if radius_km <= 0:
        raise ValueError("radius_km must be positive")
    lat_delta = radius_km / 111.32
    cos_lat = max(math.cos(math.radians(lat)), 0.01)
    lon_delta = radius_km / (111.32 * cos_lat)
    return (lat - lat_delta, lat + lat_delta, lon - lon_delta, lon + lon_delta)
