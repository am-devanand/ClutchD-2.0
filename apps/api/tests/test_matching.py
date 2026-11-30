from __future__ import annotations

import pytest

from app.domain.matching import (
    GARAGE_AVAILABILITY_BONUS,
    MECHANIC_AVAILABILITY_BONUS,
    Candidate,
    rank_candidates,
    score,
)

ORIGIN = (11.0168, 76.9558)


def _at(metres: float) -> tuple[float, float]:
    # ~111.32 m per 0.001 degree latitude is close enough for ranking tests.
    return (ORIGIN[0] + metres / 111_320, ORIGIN[1])


def _candidate(candidate_id: str, metres: float, **kwargs: object) -> Candidate[str]:
    lat, lon = _at(metres)
    return Candidate(id=candidate_id, lat=lat, lon=lon, **kwargs)


def test_score_matches_v1_weights() -> None:
    assert score(0, 3.0) == pytest.approx(5.96)
    assert score(2_000, 4.5) == pytest.approx(7.4)
    assert score(2_000, 4.5, MECHANIC_AVAILABILITY_BONUS) == pytest.approx(7.9)
    assert score(2_000, None) == pytest.approx(4.4)


def test_ranking_orders_by_score_then_distance_then_id() -> None:
    candidates = [
        _candidate("b", 500, rating=4.0),
        _candidate("a", 500, rating=4.0),
    ]
    ranked = rank_candidates(
        candidates,
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
    )
    assert [item.candidate.id for item in ranked] == ["a", "b"]

    ranked = rank_candidates(
        [_candidate("y", 2_000, rating=4.0), _candidate("z", 100, rating=4.0)],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
    )
    assert [item.candidate.id for item in ranked] == ["z", "y"]


def test_radius_and_eligibility_filters() -> None:
    near = _candidate("near", 300, rating=4.5, tags=("tires",))
    far = _candidate("far", 10_000, rating=5.0, tags=("tires",))
    busy = _candidate("busy", 100, rating=5.0, tags=("tires",), available=False)
    unverified = _candidate(
        "unverified", 100, rating=5.0, tags=("tires",), verified=False
    )
    penalized = _candidate(
        "penalized", 100, rating=5.0, tags=("tires",), penalized=True
    )
    wrong_tag = _candidate("wrong", 100, rating=5.0, tags=("ac",))

    ranked = rank_candidates(
        [near, far, busy, unverified, penalized, wrong_tag],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        issue_tag="flat_tire",
    )
    assert [item.candidate.id for item in ranked] == ["near"]


@pytest.mark.parametrize("issue_tag", ["flat_tire", "tires"])
def test_issue_tag_and_expertise_are_both_accepted(issue_tag: str) -> None:
    candidate = _candidate("m", 100, rating=4.0, tags=("tires",))
    ranked = rank_candidates(
        [candidate],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        issue_tag=issue_tag,
    )
    assert len(ranked) == 1


def test_unknown_or_other_tag_does_not_filter() -> None:
    candidate = _candidate("m", 100, rating=4.0, tags=("ac",))
    for issue_tag in ("other", "does-not-exist"):
        ranked = rank_candidates(
            [candidate],
            origin_lat=ORIGIN[0],
            origin_lon=ORIGIN[1],
            radius_m=5_000,
            issue_tag=issue_tag,
        )
        assert len(ranked) == 1


def test_limit_is_applied_after_sorting() -> None:
    candidates = [
        _candidate(str(index), 100 + index * 10, rating=4.0) for index in range(10)
    ]
    ranked = rank_candidates(
        candidates,
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        limit=3,
    )
    assert [item.candidate.id for item in ranked] == ["0", "1", "2"]


def test_garage_bonus_default_is_exposed_for_callers() -> None:
    assert GARAGE_AVAILABILITY_BONUS == 0.3
    assert MECHANIC_AVAILABILITY_BONUS == 0.5


def test_invalid_arguments() -> None:
    with pytest.raises(ValueError):
        score(-1, 4.0)
    with pytest.raises(ValueError):
        rank_candidates([], origin_lat=0, origin_lon=0, radius_m=0)
