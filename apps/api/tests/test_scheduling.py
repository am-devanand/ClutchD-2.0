"""Unit tests for the pure offer-scheduling policy.

These do not touch the database: the policy is arithmetic over aware UTC
instants, and proving it here makes the API and sweep behaviour in
``test_booking_scheduling.py`` easier to trust.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import pytest

from app.domain import scheduling

TTL = 15
WINDOW = timedelta(minutes=TTL)
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


def test_acceptance_window_is_the_offer_ttl() -> None:
    assert scheduling.acceptance_window(TTL) == WINDOW


def test_minimum_lead_is_two_acceptance_windows() -> None:
    assert scheduling.minimum_scheduling_lead(TTL) == WINDOW * 2


def test_immediate_offer_expires_one_ttl_after_creation() -> None:
    assert scheduling.offer_expires_at(
        created_at=NOW, scheduled_at=None, offer_ttl_minutes=TTL
    ) == NOW + WINDOW


def test_scheduled_offer_expires_one_ttl_before_the_slot() -> None:
    slot = NOW + timedelta(days=3)
    assert scheduling.offer_expires_at(
        created_at=NOW, scheduled_at=slot, offer_ttl_minutes=TTL
    ) == slot - WINDOW


def test_scheduled_expiry_does_not_depend_on_creation_time() -> None:
    slot = NOW + timedelta(days=3)
    early = scheduling.offer_expires_at(
        created_at=NOW, scheduled_at=slot, offer_ttl_minutes=TTL
    )
    late = scheduling.offer_expires_at(
        created_at=NOW + timedelta(hours=6),
        scheduled_at=slot,
        offer_ttl_minutes=TTL,
    )
    assert early == late == slot - WINDOW


def test_a_non_utc_offset_is_the_same_instant() -> None:
    ist = timezone(timedelta(hours=5, minutes=30))
    slot_ist = (NOW + timedelta(days=1)).astimezone(ist)
    expires = scheduling.offer_expires_at(
        created_at=NOW, scheduled_at=slot_ist, offer_ttl_minutes=TTL
    )
    assert expires == slot_ist.astimezone(UTC) - WINDOW
    assert expires.tzinfo is UTC


def test_immediate_booking_window_is_always_closed() -> None:
    # An immediate booking has no future slot; its offer rows govern expiry.
    assert scheduling.acceptance_window_closed(
        None, now=NOW, offer_ttl_minutes=TTL
    )


def test_scheduled_window_is_open_before_the_cutoff() -> None:
    slot = NOW + timedelta(days=1)
    assert not scheduling.acceptance_window_closed(
        slot,
        now=slot - WINDOW - timedelta(seconds=1),
        offer_ttl_minutes=TTL,
    )


def test_scheduled_window_is_closed_at_the_cutoff() -> None:
    slot = NOW + timedelta(days=1)
    cutoff = slot - WINDOW
    assert scheduling.acceptance_window_closed(
        slot, now=cutoff, offer_ttl_minutes=TTL
    )
    assert scheduling.acceptance_window_closed(
        slot, now=cutoff + timedelta(seconds=1), offer_ttl_minutes=TTL
    )


@pytest.mark.parametrize(
    "call",
    [
        lambda: scheduling.offer_expires_at(
            created_at=datetime(2026, 12, 7, 12, 0),
            scheduled_at=None,
            offer_ttl_minutes=TTL,
        ),
        lambda: scheduling.offer_expires_at(
            created_at=NOW,
            scheduled_at=datetime(2026, 12, 8, 9, 0),
            offer_ttl_minutes=TTL,
        ),
        lambda: scheduling.acceptance_window_closed(
            datetime(2026, 12, 8, 9, 0),
            now=NOW,
            offer_ttl_minutes=TTL,
        ),
        lambda: scheduling.acceptance_window_closed(
            NOW + timedelta(days=1),
            now=datetime(2026, 12, 7, 12, 0),
            offer_ttl_minutes=TTL,
        ),
    ],
)
def test_naive_datetimes_are_rejected(call) -> None:
    with pytest.raises(ValueError):
        call()
