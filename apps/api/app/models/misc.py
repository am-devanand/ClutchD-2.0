"""Payments, reviews, notifications, audit log and outbox."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, Timestamps, UUIDPrimaryKey, utcnow


class Payment(UUIDPrimaryKey, Timestamps, Base):
    """A payment attempt.

    ``amount_paise`` is copied from the booking server-side; the client can
    never supply or change it (V1 flaw P-2).

    Lifecycle: ``created -> pending -> captured`` for a successful settlement.
    ``failed``/``cancelled`` are terminal attempts that release the active
    payment slot, so the customer can start a fresh attempt.

    ``refund_pending`` records money the gateway confirmed but which could not
    be settled normally (late capture, duplicate capture, amount mismatch). It
    is intentionally *not* part of the active/settled uniqueness predicate:
    the legitimate captured payment keeps its slot while the extra charge is
    queued for manual refund/reconciliation. No refund is ever claimed here.

    ``amount_paise``/``currency`` are the invoice values copied at intent
    time. ``gateway_amount_paise``/``gateway_currency`` are the values the
    gateway independently reported when it captured money. They are kept even
    when they disagree with the invoice, because refunds and reconciliation
    must use the amount actually collected. ``manual_reconciliation_required``
    marks legacy rows whose true gateway amount is unknown (or whose gateway
    identifier had to be released to satisfy uniqueness).
    """

    __tablename__ = "payments"
    __table_args__ = (
        # The naming convention prepends ``ck_<table>_`` to the supplied name.
        # Keep the bare suffix here so the final PostgreSQL name is
        # ``ck_payments_status_valid`` rather than a doubled prefix.
        CheckConstraint(
            "status IN ('created', 'pending', 'captured', 'failed', "
            "'cancelled', 'refund_pending', 'refunded')",
            name="status_valid",
        ),
        CheckConstraint(
            "method IN ('razorpay', 'cash', 'qr')",
            name="method_valid",
        ),
        # At most one active or settled payment per booking. Failed/cancelled
        # attempts and refund_pending reconciliation rows are excluded.
        Index(
            "uq_payments_active_booking",
            "booking_id",
            unique=True,
            postgresql_where=text("status IN ('created', 'pending', 'captured')"),
            sqlite_where=text("status IN ('created', 'pending', 'captured')"),
        ),
        Index(
            "uq_payments_gateway_order_id",
            "gateway_order_id",
            unique=True,
            postgresql_where=text("gateway_order_id IS NOT NULL"),
            sqlite_where=text("gateway_order_id IS NOT NULL"),
        ),
        Index(
            "uq_payments_gateway_payment_id",
            "gateway_payment_id",
            unique=True,
            postgresql_where=text("gateway_payment_id IS NOT NULL"),
            sqlite_where=text("gateway_payment_id IS NOT NULL"),
        ),
        # A verified UPI/bank reference settles at most one payment. The
        # normalized form makes the invariant case/whitespace insensitive while
        # ``manual_reference`` keeps the operator's original evidence intact.
        Index(
            "uq_payments_manual_reference_normalized",
            "manual_reference_normalized",
            unique=True,
            postgresql_where=text("manual_reference_normalized IS NOT NULL"),
            sqlite_where=text("manual_reference_normalized IS NOT NULL"),
        ),
        CheckConstraint(
            "refund_source IS NULL OR refund_source IN "
            "('manual_attestation', 'gateway_verified')",
            name="refund_source_valid",
        ),
        Index(
            "uq_payments_refund_reference_normalized",
            "refund_reference_normalized",
            unique=True,
            postgresql_where=text("refund_reference_normalized IS NOT NULL"),
            sqlite_where=text("refund_reference_normalized IS NOT NULL"),
        ),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("bookings.id", ondelete="RESTRICT"), index=True
    )
    method: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="created", index=True)
    amount_paise: Mapped[int] = mapped_column(Integer)
    currency: Mapped[str] = mapped_column(String(3), default="INR")
    gateway_order_id: Mapped[str | None] = mapped_column(String(120))
    gateway_payment_id: Mapped[str | None] = mapped_column(String(120))
    # Admin-verified bank/UPI reference for a manual QR settlement. It is not a
    # gateway payment id and must never be used to issue a gateway refund.
    manual_reference: Mapped[str | None] = mapped_column(String(120))
    # Case/whitespace-normalized form of ``manual_reference``. A partial unique
    # index enforces that one real transfer cannot settle two payments, while
    # ``manual_reference`` above stays exactly as the admin entered it.
    manual_reference_normalized: Mapped[str | None] = mapped_column(String(120))
    # Independent gateway evidence for money actually collected. These stay
    # NULL for cash/QR/manual settlements and for legacy rows whose gateway
    # amount was never recorded.
    gateway_amount_paise: Mapped[int | None] = mapped_column(Integer)
    gateway_currency: Mapped[str | None] = mapped_column(String(3))
    gateway_captured_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True)
    )
    manual_reconciliation_required: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    idempotency_key: Mapped[str] = mapped_column(String(80), unique=True)
    failure_reason: Mapped[str | None] = mapped_column(String(255))
    captured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Original operator/gateway refund reference and normalized unique form so
    # one external refund cannot close two payments. ``refund_source``
    # distinguishes manual operator attestation from future gateway-verified
    # refund callbacks.
    refund_reference: Mapped[str | None] = mapped_column(String(120))
    refund_reference_normalized: Mapped[str | None] = mapped_column(String(120))
    refund_source: Mapped[str | None] = mapped_column(String(32))
    refund_attested_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )


class PaymentCheckoutSession(UUIDPrimaryKey, Base):
    """A short-lived, single-use browser checkout capability.

    The raw token is never stored. Only its SHA-256 hash is persisted, so a
    database read cannot reconstruct a usable checkout URL. The row binds the
    capability to one server-created Razorpay payment intent and copies the
    amount/currency snapshot that the public checkout page is allowed to show.
    """

    __tablename__ = "payment_checkout_sessions"
    __table_args__ = (
        CheckConstraint("method = 'razorpay'", name="method_razorpay"),
        CheckConstraint("amount_paise > 0", name="amount_positive"),
    )

    payment_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("payments.id", ondelete="CASCADE"), index=True
    )
    booking_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("bookings.id", ondelete="CASCADE"), index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    method: Mapped[str] = mapped_column(String(20), default="razorpay")
    amount_paise: Mapped[int] = mapped_column(Integer)
    currency: Mapped[str] = mapped_column(String(3), default="INR")
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True
    )
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class PaymentWebhookEvent(UUIDPrimaryKey, Base):
    """Durable dedupe record for Razorpay webhook deliveries.

    Only the event identity and routing ids are stored; never the full payload
    or customer data. ``status`` is ``pending`` while the event cannot be
    matched to a payment yet, then ``processed`` or ``ignored``. A permanently
    unmatched order becomes terminal ``ignored`` with ``outcome =
    "unknown_order"`` once the bounded retry policy is exhausted; the event row
    (including ``attempts`` and ``last_seen_at``) remains as operator evidence.
    """

    __tablename__ = "payment_webhook_events"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'processed', 'ignored')",
            name="status_valid",
        ),
    )

    event_id: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    event_type: Mapped[str] = mapped_column(String(80))
    gateway_order_id: Mapped[str | None] = mapped_column(String(120), index=True)
    gateway_payment_id: Mapped[str | None] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    outcome: Mapped[str | None] = mapped_column(String(64))
    # Delivery bookkeeping for the bounded unmatched-order retry policy.
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )


class Review(UUIDPrimaryKey, Base):
    __tablename__ = "reviews"
    __table_args__ = (UniqueConstraint("booking_id", name="one_review_per_booking"),)

    booking_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("bookings.id", ondelete="CASCADE"), index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    rating: Mapped[int] = mapped_column(Integer)
    comment: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )


class Notification(UUIDPrimaryKey, Base):
    __tablename__ = "notifications"

    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    type: Mapped[str] = mapped_column(String(32), default="system")
    title: Mapped[str] = mapped_column(String(120))
    body: Mapped[str] = mapped_column(String(500))
    booking_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("bookings.id", ondelete="SET NULL")
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )


class DeviceToken(UUIDPrimaryKey, Base):
    __tablename__ = "device_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token: Mapped[str] = mapped_column(String(255), unique=True)
    platform: Mapped[str] = mapped_column(String(20))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )


class AuditLog(UUIDPrimaryKey, Base):
    __tablename__ = "audit_logs"

    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    action: Mapped[str] = mapped_column(String(64), index=True)
    entity_type: Mapped[str] = mapped_column(String(32))
    entity_id: Mapped[str | None] = mapped_column(String(64), index=True)
    ip_address: Mapped[str | None] = mapped_column(String(45))
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )


class DeploymentIdentity(Base):
    """The deployment this database belongs to, stored next to the data.

    ``DEPLOYMENT_ENV`` is process configuration an operator can set on a
    command line, so it cannot be the only guard in front of a destructive
    operation. This singleton row is the database's own identity: it is written
    once on a freshly provisioned database, the bootstrap refuses to run unless
    it says ``staging``, and it is never relabelled by the bootstrap itself.
    Missing or unrecognised values fail closed.
    """

    __tablename__ = "deployment_identity"
    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint(
            "environment IN ('staging', 'production')",
            name="environment_valid",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    environment: Mapped[str] = mapped_column(String(16), nullable=False)
    initialized_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    initialized_by: Mapped[str | None] = mapped_column(String(120))


class OutboxEvent(UUIDPrimaryKey, Base):
    """Transactional outbox for notifications/webhooks; no Celery beat required.

    ``dedupe_key`` is an optional durable identity for events that must be
    created at most once per real-world incident (for example one refund
    instruction per gateway charge). A partial unique index enforces it in the
    database, not just in application code; unrelated events leave it NULL.
    """

    __tablename__ = "outbox_events"
    __table_args__ = (
        Index(
            "uq_outbox_events_dedupe_key",
            "dedupe_key",
            unique=True,
            postgresql_where=text("dedupe_key IS NOT NULL"),
            sqlite_where=text("dedupe_key IS NOT NULL"),
        ),
    )

    topic: Mapped[str] = mapped_column(String(64), index=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    dedupe_key: Mapped[str | None] = mapped_column(String(255))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )
