from __future__ import annotations

import pytest

from app.domain.geo import bounding_box, haversine_m


def test_haversine_coimbatore_to_chennai_is_about_425_km() -> None:
    distance = haversine_m(11.0168, 76.9558, 13.0827, 80.2707)
    assert 420_000 < distance < 440_000


def test_haversine_zero_distance() -> None:
    assert haversine_m(11.0168, 76.9558, 11.0168, 76.9558) == pytest.approx(0.0)


def test_bounding_box_contains_center_and_orders_bounds() -> None:
    min_lat, max_lat, min_lon, max_lon = bounding_box(11.0168, 76.9558, 5)
    assert min_lat < 11.0168 < max_lat
    assert min_lon < 76.9558 < max_lon


def test_bounding_box_rejects_non_positive_radius() -> None:
    with pytest.raises(ValueError):
        bounding_box(0, 0, 0)
