from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.domain.plate import canonical_plate, is_valid_indian_plate

Locale = Literal["en", "ta"]
ProviderKind = Literal["mechanic", "virtual_garage", "physical_garage"]
CANCEL_REASONS = Literal[
    "changed_mind",
    "found_other_provider",
    "provider_too_late",
    "price_too_high",
    "emergency",
    "other",
]


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ── Auth ────────────────────────────────────────────────────────────────
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=10, max_length=128)
    full_name: str = Field(min_length=2, max_length=120)
    phone: str | None = Field(default=None, max_length=20)
    locale: Locale = "en"


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    totp_code: str | None = Field(default=None, min_length=6, max_length=6)


class RefreshIn(BaseModel):
    """Mobile clients send the refresh token in the body; web uses the cookie."""

    refresh_token: str | None = None


class UserOut(ORMModel):
    id: UUID
    email: EmailStr
    phone: str | None
    full_name: str
    locale: str
    is_active: bool
    mfa_enabled: bool
    roles: list[str] = []
    created_at: datetime


class TokenOut(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    refresh_token: str | None = None
    csrf_token: str | None = None
    user: UserOut


class PasswordForgotIn(BaseModel):
    email: EmailStr


class PasswordResetIn(BaseModel):
    email: EmailStr
    code: str = Field(min_length=6, max_length=12)
    new_password: str = Field(min_length=10, max_length=128)


class MfaEnableIn(BaseModel):
    code: str = Field(min_length=6, max_length=6)


class MfaSetupOut(BaseModel):
    secret: str
    otpauth_uri: str


class MeUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=120)
    phone: str | None = Field(default=None, max_length=20)
    locale: Locale | None = None


class DeviceTokenIn(BaseModel):
    token: str = Field(min_length=8, max_length=255)
    platform: Literal["android", "ios", "web"]


# ── Vehicles ────────────────────────────────────────────────────────────
class VehicleIn(BaseModel):
    make: str = Field(min_length=1, max_length=60)
    model: str = Field(min_length=1, max_length=80)
    year: int | None = Field(default=None, ge=1950, le=2100)
    fuel_type: Literal["petrol", "diesel", "cng", "electric", "hybrid"] | None = None
    transmission: Literal["manual", "automatic"] | None = None
    colour: str | None = Field(default=None, max_length=30)
    plate: str = Field(min_length=5, max_length=16)
    odometer_km: int | None = Field(default=None, ge=0)
    nickname: str | None = Field(default=None, max_length=60)

    @field_validator("plate")
    @classmethod
    def _valid_plate(cls, value: str) -> str:
        if not is_valid_indian_plate(value):
            raise ValueError("plate must be a valid Indian registration number")
        return canonical_plate(value)


class VehicleUpdate(BaseModel):
    make: str | None = Field(default=None, min_length=1, max_length=60)
    model: str | None = Field(default=None, min_length=1, max_length=80)
    year: int | None = Field(default=None, ge=1950, le=2100)
    fuel_type: Literal["petrol", "diesel", "cng", "electric", "hybrid"] | None = None
    transmission: Literal["manual", "automatic"] | None = None
    colour: str | None = Field(default=None, max_length=30)
    odometer_km: int | None = Field(default=None, ge=0)
    nickname: str | None = Field(default=None, max_length=60)


class VehicleOut(ORMModel):
    id: UUID
    make: str
    model: str
    year: int | None
    fuel_type: str | None
    transmission: str | None
    colour: str | None
    plate: str = Field(validation_alias="plate_normalized")
    odometer_km: int | None
    nickname: str | None
    created_at: datetime


# ── Providers ───────────────────────────────────────────────────────────
#: PostgreSQL INTEGER is signed 32-bit; capacity must never exceed it
#: (SQLite would silently accept larger values, so bound it in the schema).
MAX_STORAGE_CAPACITY = 2_147_483_647


def _strip_display_name(value: str | None) -> str | None:
    return value.strip() if isinstance(value, str) else value


class ProviderIn(BaseModel):
    kind: ProviderKind
    display_name: str = Field(min_length=2, max_length=160)

    @field_validator("display_name", mode="before")
    @classmethod
    def _normalize_display_name(cls, value: object) -> object:
        return _strip_display_name(value)  # type: ignore[arg-type]
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    address_line: str | None = Field(default=None, max_length=255)
    city: str = Field(default="Coimbatore", max_length=80)
    phone: str | None = Field(default=None, max_length=20)
    upi_id: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    expertise: list[str] = []
    services: list[str] = []
    storage_capacity: int | None = Field(default=None, ge=0, le=MAX_STORAGE_CAPACITY)
    access_hours: str | None = Field(default=None, max_length=80)
    pickup_available: bool | None = None
    bay_count: int | None = Field(default=None, ge=0, le=MAX_STORAGE_CAPACITY)
    opening_hours: str | None = Field(default=None, max_length=80)
    bay_count: int | None = Field(default=None, ge=0, le=MAX_STORAGE_CAPACITY)
    opening_hours: str | None = Field(default=None, max_length=80)

    @model_validator(mode="after")
    def _kind_specific_fields(self) -> ProviderIn:
        # storage/access/pickup describe a Virtual Garage only; silently
        # dropping them for other kinds would lose operator intent.
        if self.kind != "virtual_garage" and (
            self.storage_capacity is not None
            or self.access_hours is not None
            or self.pickup_available is not None
        ):
            raise ValueError(
                "storage_capacity, access_hours and pickup_available are only "
                "valid for virtual_garage providers"
            )
        if self.kind != "physical_garage" and (
            self.bay_count is not None or self.opening_hours is not None
        ):
            raise ValueError(
                "bay_count and opening_hours are only valid for physical_garage providers"
            )
        return self


class VirtualGarageDetailsOut(ORMModel):
    storage_capacity: int
    access_hours: str | None
    pickup_available: bool


class PhysicalGarageDetailsOut(ORMModel):
    bay_count: int
    opening_hours: str | None


class ProviderUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=2, max_length=160)

    @field_validator("display_name", mode="before")
    @classmethod
    def _normalize_display_name(cls, value: object) -> object:
        # An explicitly supplied null is invalid (422), never a silent
        # no-op: omitting the field is how callers preserve the saved name,
        # and null must not reach the service's strip() as a 500.
        if value is None:
            raise ValueError("display_name cannot be null when supplied")
        return _strip_display_name(value)  # type: ignore[arg-type]

    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    address_line: str | None = Field(default=None, max_length=255)
    city: str | None = Field(default=None, max_length=80)
    storage_capacity: int | None = Field(default=None, ge=0, le=MAX_STORAGE_CAPACITY)
    access_hours: str | None = Field(default=None, max_length=80)
    pickup_available: bool | None = None
    bay_count: int | None = Field(default=None, ge=0, le=MAX_STORAGE_CAPACITY)
    opening_hours: str | None = Field(default=None, max_length=80)
    phone: str | None = Field(default=None, max_length=20)
    upi_id: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    available: bool | None = None
    expertise: list[str] | None = None
    services: list[str] | None = None


class ProviderOut(ORMModel):
    id: UUID
    owner_user_id: UUID
    kind: str
    display_name: str
    status: str
    verified: bool
    available: bool
    penalized: bool
    rating: float
    rating_count: int
    base_lat: float
    base_lon: float
    address_line: str | None
    city: str
    phone: str | None
    upi_id: str | None
    description: str | None
    expertise: list[str] = []
    services: list[str] = []
    virtual_garage_details: VirtualGarageDetailsOut | None = None
    physical_garage_details: PhysicalGarageDetailsOut | None = None
    created_at: datetime


class ProviderMemberIn(BaseModel):
    email: EmailStr


class ProviderMemberOut(BaseModel):
    id: UUID
    user_id: UUID
    email: str
    full_name: str
    member_role: str
    created_at: datetime


class ProviderPaymentSummaryItemOut(BaseModel):
    payment_id: UUID
    booking_id: UUID
    method: str
    amount_paise: int
    currency: str
    captured_at: datetime | None


class ProviderPaymentSummaryOut(BaseModel):
    """Gross captured booking-payment totals (not net earnings or payout balance)."""

    provider_id: UUID
    currency: str = "INR"
    total_captured_payments_paise: int
    captured_count: int
    by_method: dict[str, int]
    is_net_earnings: bool = False
    is_withdrawable_balance: bool = False
    ledger_note: str = (
        "Gross captured booking-payment total only. Commission, GST/TDS, "
        "and payout ledger are not implemented yet."
    )
    recent: list[ProviderPaymentSummaryItemOut]


class ProviderPenaltyIn(BaseModel):
    penalized: bool
    suspend: bool = False
    reason: str | None = Field(default=None, max_length=500)


class PaymentRefundIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)
    refund_reference: str | None = Field(default=None, max_length=120)
    attestation_confirmed: bool = False


class BookingOverrideIn(BaseModel):
    target_status: str = Field(min_length=2, max_length=32)
    reason: str = Field(min_length=5, max_length=500)


class AccountDeleteIn(BaseModel):
    confirm: bool
    reason: str | None = Field(default=None, max_length=500)


class KycIn(BaseModel):
    """Identifier-only KYC submission.

    There is no document-upload endpoint yet, so a client-supplied object key
    is not evidence and is deliberately not part of the accepted schema. Extra
    fields are ignored by Pydantic and can never reach the database.
    """

    document_type: Literal["aadhaar", "driving_licence", "gst", "shop_licence", "other"]
    identifier_masked: str | None = Field(default=None, max_length=40)


class ProviderMatchOut(ProviderOut):
    distance_m: float
    score: float


# ── Bookings ────────────────────────────────────────────────────────────
def _validate_scheduled_at(value: datetime | None) -> datetime | None:
    """Require an explicit timezone and a future instant.

    The pricing engine decides the day/night rate and the cancellation notice
    from this value. A naive timestamp would be interpreted as UTC (shifting
    the IST night window) and a past instant would be treated as zero-notice,
    so both are rejected instead of silently producing the wrong money.
    """
    if value is None:
        return None
    if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
        raise ValueError("scheduled_at must include a timezone offset")
    if value <= datetime.now(UTC):
        raise ValueError("scheduled_at must be in the future")
    return value


class BookingIn(BaseModel):
    vehicle_id: UUID
    issue_tag: str | None = Field(default=None, max_length=40)
    service_id: str | None = Field(default=None, max_length=40)
    description: str | None = Field(default=None, max_length=2000)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    address: str | None = Field(default=None, max_length=255)
    scheduled_at: datetime | None = None
    #: Client-generated UUID used to make a retried create request idempotent.
    #: It is not a price, state or provider hint; the server still validates
    #: every input and owns pricing, dispatch and the initial status.
    client_request_id: str | None = Field(default=None, min_length=8, max_length=64)

    @field_validator("scheduled_at")
    @classmethod
    def _check_scheduled_at(cls, value: datetime | None) -> datetime | None:
        return _validate_scheduled_at(value)


class EstimateIn(BaseModel):
    """Inputs for a pre-booking estimate.

    Deliberately excludes every money field. The server derives the service
    band, distance and fees; a client can never propose a total.
    """

    vehicle_id: UUID | None = None
    issue_tag: str | None = Field(default=None, max_length=40)
    service_id: str | None = Field(default=None, max_length=40)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    scheduled_at: datetime | None = None

    @field_validator("scheduled_at")
    @classmethod
    def _check_scheduled_at(cls, value: datetime | None) -> datetime | None:
        return _validate_scheduled_at(value)


class EstimateOut(BaseModel):
    """An honest pre-booking band, never a confirmed invoice.

    ``kind`` is always ``estimate``. The confirmed ``QuoteOut`` is produced by
    the provider's finalize call after the real service amount is known.
    """

    kind: Literal["estimate"] = "estimate"
    currency: str = "INR"
    issue_tag: str | None
    service_id: str | None
    service_paise_min: int
    service_paise_max: int
    distance_km_min: float
    distance_km_max: float
    distance_rate_paise_per_km: int
    distance_fee_paise_min: int
    distance_fee_paise_max: int
    convenience_fee_paise: int
    gst_rate_bp: int
    gst_paise_min: int
    gst_paise_max: int
    subtotal_paise_min: int
    subtotal_paise_max: int
    total_paise_min: int
    total_paise_max: int
    is_night: bool
    provider_available: bool
    nearest_provider_distance_m: float | None
    search_radius_km: float
    service_area_min_lat: float
    service_area_max_lat: float
    service_area_min_lon: float
    service_area_max_lon: float
    #: Advance notice a scheduled booking needs, derived from the offer TTL so
    #: the client shows the same minimum the server enforces.
    scheduled_min_lead_minutes: int


class BookingStatusIn(BaseModel):
    status: Literal[
        "assigned",
        "en_route",
        "in_progress",
        "payment_pending",
        "completed",
        "cancelled",
        "expired",
    ]
    note: str | None = Field(default=None, max_length=255)
    reason: CANCEL_REASONS | None = None


class FinalizeIn(BaseModel):
    service_paise: int = Field(ge=0, le=100_000_000)


class CancelIn(BaseModel):
    reason: CANCEL_REASONS = "other"
    note: str | None = Field(default=None, max_length=255)


class OfferBookingOut(ORMModel):
    """The booking facts a provider may see before accepting an offer.

    Privacy boundary: a pending offer is visible to every dispatched provider,
    including ones who never win the job. It therefore carries only what is
    needed to decide (the work, the schedule and the distance already supplied
    by ``OfferOut``). The customer's free-text description, street address and
    exact coordinates are withheld until that provider accepts; the accepted
    provider then receives the full ``BookingOut``.
    """

    id: UUID
    issue_tag: str | None
    service_id: str | None
    scheduled_at: datetime | None
    created_at: datetime


class OfferOut(ORMModel):
    id: UUID
    booking_id: UUID
    provider_id: UUID
    status: str
    score: float
    distance_m: float
    expires_at: datetime
    created_at: datetime
    booking: OfferBookingOut | None = None


class BookingOut(ORMModel):
    id: UUID
    customer_id: UUID
    vehicle_id: UUID
    provider_id: UUID | None
    # Server-derived capabilities. ``can_invoice`` is true only for the owner
    # of the assigned provider profile; team members may start work and record
    # cash, but never gain invoicing from a client-supplied role claim.
    can_invoice: bool = False
    provider_owner_user_id: UUID | None = None
    #: Public provider identity shown to the customer once assigned.
    provider_name: str | None = None
    provider_kind: str | None = None
    provider_rating: float | None = None
    provider_city: str | None = None
    status: str
    issue_tag: str | None
    service_id: str | None
    description: str | None
    location_lat: float
    location_lon: float
    address: str | None
    scheduled_at: datetime | None
    assigned_at: datetime | None
    started_at: datetime | None
    completed_at: datetime | None
    cancelled_at: datetime | None
    cancelled_by: str | None
    cancel_reason: str | None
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
    created_at: datetime
    updated_at: datetime


class QuoteOut(BaseModel):
    booking_id: UUID
    currency: str = "INR"
    service_paise: int
    distance_km: float
    distance_rate_paise_per_km: int
    distance_fee_paise: int
    convenience_fee_paise: int
    cancellation_fee_paise: int
    subtotal_paise: int
    gst_rate_bp: int
    gst_paise: int
    total_paise: int


class ReviewIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=2000)


class ReviewOut(ORMModel):
    id: UUID
    booking_id: UUID
    provider_id: UUID
    rating: int
    comment: str | None
    created_at: datetime


# ── Payments ────────────────────────────────────────────────────────────
class PaymentIntentIn(BaseModel):
    method: Literal["razorpay", "cash", "qr"]


class PaymentOut(ORMModel):
    id: UUID
    booking_id: UUID
    method: str
    status: str
    amount_paise: int
    currency: str
    gateway_order_id: str | None
    gateway_payment_id: str | None
    gateway_amount_paise: int | None = None
    gateway_currency: str | None = None
    gateway_captured_at: datetime | None = None
    manual_reference: str | None = None
    manual_reconciliation_required: bool = False
    failure_reason: str | None = None
    captured_at: datetime | None = None
    refunded_at: datetime | None = None
    created_at: datetime


class PaymentIntentOut(BaseModel):
    payment_id: UUID
    method: str
    status: str
    amount_paise: int
    currency: str
    gateway_order_id: str | None = None
    razorpay_key_id: str | None = None
    upi_uri: str | None = None


class CheckoutSessionIn(BaseModel):
    """First native release: Razorpay hosted checkout only.

    ``extra="forbid"`` rejects a client-supplied amount or any other field
    instead of silently ignoring it.
    """

    model_config = ConfigDict(extra="forbid")

    method: Literal["razorpay"]


class CheckoutSessionOut(BaseModel):
    payment_id: UUID
    method: str
    amount_paise: int
    currency: str
    checkout_url: str
    expires_at: datetime


class CheckoutExchangeIn(BaseModel):
    # Deliberately unconstrained at the schema layer: a validation error would
    # echo the submitted token. The service enforces the length and returns the
    # same uniform invalid-link response for any malformed value.
    token: str


class CheckoutExchangeOut(BaseModel):
    payment_id: UUID
    method: str
    amount_paise: int
    currency: str
    gateway_order_id: str
    razorpay_key_id: str
    expires_at: datetime
    booking_reference: str


class CashConfirmIn(BaseModel):
    collected: bool = True


class QrConfirmIn(BaseModel):
    """Admin evidence for a manual UPI/QR settlement.

    The admin must have independently verified the transfer (bank/UPI app)
    before submitting. ``amount_paise`` must equal the server-owned invoice and
    ``upi_reference`` is the bank/UPI transaction reference, never a customer
    screenshot or self-report.
    """

    amount_paise: int = Field(gt=0, le=100_000_000)
    upi_reference: str = Field(min_length=4, max_length=120)

    @field_validator("upi_reference")
    @classmethod
    def _clean_reference(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 4:
            raise ValueError("UPI reference is too short")
        return cleaned


# ── Admin ───────────────────────────────────────────────────────────────
class ProviderVerifyIn(BaseModel):
    verified: bool
    note: str | None = Field(default=None, max_length=255)


class KycReviewIn(BaseModel):
    status: Literal["approved", "rejected", "superseded"]
    notes: str | None = Field(default=None, max_length=500)
    rejection_reason: str | None = Field(default=None, max_length=40)
    superseded_by_document_id: UUID | None = None


class RoleChangeIn(BaseModel):
    role: Literal["customer", "mechanic", "virtual_garage", "physical_garage", "admin"]
    grant: bool = True
