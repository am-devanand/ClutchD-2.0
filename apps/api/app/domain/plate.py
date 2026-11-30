"""Indian number-plate helpers, ported from V1's plateFormatter.js.

Canonical machine form: ``TN38AB1234``. Display form: ``TN-38-AB-1234``.
The web client formats progressively while typing; the API stores the
canonical value and validates it before persisting.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_NON_ALNUM = re.compile(r"[^a-zA-Z0-9]")
_STATE = re.compile(r"^[A-Z]{2}$")
_DISTRICT = re.compile(r"^(\d{1,2})")
_SERIES = re.compile(r"^([A-Z]{1,3})")


@dataclass(frozen=True)
class PlateParts:
    state: str
    district: str
    series: str
    number: str


def normalize_plate(raw: str | None) -> str:
    return _NON_ALNUM.sub("", raw or "").upper()


def parse_plate(raw: str | None) -> PlateParts | None:
    cleaned = normalize_plate(raw)
    if not 5 <= len(cleaned) <= 12:
        return None

    state = cleaned[:2]
    if not _STATE.match(state):
        return None

    rest = cleaned[2:]
    district_match = _DISTRICT.match(rest)
    if not district_match:
        return None
    district = district_match.group(1)
    rest = rest[len(district):]

    series_match = _SERIES.match(rest)
    if not series_match:
        return None
    series = series_match.group(1)
    rest = rest[len(series):]

    if not 1 <= len(rest) <= 4 or not rest.isdigit():
        return None
    return PlateParts(state=state, district=district, series=series, number=rest)


def is_valid_indian_plate(raw: str | None) -> bool:
    return parse_plate(raw) is not None


def canonical_plate(raw: str | None) -> str:
    cleaned = normalize_plate(raw)
    parts = parse_plate(cleaned)
    if parts is None:
        return cleaned
    return f"{parts.state}{parts.district}{parts.series}{parts.number}"


def format_indian_plate(raw: str | None) -> str:
    if not raw:
        return ""
    parts = parse_plate(raw)
    if parts is None:
        return raw
    return f"{parts.state}-{parts.district}-{parts.series}-{parts.number}"
