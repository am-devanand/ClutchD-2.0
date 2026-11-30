from __future__ import annotations

import pytest

from app.domain.plate import (
    canonical_plate,
    format_indian_plate,
    is_valid_indian_plate,
    normalize_plate,
    parse_plate,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("tn38ab1234", "TN38AB1234"),
        ("TN-38-AB-1234", "TN38AB1234"),
        ("tn 38 ab 1234", "TN38AB1234"),
        (None, ""),
    ],
)
def test_normalize_and_canonical(raw: str | None, expected: str) -> None:
    assert normalize_plate(raw) == expected
    assert canonical_plate(raw) == expected


def test_format_display() -> None:
    assert format_indian_plate("tn38ab1234") == "TN-38-AB-1234"
    assert format_indian_plate("not a plate") == "not a plate"
    assert format_indian_plate(None) == ""


def test_parse_parts() -> None:
    parts = parse_plate("KA01Z9999")
    assert parts is not None
    assert (parts.state, parts.district, parts.series, parts.number) == (
        "KA",
        "01",
        "Z",
        "9999",
    )


@pytest.mark.parametrize(
    "raw", ["", "A", "T38AB1234", "TN38AB", "TN38AB12345", "TN38AB12X4"]
)
def test_invalid_plates(raw: str) -> None:
    assert is_valid_indian_plate(raw) is False
    assert parse_plate(raw) is None
