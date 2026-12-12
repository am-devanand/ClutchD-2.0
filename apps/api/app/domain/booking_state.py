"""Booking status machine with per-actor permissions.

V1 exposed ``PATCH /jobs/{id}/status`` and let a customer set *any* status,
including ``completed``, without paying (see docs/V1-ISSUES-AND-SECURITY.md,
issues S-1/S-2). V2 defines the allowed graph and the actors permitted to
traverse each edge in one place.

Actors
------
``customer``  the booking owner
``provider``  the assigned mechanic / virtual garage / physical garage
``system``    payment capture, expiry worker, background jobs
``admin``     support override (MFA-gated, always audited)
"""

from __future__ import annotations

from typing import Literal, get_args

from app.domain.taxonomy import load_taxonomy

Actor = Literal["customer", "provider", "system", "admin"]
Status = Literal[
    "searching",
    "assigned",
    "en_route",
    "in_progress",
    "payment_pending",
    "completed",
    "cancelled",
    "expired",
]

ACTORS: frozenset[str] = frozenset(get_args(Actor))
terminal_statuses: frozenset[str] = frozenset({"completed", "cancelled", "expired"})

# current -> target -> actors allowed to perform the transition.
TRANSITIONS: dict[str, dict[str, frozenset[str]]] = {
    "searching": {
        "assigned": frozenset({"system"}),
        "cancelled": frozenset({"customer", "admin"}),
        "expired": frozenset({"system", "admin"}),
    },
    "assigned": {
        "en_route": frozenset({"provider"}),
        "cancelled": frozenset({"customer", "provider", "admin"}),
    },
    "en_route": {
        "in_progress": frozenset({"provider"}),
        "cancelled": frozenset({"customer", "provider", "admin"}),
    },
    "in_progress": {
        # The provider finalises the invoice, which moves the booking to
        # payment_pending. The edge alone is not sufficient: the service layer
        # also requires a persisted, positive, internally consistent invoice
        # (``services/bookings.py::has_payable_invoice``), so the generic
        # status endpoint cannot skip finalisation. Only payment capture (or
        # an admin correction) can mark it completed.
        "payment_pending": frozenset({"provider"}),
        "cancelled": frozenset({"provider", "admin"}),
    },
    "payment_pending": {
        "completed": frozenset({"system", "admin"}),
        "cancelled": frozenset({"admin"}),
    },
    "completed": {},
    "cancelled": {},
    "expired": {},
}


class InvalidTransitionError(ValueError):
    def __init__(self, current: str, target: str, actor: str | None = None):
        self.current = current
        self.target = target
        self.actor = actor
        detail = f"Cannot transition from {current!r} to {target!r}"
        if actor is not None:
            detail += f" as {actor!r}"
        super().__init__(detail)


def _validate_taxonomy() -> None:
    statuses = {item["id"] for item in load_taxonomy()["booking_statuses"]}
    if statuses != set(TRANSITIONS):
        missing = statuses.symmetric_difference(TRANSITIONS)
        raise RuntimeError(f"booking_state is out of sync with taxonomy: {sorted(missing)}")


_validate_taxonomy()


def is_terminal(status: str) -> bool:
    return status in terminal_statuses


def can_transition(current: str, target: str, actor: str) -> bool:
    if actor not in ACTORS:
        raise ValueError(f"unknown actor: {actor!r}")
    if current not in TRANSITIONS or target not in TRANSITIONS:
        return False
    return actor in TRANSITIONS[current].get(target, frozenset())


def assert_transition(current: str, target: str, actor: str) -> None:
    if not can_transition(current, target, actor):
        raise InvalidTransitionError(current, target, actor)


def allowed_targets(current: str, actor: str) -> list[str]:
    if actor not in ACTORS:
        raise ValueError(f"unknown actor: {actor!r}")
    return sorted(
        target
        for target, actors in TRANSITIONS.get(current, {}).items()
        if actor in actors
    )


def requires_audit(current: str, target: str, actor: str) -> bool:
    """Admin overrides are always audited; other transitions only when they
    cancel a committed booking."""
    if actor == "admin":
        return True
    return target == "cancelled" and current not in {"searching", "cancelled"}
