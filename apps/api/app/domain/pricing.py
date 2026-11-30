"""Pure pricing engine for a completed booking.

V1 calculated the invoice inline in ``job_service.finalize_job_price`` with
floats and added a flat ₹30 cancellation fee to *every* invoice (see
docs/V1-ISSUES-AND-SECURITY.md, issue P-1). V2 keeps the same public numbers
but makes the rules explicit, integer-based and testable:

* money is paise, never float rupees;
* the cancellation fee is charged only for a qualifying customer cancellation;
* night distance rate is decided from the IST clock of the service time.

The module is deliberately free of FastAPI/SQLAlchemy imports so it can be
unit-tested without a database or settings object.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal

from app.domain.money import percentage_bp, require_paise

IST = timezone(timedelta(hours=5, minutes=30), name="IST")

# Defaults mirror Settings.* in app/core/config.py. A test asserts parity so
# the two cannot silently drift.
DEFAULT_CONVENIENCE_FEE_PAISE = 4_000
DEFAULT_CANCELLATION_FEE_PAISE = 3_000
DEFAULT_CANCELLATION_WINDOW_HOURS = 2.0
DEFAULT_DAY_DISTANCE_RATE_PAISE_PER_KM = 100
DEFAULT_NIGHT_DISTANCE_RATE_PAISE_PER_KM = 200
DEFAULT_NIGHT_STARTS_IST_HOUR = 20
DEFAULT_NIGHT_ENDS_IST_HOUR = 6
DEFAULT_GST_RATE_BP = 1_800

CANCELLED_BY = frozenset({"customer", "provider", "system", "admin"})


class PricingError(ValueError):
    pass


@dataclass(frozen=True)
class PricingPolicy:
    convenience_fee_paise: int = DEFAULT_CONVENIENCE_FEE_PAISE
    cancellation_fee_paise: int = DEFAULT_CANCELLATION_FEE_PAISE
    cancellation_window_hours: float = DEFAULT_CANCELLATION_WINDOW_HOURS
    day_distance_rate_paise_per_km: int = DEFAULT_DAY_DISTANCE_RATE_PAISE_PER_KM
    night_distance_rate_paise_per_km: int = DEFAULT_NIGHT_DISTANCE_RATE_PAISE_PER_KM
    night_starts_ist_hour: int = DEFAULT_NIGHT_STARTS_IST_HOUR
    night_ends_ist_hour: int = DEFAULT_NIGHT_ENDS_IST_HOUR
    gst_rate_bp: int = DEFAULT_GST_RATE_BP

    def __post_init__(self) -> None:
        for name in (
            "convenience_fee_paise",
            "cancellation_fee_paise",
            "day_distance_rate_paise_per_km",
            "night_distance_rate_paise_per_km",
            "gst_rate_bp",
        ):
            require_paise(getattr(self, name), field=name)
        if self.cancellation_window_hours < 0:
            raise PricingError("cancellation_window_hours must not be negative")
        if not 0 <= self.night_starts_ist_hour <= 23:
            raise PricingError("night_starts_ist_hour must be 0..23")
        if not 0 <= self.night_ends_ist_hour <= 23:
            raise PricingError("night_ends_ist_hour must be 0..23")


@dataclass(frozen=True)
class CancellationContext:
    """Facts needed to decide whether a cancellation fee is due."""

    cancelled_by: str
    provider_assigned: bool
    hours_notice: float

    def __post_init__(self) -> None:
        if self.cancelled_by not in CANCELLED_BY:
            raise PricingError(f"unknown cancelled_by value: {self.cancelled_by!r}")
        if self.hours_notice < 0:
            raise PricingError("hours_notice must not be negative")


@dataclass(frozen=True)
class Quote:
    currency: str
    service_paise: int
    distance_m: float
    distance_km: float
    distance_rate_paise_per_km: int
    distance_fee_paise: int
    convenience_fee_paise: int
    cancellation_fee_paise: int
    subtotal_paise: int
    gst_rate_bp: int
    gst_paise: int
    total_paise: int
    is_night: bool
    cancellation_fee_applied: bool

    def as_dict(self) -> dict[str, object]:
        return asdict(self)


def _as_ist(when: datetime) -> datetime:
    if when.tzinfo is None:
        # Naive timestamps are treated as UTC; every caller in the API uses
        # timezone-aware values, this is a defensive default.
        when = when.replace(tzinfo=UTC)
    return when.astimezone(IST)


def is_night_rate(when: datetime, policy: PricingPolicy = PricingPolicy()) -> bool:
    """True between 20:00 inclusive and 06:00 exclusive, IST."""
    hour = _as_ist(when).hour
    start = policy.night_starts_ist_hour
    end = policy.night_ends_ist_hour
    if start == end:
        return False
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def distance_km_rounded(distance_m: float) -> Decimal:
    if not math.isfinite(distance_m) or distance_m < 0:
        raise PricingError("distance_m must be a finite, non-negative number")
    return (Decimal(str(distance_m)) / Decimal(1_000)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def cancellation_fee_due(
    context: CancellationContext | None,
    policy: PricingPolicy = PricingPolicy(),
) -> bool:
    """Charge only when the *customer* cancels after a provider committed.

    V1 charged the fee unconditionally, including on successful jobs. Provider
    or system cancellations are always free for the customer.
    """
    if context is None:
        return False
    return (
        context.cancelled_by == "customer"
        and context.provider_assigned
        and context.hours_notice < policy.cancellation_window_hours
    )


def build_quote(
    *,
    service_paise: int,
    distance_m: float,
    service_at: datetime,
    cancellation: CancellationContext | None = None,
    policy: PricingPolicy = PricingPolicy(),
    currency: str = "INR",
    apply_convenience_fee: bool = True,
) -> Quote:
    """Build the invoice breakdown for a finished service.

    ``service_paise`` is the provider-entered labour/parts amount; platform
    fees, distance and GST are added here and never accepted from a client.
    """
    require_paise(service_paise, field="service_paise")

    distance_km = distance_km_rounded(distance_m)
    night = is_night_rate(service_at, policy)
    rate = (
        policy.night_distance_rate_paise_per_km
        if night
        else policy.day_distance_rate_paise_per_km
    )
    distance_fee = int(
        (distance_km * rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    )

    cancellation_applied = cancellation_fee_due(cancellation, policy)
    cancellation_fee = (
        policy.cancellation_fee_paise if cancellation_applied else 0
    )
    convenience_fee = policy.convenience_fee_paise if apply_convenience_fee else 0

    subtotal = (
        service_paise + convenience_fee + cancellation_fee + distance_fee
    )
    gst = percentage_bp(subtotal, policy.gst_rate_bp)

    return Quote(
        currency=currency,
        service_paise=service_paise,
        distance_m=float(distance_m),
        distance_km=float(distance_km),
        distance_rate_paise_per_km=rate,
        distance_fee_paise=distance_fee,
        convenience_fee_paise=convenience_fee,
        cancellation_fee_paise=cancellation_fee,
        subtotal_paise=subtotal,
        gst_rate_bp=policy.gst_rate_bp,
        gst_paise=gst,
        total_paise=subtotal + gst,
        is_night=night,
        cancellation_fee_applied=cancellation_applied,
    )
