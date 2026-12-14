"""Provider ranking for discovery and dispatch.

V1 kept this formula inside SQL/rows in ``app/services/matching.py``:

    score = rating * 2 - max(km, 0.05) * 0.8 + availability_bonus

Scores were then sorted by score only, which produced non-deterministic order
for ties (the two query paths could even disagree). V2 keeps the same weights
for behavioural parity but applies them in pure Python with an explicit
tie-break: score desc, distance asc, then candidate id lexicographically.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Generic, TypeVar

from app.domain.geo import haversine_m
from app.domain.taxonomy import dispatch_expertise

ID = TypeVar("ID", str, int)

MECHANIC_AVAILABILITY_BONUS = 0.5
GARAGE_AVAILABILITY_BONUS = 0.3
DEFAULT_RATING = 3.0
MIN_DISTANCE_KM = 0.05
RATING_WEIGHT = 2.0
DISTANCE_PENALTY_PER_KM = 0.8


@dataclass(frozen=True)
class Candidate(Generic[ID]):
    id: ID
    lat: float
    lon: float
    rating: float | None = None
    # Expertise (mechanic) or service ids (garage); used for filtering.
    tags: frozenset[str] | tuple[str, ...] = ()
    available: bool = True
    verified: bool = True
    penalized: bool = False
    # Per-candidate bonus (mechanics 0.5, garages 0.3 in V1).
    availability_bonus: float = 0.0


@dataclass(frozen=True)
class Ranked(Generic[ID]):
    candidate: Candidate[ID]
    distance_m: float
    score: float


def score(distance_m: float, rating: float | None, availability_bonus: float = 0.0) -> float:
    """V1 score parity, with the 50 m floor to avoid divide-by-zero emphasis."""
    if distance_m < 0:
        raise ValueError("distance_m must not be negative")
    distance_km = max(distance_m / 1_000.0, MIN_DISTANCE_KM)
    return (
        (rating if rating is not None else DEFAULT_RATING) * RATING_WEIGHT
        - distance_km * DISTANCE_PENALTY_PER_KM
        + availability_bonus
    )


def _eligible(candidate: Candidate, expertise: str | None) -> bool:
    if not candidate.available or not candidate.verified or candidate.penalized:
        return False
    return expertise is None or expertise in candidate.tags


def rank_candidates(
    candidates: Iterable[Candidate[ID]],
    *,
    origin_lat: float,
    origin_lon: float,
    radius_m: float,
    limit: int = 20,
    issue_tag: str | None = None,
    service_id: str | None = None,
    availability_bonus: float = 0.0,
) -> list[Ranked[ID]]:
    """Filter by eligibility/radius, score and order providers deterministically.

    ``issue_tag`` accepts either an issue id (``flat_tire``) or an expertise id
    (``tires``) — V1's double-mapping bug is covered by
    ``taxonomy.issue_tag_to_expertise``.

    ``service_id`` is used only when the issue tag yields no expertise, so a
    service-only booking filters by the canonical service expertise instead of
    matching every provider. ``taxonomy.dispatch_expertise`` owns that rule and
    raises for an unknown or unmapped service (fail closed).
    """
    if radius_m <= 0:
        raise ValueError("radius_m must be positive")
    if limit < 0:
        raise ValueError("limit must not be negative")

    expertise = dispatch_expertise(issue_tag, service_id)
    ranked: list[Ranked[ID]] = []
    for candidate in candidates:
        if not _eligible(candidate, expertise):
            continue
        distance_m = haversine_m(origin_lat, origin_lon, candidate.lat, candidate.lon)
        if distance_m > radius_m:
            continue
        ranked.append(
            Ranked(
                candidate=candidate,
                distance_m=distance_m,
                score=score(
                    distance_m,
                    candidate.rating,
                    availability_bonus + candidate.availability_bonus,
                ),
            )
        )

    ranked.sort(
        key=lambda item: (
            -item.score,
            item.distance_m,
            str(item.candidate.id),
        )
    )
    return ranked[:limit]
