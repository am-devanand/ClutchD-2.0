from __future__ import annotations

from datetime import datetime

import pytest

from app.core.config import get_settings
from app.domain import pricing
from app.domain.pricing import (
    CancellationContext,
    PricingPolicy,
    build_quote,
    cancellation_fee_due,
    is_night_rate,
)

DAY = datetime(2026, 3, 10, 14, 0, tzinfo=pricing.IST)
NIGHT = datetime(2026, 3, 10, 21, 30, tzinfo=pricing.IST)


def test_day_quote_uses_paise_and_18_percent_gst() -> None:
    quote = build_quote(service_paise=100_000, distance_m=1_234, service_at=DAY)
    assert quote.distance_km == 1.23
    assert quote.distance_rate_paise_per_km == 100
    assert quote.distance_fee_paise == 123
    assert quote.convenience_fee_paise == 4_000
    assert quote.cancellation_fee_paise == 0
    assert quote.subtotal_paise == 104_123
    assert quote.gst_paise == 18_742
    assert quote.total_paise == 122_865
    assert quote.is_night is False


def test_night_quote_doubles_distance_rate() -> None:
    quote = build_quote(service_paise=100_000, distance_m=1_234, service_at=NIGHT)
    assert quote.is_night is True
    assert quote.distance_rate_paise_per_km == 200
    assert quote.distance_fee_paise == 246
    assert quote.subtotal_paise == 104_246
    assert quote.total_paise == 123_010


@pytest.mark.parametrize(
    ("hour", "minute", "expected"),
    [(19, 59, False), (20, 0, True), (23, 59, True), (5, 59, True), (6, 0, False)],
)
def test_night_boundaries(hour: int, minute: int, expected: bool) -> None:
    when = datetime(2026, 3, 10, hour, minute, tzinfo=pricing.IST)
    assert is_night_rate(when) is expected


def test_naive_timestamp_is_treated_as_utc() -> None:
    # 21:00 UTC == 02:30 IST the next day -> night.
    assert is_night_rate(datetime(2026, 3, 10, 21, 0)) is True


def test_cancellation_fee_only_for_late_customer_cancellation() -> None:
    late_customer = CancellationContext(
        cancelled_by="customer", provider_assigned=True, hours_notice=1.0
    )
    assert cancellation_fee_due(late_customer) is True

    early_customer = CancellationContext(
        cancelled_by="customer", provider_assigned=True, hours_notice=2.0
    )
    assert cancellation_fee_due(early_customer) is False

    unassigned = CancellationContext(
        cancelled_by="customer", provider_assigned=False, hours_notice=0.1
    )
    assert cancellation_fee_due(unassigned) is False

    provider = CancellationContext(
        cancelled_by="provider", provider_assigned=True, hours_notice=0.1
    )
    assert cancellation_fee_due(provider) is False
    assert cancellation_fee_due(None) is False


def test_cancellation_fee_is_added_once_when_due() -> None:
    context = CancellationContext(
        cancelled_by="customer", provider_assigned=True, hours_notice=0.5
    )
    quote = build_quote(
        service_paise=50_000, distance_m=0, service_at=DAY, cancellation=context
    )
    assert quote.cancellation_fee_applied is True
    assert quote.cancellation_fee_paise == 3_000
    # 50,000 + 4,000 + 3,000 = 57,000; GST 18% = 10,260.
    assert quote.subtotal_paise == 57_000
    assert quote.gst_paise == 10_260
    assert quote.total_paise == 67_260


def test_successful_job_never_carries_a_cancellation_fee() -> None:
    quote = build_quote(service_paise=80_000, distance_m=3_000, service_at=DAY)
    assert quote.cancellation_fee_paise == 0
    assert quote.cancellation_fee_applied is False


def test_distance_rounding_is_half_up() -> None:
    # 1.005 km must round to 1.01, not banker's 1.00.
    quote = build_quote(service_paise=0, distance_m=1_005, service_at=DAY)
    assert quote.distance_km == 1.01
    assert quote.distance_fee_paise == 101


def test_invalid_distance_is_rejected() -> None:
    with pytest.raises(pricing.PricingError):
        build_quote(service_paise=0, distance_m=-1, service_at=DAY)
    with pytest.raises(pricing.PricingError):
        build_quote(service_paise=0, distance_m=float("nan"), service_at=DAY)


def test_negative_service_amount_is_rejected() -> None:
    with pytest.raises(ValueError):
        build_quote(service_paise=-100, distance_m=0, service_at=DAY)


def test_policy_defaults_match_application_settings() -> None:
    settings = get_settings()
    policy = PricingPolicy()
    assert policy.convenience_fee_paise == settings.convenience_fee_paise
    assert policy.cancellation_fee_paise == settings.cancellation_fee_paise
    assert policy.cancellation_window_hours == settings.cancellation_window_hours
    assert (
        policy.day_distance_rate_paise_per_km
        == settings.day_distance_rate_paise_per_km
    )
    assert (
        policy.night_distance_rate_paise_per_km
        == settings.night_distance_rate_paise_per_km
    )
    assert policy.night_starts_ist_hour == settings.night_starts_ist_hour
    assert policy.night_ends_ist_hour == settings.night_ends_ist_hour
    assert policy.gst_rate_bp == settings.gst_rate_bp
