"""Integer money helpers for INR paise."""

from __future__ import annotations

from decimal import Decimal

PAISE_PER_RUPEE = 100


class MoneyError(ValueError):
    pass


def require_paise(value: int, *, field: str = "amount") -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise MoneyError(f"{field} must be an integer number of paise")
    if value < 0:
        raise MoneyError(f"{field} must not be negative")
    return value


def percentage_bp(amount_paise: int, rate_bp: int) -> int:
    """Apply a basis-point rate with half-up rounding (18% = 1800 bp)."""
    require_paise(amount_paise)
    if not isinstance(rate_bp, int) or rate_bp < 0:
        raise MoneyError("rate_bp must be a non-negative integer")
    return (amount_paise * rate_bp + 5_000) // 10_000


def rupees_to_paise(rupees: Decimal | int | float | str) -> int:
    value = Decimal(str(rupees))
    if value < 0:
        raise MoneyError("rupees must not be negative")
    quantised = (value * PAISE_PER_RUPEE).quantize(Decimal("1"))
    return int(quantised)


def paise_to_rupees(paise: int) -> Decimal:
    require_paise(paise)
    return (Decimal(paise) / PAISE_PER_RUPEE).quantize(Decimal("0.01"))


def format_inr(paise: int, *, with_paise: bool = False) -> str:
    """Human-readable INR for invoices/notifications (not for API transport)."""
    require_paise(paise)
    amount = Decimal(paise) / PAISE_PER_RUPEE
    pattern = "0.00" if with_paise else "0"
    return f"₹{amount.quantize(Decimal(pattern)):,}"
