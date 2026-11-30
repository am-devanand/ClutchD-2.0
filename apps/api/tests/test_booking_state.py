from __future__ import annotations

import pytest

from app.domain import booking_state
from app.domain.booking_state import (
    InvalidTransitionError,
    allowed_targets,
    assert_transition,
    can_transition,
    is_terminal,
    requires_audit,
)
from app.domain.taxonomy import load_taxonomy


def test_customer_cannot_complete_or_self_assign() -> None:
    assert can_transition("searching", "assigned", "customer") is False
    assert can_transition("payment_pending", "completed", "customer") is False
    assert can_transition("in_progress", "completed", "customer") is False


def test_customer_can_cancel_before_work_starts() -> None:
    assert can_transition("searching", "cancelled", "customer") is True
    assert can_transition("assigned", "cancelled", "customer") is True
    assert can_transition("en_route", "cancelled", "customer") is True
    # Once work has started only the provider/admin may stop it.
    assert can_transition("in_progress", "cancelled", "customer") is False


def test_provider_drives_execution_states() -> None:
    assert can_transition("assigned", "en_route", "provider") is True
    assert can_transition("en_route", "in_progress", "provider") is True
    assert can_transition("in_progress", "payment_pending", "provider") is True
    assert can_transition("payment_pending", "completed", "provider") is False


def test_payment_capture_is_the_only_completion_path() -> None:
    assert can_transition("payment_pending", "completed", "system") is True
    assert can_transition("payment_pending", "completed", "admin") is True
    assert can_transition("searching", "assigned", "system") is True


def test_terminal_states_have_no_exits() -> None:
    for status in ("completed", "cancelled", "expired"):
        assert is_terminal(status) is True
        for actor in booking_state.ACTORS:
            assert allowed_targets(status, actor) == []
        assert can_transition(status, "searching", "admin") is False


def test_unknown_actor_and_status_are_rejected() -> None:
    with pytest.raises(ValueError):
        can_transition("searching", "assigned", "mechanic")
    assert can_transition("searching", "nonsense", "admin") is False


def test_assert_transition_raises_with_context() -> None:
    with pytest.raises(InvalidTransitionError) as excinfo:
        assert_transition("payment_pending", "completed", "customer")
    assert excinfo.value.current == "payment_pending"
    assert excinfo.value.target == "completed"
    assert excinfo.value.actor == "customer"


def test_allowed_targets_are_sorted() -> None:
    assert allowed_targets("searching", "admin") == ["cancelled", "expired"]


def test_admin_overrides_are_audited() -> None:
    assert requires_audit("searching", "assigned", "admin") is True
    assert requires_audit("assigned", "cancelled", "customer") is True
    assert requires_audit("searching", "cancelled", "customer") is False
    assert requires_audit("assigned", "en_route", "provider") is False


def test_matrix_matches_taxonomy_statuses() -> None:
    statuses = {item["id"] for item in load_taxonomy()["booking_statuses"]}
    assert statuses == set(booking_state.TRANSITIONS)
