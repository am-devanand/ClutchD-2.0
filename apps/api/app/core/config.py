from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration.

    Every secret is supplied by the environment. There are no credential
    defaults in source code; the application refuses to boot without a strong
    JWT secret outside the test profile.
    """

    model_config = SettingsConfigDict(
        env_file=(".env", "../../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "ClutchD API"
    app_env: Literal["development", "test", "production"] = "development"
    # Where this process is deployed, independent of APP_ENV. Staging commonly
    # runs APP_ENV=production so the strict production validators execute; this
    # marker is what gates destructive one-off operations such as the first
    # admin bootstrap. Operations that must never run against production require
    # exactly "staging".
    deployment_env: Literal["development", "staging", "production"] = "development"
    debug: bool = False
    api_prefix: str = "/api/v1"

    # ── Database / cache ────────────────────────────────────────────────
    database_url: str = Field(description="Async SQLAlchemy DSN (postgresql+asyncpg://...)")
    sync_database_url: str | None = None
    redis_url: str = "memory://"

    # ── Auth ────────────────────────────────────────────────────────────
    jwt_secret: str = Field(min_length=32, description="HMAC signing key, 32+ chars")
    jwt_algorithm: str = "HS256"
    jwt_issuer: str = "clutchd"
    jwt_audience: str = "clutchd-api"
    access_token_ttl_minutes: int = 15
    refresh_token_ttl_days: int = 30

    cookie_secure: bool = False
    cookie_cross_site: bool = False
    access_cookie_name: str = "clutchd_access"
    refresh_cookie_name: str = "clutchd_refresh"
    csrf_cookie_name: str = "clutchd_csrf"
    csrf_header_name: str = "X-CSRF-Token"

    # Admin accounts must present an MFA claim. Default on for safety.
    admin_mfa_required: bool = True

    # Development convenience: return the password-reset code in the response
    # so local flows are testable without an email provider. Forbidden in
    # production by the validator below (V1 leaked this unconditionally).
    auth_debug_codes: bool = False

    # ── Web / CORS ──────────────────────────────────────────────────────
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    allow_localhost_origins: bool = True

    # ── Market defaults ─────────────────────────────────────────────────
    default_city: str = "Coimbatore"
    default_lat: float = 11.0168
    default_lon: float = 76.9558
    search_radius_km: float = 25.0
    offers_per_booking: int = 10
    offer_ttl_minutes: int = 15
    # Recurring sweep cadence. The worker is the only scheduler in Compose; the
    # systemd timer keeps its one-minute one-shot cadence on VM installs.
    offer_expiry_interval_seconds: int = Field(default=60, ge=10, le=3_600)
    # First retry delay after a failed sweep; doubles up to the interval.
    offer_expiry_retry_seconds: int = Field(default=10, ge=1, le=600)
    outbox_dispatch_interval_seconds: int = Field(default=15, ge=5, le=3_600)
    outbox_dispatch_retry_seconds: int = Field(default=10, ge=1, le=600)

    # ── Notification adapters (external creds supplied at deploy time) ──
    email_backend: Literal["unconfigured", "smtp"] = "unconfigured"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    email_from: str = "no-reply@clutchd.in"
    sms_backend: Literal["unconfigured", "msg91"] = "unconfigured"
    msg91_auth_key: str | None = None
    msg91_sender_id: str | None = None
    msg91_template_id: str | None = None
    push_backend: Literal["unconfigured", "expo"] = "unconfigured"
    expo_access_token: str | None = None

    # ── Pricing policy (paise / basis points) ───────────────────────────
    currency: str = "INR"
    convenience_fee_paise: int = 4_000
    cancellation_fee_paise: int = 3_000
    cancellation_window_hours: int = 2
    day_distance_rate_paise_per_km: int = 100
    night_distance_rate_paise_per_km: int = 200
    night_starts_ist_hour: int = 20
    night_ends_ist_hour: int = 6
    gst_rate_bp: int = 1_800  # 18.00 %

    # ── Payments ────────────────────────────────────────────────────────
    payment_gateway: Literal["fake", "razorpay"] = "fake"
    razorpay_key_id: str | None = None
    razorpay_key_secret: str | None = None
    razorpay_webhook_secret: str | None = None
    # Public origin of the hosted checkout page. No guessed production domain:
    # when unset, native checkout-session creation fails closed with
    # ``checkout_unavailable``. Must be HTTPS in production and never derived
    # from the request Host header.
    public_checkout_origin: str | None = None

    # ── Uploads / KYC object storage ────────────────────────────────────
    upload_dir: Path = Path("./uploads")
    max_upload_mb: int = 8
    public_media_base_url: str = "http://localhost:8000"
    kyc_storage_backend: Literal["local", "s3"] = "local"
    kyc_storage_bucket: str | None = None
    kyc_storage_region: str = "ap-south-1"
    kyc_storage_endpoint_url: str | None = None
    kyc_storage_access_key_id: str | None = None
    kyc_storage_secret_access_key: str | None = None
    kyc_require_versioning: bool = True
    kyc_max_upload_bytes: int = 8_388_608
    kyc_max_active_docs_per_provider: int = 10
    kyc_max_uploads_per_24h: int = 20
    kyc_allow_legacy_identifier_only: bool = True
    kyc_scanner_backend: Literal["fake", "clamav"] = "fake"
    kyc_clamav_host: str = "127.0.0.1"
    kyc_clamav_port: int = 3310
    kyc_clamav_timeout_seconds: float = 15.0
    kyc_scan_max_signature_age_hours: int = 48
    kyc_scan_lease_seconds: int = 120
    kyc_scan_max_attempts: int = 5
    kyc_scan_batch_size: int = 20
    kyc_scan_interval_seconds: int = Field(default=15, ge=5, le=3_600)
    kyc_scan_retry_seconds: int = Field(default=10, ge=1, le=600)
    # Retention stays non-destructive until explicitly approved and enabled.
    kyc_retention_enforcement_enabled: bool = False
    kyc_retention_days_incomplete: int = Field(default=7, ge=1, le=3_650)
    kyc_retention_days_rejected: int = Field(default=90, ge=1, le=3_650)
    kyc_retention_days_superseded: int = Field(default=180, ge=1, le=3_650)
    kyc_auto_delete_infected: bool = False
    kyc_orphan_min_age_hours: int = Field(default=24, ge=1, le=720)

    # ── Geocoder (same policy as the web tier's /api/geocode) ───────────
    # Both tiers may serve lookups, and both must share one outbound budget:
    # see app/core/geocoding.py. Empty URLs mean "this tier does not serve
    # geocoding"; the public Nominatim defaults are development-only values and
    # a production deployment is expected to point at a licensed or
    # self-hosted provider (docs/CUSTOMER-APP.md).
    geocoder_upstream: str = ""
    geocoder_reverse_upstream: str = ""
    geocoder_user_agent: str = ""
    geocoder_contact_url: str = ""
    # The shared one-request-per-second budget lives in Redis, because the web
    # tier claims the same key with the same Lua script. Defaults to the
    # application's own Redis; `memory://` (or the absence of a real URL) means
    # "no shared budget", and geocoding then refuses to call out rather than
    # silently dropping the limit.
    geocoder_redis_url: str = ""
    geocoder_min_interval_ms: int = Field(default=1_000, ge=1_000)
    geocoder_timeout_seconds: float = Field(default=6.0, gt=0, le=30)
    geocoder_cache_ttl_seconds: int = Field(default=60, ge=0, le=600)
    geocoder_service_area: str = "10.7,11.4,76.5,77.4"  # minLat,maxLat,minLon,maxLon

    # ── Rate limits ─────────────────────────────────────────────────────
    rate_limit_login: str = "10/minute"
    rate_limit_register: str = "5/minute"
    rate_limit_write: str = "30/minute"
    rate_limit_upload: str = "20/minute"

    @field_validator("jwt_secret")
    @classmethod
    def _strong_secret(cls, value: str, info) -> str:
        weak_markers = (
            "change-me",
            "changeme",
            "secret-key",
            "dev-secret",
            "do-not-use",
            "example",
            "password",
        )
        lowered = value.lower()
        if any(marker in lowered for marker in weak_markers):
            raise ValueError("JWT_SECRET looks like a placeholder; generate a random value")
        env = (info.data or {}).get("app_env", "development")
        if env == "production" and len(value) < 48:
            raise ValueError("JWT_SECRET must be at least 48 characters in production")
        return value

    @model_validator(mode="after")
    def _check_cookie_security(self) -> "Settings":
        # SameSite=None cookies are rejected by browsers unless they are also
        # Secure, so this pair is invalid in every environment.
        if self.cookie_cross_site and not self.cookie_secure:
            raise ValueError("COOKIE_CROSS_SITE requires COOKIE_SECURE=true")
        # Production is HTTPS-only and the API's session cookies are the login
        # credential: refuse to boot rather than serve them over plaintext.
        if self.app_env == "production" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true in production")
        return self

    @model_validator(mode="after")
    def _check_admin_mfa(self) -> "Settings":
        # Admin endpoints are the highest-privilege surface. Production must
        # never be allowed to run with the MFA requirement switched off; the
        # bootstrap CLI also requires MFA unconditionally.
        if self.app_env == "production" and not self.admin_mfa_required:
            raise ValueError("ADMIN_MFA_REQUIRED must be true in production")
        return self

    @model_validator(mode="after")
    def _check_payment_config(self) -> "Settings":
        if self.payment_gateway == "razorpay" and not (
            self.razorpay_key_id and self.razorpay_key_secret and self.razorpay_webhook_secret
        ):
            raise ValueError("Razorpay is selected but keys/webhook secret are incomplete")
        if self.app_env == "production" and self.payment_gateway == "fake":
            raise ValueError("PAYMENT_GATEWAY=fake is not allowed in production")
        if self.app_env == "production" and self.auth_debug_codes:
            raise ValueError("AUTH_DEBUG_CODES must be false in production")
        origin = (self.public_checkout_origin or "").strip()
        if origin:
            parts = urlsplit(origin)
            if (
                parts.scheme not in {"http", "https"}
                or not parts.netloc
                or parts.username
                or parts.password
                or parts.query
                or parts.fragment
                or parts.path not in {"", "/"}
            ):
                raise ValueError(
                    "PUBLIC_CHECKOUT_ORIGIN must be an origin such as "
                    "https://checkout.example.com (no path, query, fragment "
                    "or credentials)"
                )
            if self.app_env == "production" and parts.scheme != "https":
                raise ValueError("PUBLIC_CHECKOUT_ORIGIN must use HTTPS in production")
        elif self.app_env == "production" and self.payment_gateway == "razorpay":
            # Checkout would otherwise fail at request time with a 409 that is
            # only discovered when a customer taps "pay". Fail at boot instead.
            raise ValueError(
                "PUBLIC_CHECKOUT_ORIGIN is required for Razorpay checkout in production"
            )
        return self

    @model_validator(mode="after")
    def _check_kyc_storage(self) -> "Settings":
        if self.app_env == "production":
            if self.kyc_storage_backend != "s3":
                raise ValueError("KYC_STORAGE_BACKEND must be 's3' in production")
            if not (self.kyc_storage_bucket or "").strip():
                raise ValueError("KYC_STORAGE_BUCKET is required in production")
            if not self.kyc_require_versioning:
                raise ValueError("KYC_REQUIRE_VERSIONING must be true in production")
            if self.kyc_scanner_backend != "clamav":
                raise ValueError("KYC_SCANNER_BACKEND must be 'clamav' in production")
        if self.kyc_storage_backend == "s3":
            if not (self.kyc_storage_bucket or "").strip():
                raise ValueError("KYC_STORAGE_BUCKET is required when KYC_STORAGE_BACKEND=s3")
            if not (self.kyc_storage_region or "").strip():
                raise ValueError("KYC_STORAGE_REGION is required when KYC_STORAGE_BACKEND=s3")
        return self

    @property
    def allowed_origins(self) -> list[str]:
        origins = [
            origin.strip()
            for origin in self.cors_origins.split(",")
            if origin.strip()
        ]
        checkout = (self.public_checkout_origin or "").strip().rstrip("/")
        if checkout and checkout not in origins:
            origins.append(checkout)
        return origins

    @property
    def database_url_async(self) -> str:
        url = self.database_url
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+asyncpg://", 1)
        if url.startswith("postgres://"):
            return url.replace("postgres://", "postgresql+asyncpg://", 1)
        return url

    @property
    def database_url_sync(self) -> str:
        if self.sync_database_url:
            return self.sync_database_url
        return self.database_url_async.replace("+asyncpg", "")

    @property
    def refresh_cookie_path(self) -> str:
        return f"{self.api_prefix}/auth"

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
