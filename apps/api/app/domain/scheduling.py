"""Offer acceptance scheduling policy.

One setting drives both the immediate-booking acceptance window and the
minimum notice for a scheduled booking: ``offer_ttl_minutes``. Keeping the
policy in one pure module means the dispatcher, the expiry sweep and the
server-side validation cannot drift apart.

All callers pass timezone-aware datetimes. The policy is expressed in UTC
instants; a ``scheduled_at`` is an instant, not a wall-clock slot.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta


def _utc(value: datetime) -> datetime:
    """Normalise an aware instant to UTC; refuse a naive one.

    Callers pass ``as_utc(...)`` for values that may have lost ``tzinfo`` on a
    SQLite round-trip, so a naive value here would mean a bug, not a local-time
    slot.
    """
    if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
        raise ValueError("scheduling calculations require timezone-aware datetimes")
    return value.astimezone(UTC)


def acceptance_window(offer_ttl_minutes: int) -> timedelta:
    """The time a provider has to accept an offer."""
    return timedelta(minutes=offer_ttl_minutes)


def minimum_scheduling_lead(offer_ttl_minutes: int) -> timedelta:
    """Advance notice a scheduled booking must give.

    A scheduled offer is created immediately but must stay actionable for a
    complete acceptance window *and* expire one window before ``scheduled_at``.
    That needs two windows of lead time:

        now + 2 × TTL  ≤  scheduled_at
        creation ────── TTL ────── expiry ── TTL ── scheduled_at
    """
    return acceptance_window(offer_ttl_minutes) * 2


def offer_expires_at(
    *,
    created_at: datetime,
    scheduled_at: datetime | None,
    offer_ttl_minutes: int,
) -> datetime:
    """When an offer from this booking should stop being actionable.

    Immediate bookings keep the existing ``created_at + TTL`` behaviour. A
    scheduled booking expires one TTL before its scheduled instant so providers
    can accept until the configured cutoff, no matter how far ahead the
    customer booked.
    """
    window = acceptance_window(offer_ttl_minutes)
    if scheduled_at is None:
        return _utc(created_at) + window
    return _utc(scheduled_at) - window


def acceptance_window_closed(
    scheduled_at: datetime | None,
    *,
    now: datetime,
    offer_ttl_minutes: int,
) -> bool:
    """Whether it is too late for a scheduled booking to be accepted.

    Immediate bookings have no future slot, so their window is governed by the
    offer rows alone and this always returns ``True``. A scheduled booking is
    only expired once its cutoff (``scheduled_at - TTL``) has passed, even if a
    stale or missing offer row would otherwise make the sweep close it early.
    """
    if scheduled_at is None:
        return True
    return _utc(scheduled_at) - acceptance_window(offer_ttl_minutes) <= _utc(now)


def dispatch_window_open(
    scheduled_at: datetime | None,
    *,
    now: datetime,
    offer_ttl_minutes: int,
) -> bool:
    """Whether a still-searching booking may be dispatched to providers.

    Immediate bookings can be re-dispatched while they are searching; their
    offers, not the slot, govern expiry. A scheduled booking may be dispatched
    only before its cutoff, so a re-dispatch cannot create offers that already
    start out expired.
    """
    if scheduled_at is None:
        return True
    return not acceptance_window_closed(
        scheduled_at, now=now, offer_ttl_minutes=offer_ttl_minutes
    )
