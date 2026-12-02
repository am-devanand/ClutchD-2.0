"""payment integrity: one active payment per booking, durable reconciliation

Revision ID: 0002_payment_integrity
Revises: 0001_initial
Create Date: 2026-12-01 10:00:00.000000

The initial schema allowed any number of payment attempts per booking and only
had non-unique indexes on the gateway identifiers. This migration:

* adds independent gateway settlement evidence to ``payments`` and CHECK
  constraints for the payment and webhook lifecycles;
* repairs legacy data before the unique indexes exist:
  - the strongest legitimate captured payment per booking is kept;
  - additional captured payments become ``refund_pending`` with a durable
    ``payment.refund_required`` (or ``payment.reconciliation_required`` when
    they share a gateway payment id) outbox event that preserves the payment,
    booking, gateway ids, expected amount and currency;
  - only safe ``created``/``pending`` duplicates are demoted to ``failed``;
  - conflicting gateway identifiers are recorded in a durable
    ``payment.gateway_id_conflict`` event before the duplicate copy is cleared,
    so an operator can still tell which database rows referred to the same
    gateway charge;
* replaces the non-unique gateway indexes with partial unique indexes over
  non-null ids;
* adds a partial unique index permitting at most one active/settled payment per
  booking (``failed``/``cancelled`` free the slot, ``refund_pending`` is
  excluded so an extra charge can be queued alongside the settled one);
* adds ``payment_webhook_events`` for durable Razorpay event deduplication.

The migration never claims a refund was executed: it only writes durable
evidence and outbox work. Downgrade restores the previous indexes but cannot
resurrect rows reclassified by the data repair.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0002_payment_integrity"
down_revision: str | None = "0001_initial"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


ACTIVE_PREDICATE = "status IN ('created', 'pending', 'captured')"
PAYMENT_STATUSES = (
    "created",
    "pending",
    "captured",
    "failed",
    "cancelled",
    "refund_pending",
    "refunded",
)
PAYMENT_METHODS = ("razorpay", "cash", "qr")
WEBHOOK_STATUSES = ("pending", "processed", "ignored")

# Lightweight tables so the data repair stays dialect-portable (SQLite and
# PostgreSQL) without relying on JSON casts or window functions.
payments = sa.table(
    "payments",
    sa.column("id", sa.Uuid()),
    sa.column("booking_id", sa.Uuid()),
    sa.column("method", sa.String()),
    sa.column("status", sa.String()),
    sa.column("amount_paise", sa.Integer()),
    sa.column("currency", sa.String()),
    sa.column("gateway_order_id", sa.String()),
    sa.column("gateway_payment_id", sa.String()),
    sa.column("gateway_amount_paise", sa.Integer()),
    sa.column("gateway_currency", sa.String()),
    sa.column("gateway_captured_at", sa.DateTime(timezone=True)),
    sa.column("manual_reconciliation_required", sa.Boolean()),
    sa.column("failure_reason", sa.String()),
    sa.column("captured_at", sa.DateTime(timezone=True)),
    sa.column("created_at", sa.DateTime(timezone=True)),
)

bookings = sa.table(
    "bookings",
    sa.column("id", sa.Uuid()),
    sa.column("total_paise", sa.Integer()),
    sa.column("currency", sa.String()),
)

outbox_events = sa.table(
    "outbox_events",
    sa.column("id", sa.Uuid()),
    sa.column("topic", sa.String()),
    sa.column("payload", sa.JSON()),
    sa.column("dedupe_key", sa.String()),
    sa.column("attempts", sa.Integer()),
    sa.column("available_at", sa.DateTime(timezone=True)),
    sa.column("published_at", sa.DateTime(timezone=True)),
    sa.column("last_error", sa.String()),
    sa.column("created_at", sa.DateTime(timezone=True)),
)


# ── helpers ────────────────────────────────────────────────────────────────


def _as_dicts(rows) -> list[dict]:
    return [dict(row._mapping) for row in rows]


def _sort_time(value) -> str:
    """A stable, dialect-agnostic sort key for nullable timestamps."""
    return "" if value is None else str(value)


def _capture_rank(row: dict, invoice: dict) -> tuple:
    """Prefer a captured payment that really matches the invoice.

    The strongest legitimate settlement is the one whose amount and currency
    match the booking and which carries a gateway payment id; ties fall back to
    the earliest capture/creation time and then the id.
    """
    amount_matches = row["amount_paise"] == invoice.get("total_paise")
    currency_matches = row["currency"] == invoice.get("currency")
    return (
        0 if amount_matches else 1,
        0 if currency_matches else 1,
        0 if row["gateway_payment_id"] else 1,
        _sort_time(row["captured_at"] or row["created_at"]),
        str(row["id"]),
    )


def _active_rank(row: dict) -> tuple:
    return (
        {"captured": 0, "pending": 1, "created": 2}.get(row["status"], 3),
        _sort_time(row["created_at"]),
        str(row["id"]),
    )


def _gateway_rank(row: dict) -> tuple:
    return (
        {"captured": 0, "pending": 1, "created": 2}.get(row["status"], 3),
        _sort_time(row["captured_at"] or row["created_at"]),
        str(row["id"]),
    )


def _queue_outbox(
    bind, *, topic: str, payload: dict, dedupe_key: str | None = None
) -> bool:
    """Insert outbox work once per durable identity (dialect-portable)."""
    if dedupe_key is not None:
        existing = bind.execute(
            sa.select(outbox_events.c.id)
            .where(outbox_events.c.dedupe_key == dedupe_key)
            .limit(1)
        ).first()
        if existing is not None:
            return False
    now = datetime.now(UTC)
    bind.execute(
        outbox_events.insert().values(
            id=uuid.uuid4(),
            topic=topic,
            payload=payload,
            dedupe_key=dedupe_key,
            attempts=0,
            available_at=now,
            published_at=None,
            last_error=None,
            created_at=now,
        )
    )
    return True


def _instruction_dedupe_key(
    topic: str, *, gateway_payment_id: str | None, payment_id
) -> str:
    charge = (
        f"charge:{gateway_payment_id}"
        if gateway_payment_id
        else f"payment:{payment_id}"
    )
    return f"{topic}:{charge}"


def _invoice_totals(bind) -> dict:
    return {
        row["id"]: {"total_paise": row["total_paise"], "currency": row["currency"]}
        for row in _as_dicts(bind.execute(sa.select(bookings)))
    }


# ── data repair ────────────────────────────────────────────────────────────


def _preserve_extra_captures(bind) -> None:
    """Keep one captured row per booking; queue the rest for reconciliation.

    The retained (canonical) legacy settlement also needs an operator signal
    when its real gateway amount is unknown or differs from the invoice. That
    signal is a separate ``payment.reconciliation_required`` event: it never
    invents a gateway amount, it records the expected invoice value and asks a
    human to verify the gateway. Extra charges are queued first so that, when
    two rows share one gateway charge, the single event still references both
    database rows via ``canonical_payment_id``.
    """
    invoices = _invoice_totals(bind)
    rows = _as_dicts(
        bind.execute(sa.select(payments).where(payments.c.status == "captured"))
    )
    by_booking: dict = defaultdict(list)
    for row in rows:
        by_booking[row["booking_id"]].append(row)

    for booking_id, group in by_booking.items():
        invoice = invoices.get(booking_id, {})
        canonical = min(group, key=lambda row: _capture_rank(row, invoice))

        # 1. Queue every genuinely extra captured row first.
        for row in group:
            if row["id"] == canonical["id"]:
                continue
            same_gateway_charge = bool(canonical["gateway_payment_id"]) and (
                row["gateway_payment_id"] == canonical["gateway_payment_id"]
            )
            topic = (
                "payment.reconciliation_required"
                if same_gateway_charge
                else "payment.refund_required"
            )
            bind.execute(
                sa.update(payments)
                .where(payments.c.id == row["id"])
                .values(
                    status="refund_pending",
                    failure_reason="legacy_duplicate_capture",
                    manual_reconciliation_required=True,
                )
            )
            _queue_outbox(
                bind,
                topic=topic,
                dedupe_key=_instruction_dedupe_key(
                    topic,
                    gateway_payment_id=row["gateway_payment_id"],
                    payment_id=row["id"],
                ),
                payload={
                    "payment_id": str(row["id"]),
                    "booking_id": str(booking_id),
                    "gateway_order_id": row["gateway_order_id"],
                    "gateway_payment_id": row["gateway_payment_id"],
                    # No independently verified gateway amount exists for a
                    # legacy row, so keep the expected invoice amount separate.
                    "amount_paise": invoice.get(
                        "total_paise", row["amount_paise"]
                    ),
                    "currency": invoice.get("currency", row["currency"]),
                    "expected_amount_paise": invoice.get(
                        "total_paise", row["amount_paise"]
                    ),
                    "expected_currency": invoice.get("currency", row["currency"]),
                    "payment_amount_paise": row["amount_paise"],
                    "payment_currency": row["currency"],
                    "gateway_amount_paise": None,
                    "gateway_currency": None,
                    "amount_source": "invoice_expected",
                    "manual_reconciliation_required": True,
                    "reason": "legacy_duplicate_capture",
                    "canonical_payment_id": str(canonical["id"]),
                    "duplicate_gateway_payment_id": same_gateway_charge,
                    "refund_executed": False,
                },
            )

        # 2. Decide whether the retained settlement itself needs a human.
        if canonical["method"] not in {"razorpay", "qr"}:
            continue
        gateway_amount_known = canonical["gateway_amount_paise"] is not None
        effective_amount = (
            canonical["gateway_amount_paise"]
            if gateway_amount_known
            else canonical["amount_paise"]
        )
        effective_currency = (
            canonical["gateway_currency"]
            if canonical["gateway_currency"] is not None
            else canonical["currency"]
        )
        amount_matches = effective_amount == invoice.get(
            "total_paise", canonical["amount_paise"]
        ) and effective_currency == invoice.get("currency", canonical["currency"])
        if gateway_amount_known and amount_matches:
            continue

        bind.execute(
            sa.update(payments)
            .where(payments.c.id == canonical["id"])
            .values(manual_reconciliation_required=True)
        )
        reason = (
            "legacy_gateway_amount_unknown"
            if amount_matches
            else "legacy_gateway_amount_mismatch"
        )
        topic = "payment.reconciliation_required"
        _queue_outbox(
            bind,
            topic=topic,
            dedupe_key=_instruction_dedupe_key(
                topic,
                gateway_payment_id=canonical["gateway_payment_id"],
                payment_id=canonical["id"],
            ),
            payload={
                "payment_id": str(canonical["id"]),
                "booking_id": str(booking_id),
                "gateway_order_id": canonical["gateway_order_id"],
                "gateway_payment_id": canonical["gateway_payment_id"],
                "amount_paise": invoice.get(
                    "total_paise", canonical["amount_paise"]
                ),
                "currency": invoice.get("currency", canonical["currency"]),
                "expected_amount_paise": invoice.get(
                    "total_paise", canonical["amount_paise"]
                ),
                "expected_currency": invoice.get(
                    "currency", canonical["currency"]
                ),
                "payment_amount_paise": canonical["amount_paise"],
                "payment_currency": canonical["currency"],
                "gateway_amount_paise": canonical["gateway_amount_paise"],
                "gateway_currency": canonical["gateway_currency"],
                "amount_source": (
                    "gateway" if gateway_amount_known else "invoice_expected"
                ),
                "amount_matches_invoice": amount_matches,
                "manual_reconciliation_required": True,
                "reason": reason,
                "refund_executed": False,
            },
        )


def _demote_duplicate_active(bind) -> None:
    """Fail only safe duplicate attempts; captured rows are never demoted."""
    rows = _as_dicts(
        bind.execute(
            sa.select(payments).where(
                payments.c.status.in_(("created", "pending", "captured"))
            )
        )
    )
    by_booking: dict = defaultdict(list)
    for row in rows:
        by_booking[row["booking_id"]].append(row)

    for group in by_booking.values():
        keeper = min(group, key=_active_rank)
        for row in group:
            if row["id"] == keeper["id"] or row["status"] == "captured":
                continue
            bind.execute(
                sa.update(payments)
                .where(payments.c.id == row["id"])
                .values(status="failed", failure_reason="duplicate_active_cleaned")
            )


def _dedupe_gateway_identifier(bind, column_name: str) -> None:
    """Clear a duplicate gateway id only after recording both sides durably."""
    column = payments.c[column_name]
    rows = _as_dicts(
        bind.execute(sa.select(payments).where(column.is_not(None)))
    )
    by_gateway: dict = defaultdict(list)
    for row in rows:
        by_gateway[row[column_name]].append(row)

    for gateway_id, group in by_gateway.items():
        if len(group) < 2:
            continue
        keeper = min(group, key=_gateway_rank)
        for row in group:
            if row["id"] == keeper["id"]:
                continue
            _queue_outbox(
                bind,
                topic="payment.gateway_id_conflict",
                dedupe_key=(
                    f"payment.gateway_id_conflict:{column_name}:"
                    f"{gateway_id}:{row['id']}"
                ),
                payload={
                    "field": column_name,
                    "gateway_id": gateway_id,
                    "payment_id": str(row["id"]),
                    "booking_id": str(row["booking_id"]),
                    "payment_status": row["status"],
                    "amount_paise": row["amount_paise"],
                    "currency": row["currency"],
                    "gateway_order_id": row["gateway_order_id"],
                    "gateway_payment_id": row["gateway_payment_id"],
                    "kept_payment_id": str(keeper["id"]),
                    "kept_booking_id": str(keeper["booking_id"]),
                    "kept_status": keeper["status"],
                    "action": "identifier_released",
                    "manual_reconciliation_required": True,
                    "refund_executed": False,
                },
            )
            values = {column_name: None}
            if row["status"] == "captured":
                # The captured money still stands, but its evidence is now
                # split between this row and the durable conflict event.
                values["manual_reconciliation_required"] = True
            bind.execute(
                sa.update(payments).where(payments.c.id == row["id"]).values(**values)
            )


# ── migration ──────────────────────────────────────────────────────────────


def upgrade() -> None:
    # 1. Add settlement evidence and lifecycle CHECK constraints first so the
    #    data repair can write to the new columns.
    status_list = ", ".join(f"'{value}'" for value in PAYMENT_STATUSES)
    method_list = ", ".join(f"'{value}'" for value in PAYMENT_METHODS)
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("gateway_amount_paise", sa.Integer(), nullable=True)
        )
        batch_op.add_column(
            sa.Column("gateway_currency", sa.String(length=3), nullable=True)
        )
        batch_op.add_column(
            sa.Column(
                "gateway_captured_at",
                sa.DateTime(timezone=True),
                nullable=True,
            )
        )
        batch_op.add_column(
            sa.Column(
                "manual_reconciliation_required",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            )
        )
        batch_op.create_check_constraint(
            op.f("ck_payments_status_valid"), f"status IN ({status_list})"
        )
        batch_op.create_check_constraint(
            op.f("ck_payments_method_valid"), f"method IN ({method_list})"
        )

    # Durable dedupe identity for outbox work that must exist at most once per
    # real-world incident (for example one refund instruction per gateway
    # charge). Existing rows stay NULL.
    op.add_column(
        "outbox_events",
        sa.Column("dedupe_key", sa.String(length=255), nullable=True),
    )

    # 2. Repair legacy rows before enforcing the new invariants.
    bind = op.get_bind()
    _preserve_extra_captures(bind)
    _demote_duplicate_active(bind)
    _dedupe_gateway_identifier(bind, "gateway_order_id")
    _dedupe_gateway_identifier(bind, "gateway_payment_id")

    op.create_index(
        "uq_outbox_events_dedupe_key",
        "outbox_events",
        ["dedupe_key"],
        unique=True,
        postgresql_where=sa.text("dedupe_key IS NOT NULL"),
        sqlite_where=sa.text("dedupe_key IS NOT NULL"),
    )

    # 3. Replace the non-unique gateway lookups with partial unique indexes.
    op.drop_index("ix_payments_gateway_order_id", table_name="payments")
    op.drop_index("ix_payments_gateway_payment_id", table_name="payments")
    op.create_index(
        "uq_payments_gateway_order_id",
        "payments",
        ["gateway_order_id"],
        unique=True,
        postgresql_where=sa.text("gateway_order_id IS NOT NULL"),
        sqlite_where=sa.text("gateway_order_id IS NOT NULL"),
    )
    op.create_index(
        "uq_payments_gateway_payment_id",
        "payments",
        ["gateway_payment_id"],
        unique=True,
        postgresql_where=sa.text("gateway_payment_id IS NOT NULL"),
        sqlite_where=sa.text("gateway_payment_id IS NOT NULL"),
    )

    # 4. At most one active or settled payment per booking.
    op.create_index(
        "uq_payments_active_booking",
        "payments",
        ["booking_id"],
        unique=True,
        postgresql_where=sa.text(ACTIVE_PREDICATE),
        sqlite_where=sa.text(ACTIVE_PREDICATE),
    )

    # 5. Durable webhook event identity (also prevents duplicate processing).
    webhook_status_list = ", ".join(f"'{value}'" for value in WEBHOOK_STATUSES)
    op.create_table(
        "payment_webhook_events",
        sa.Column("event_id", sa.String(length=120), nullable=False),
        sa.Column("event_type", sa.String(length=80), nullable=False),
        sa.Column("gateway_order_id", sa.String(length=120), nullable=True),
        sa.Column("gateway_payment_id", sa.String(length=120), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("outcome", sa.String(length=64), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            f"status IN ({webhook_status_list})",
            name=op.f("ck_payment_webhook_events_status_valid"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_webhook_events")),
    )
    with op.batch_alter_table("payment_webhook_events", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_payment_webhook_events_event_id"),
            ["event_id"],
            unique=True,
        )
        batch_op.create_index(
            batch_op.f("ix_payment_webhook_events_gateway_order_id"),
            ["gateway_order_id"],
            unique=False,
        )
        batch_op.create_index(
            batch_op.f("ix_payment_webhook_events_status"),
            ["status"],
            unique=False,
        )


def downgrade() -> None:
    with op.batch_alter_table("payment_webhook_events", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_payment_webhook_events_status"))
        batch_op.drop_index(batch_op.f("ix_payment_webhook_events_gateway_order_id"))
        batch_op.drop_index(batch_op.f("ix_payment_webhook_events_event_id"))

    op.drop_table("payment_webhook_events")

    op.drop_index("uq_outbox_events_dedupe_key", table_name="outbox_events")
    op.drop_column("outbox_events", "dedupe_key")

    op.drop_index("uq_payments_active_booking", table_name="payments")
    op.drop_index("uq_payments_gateway_payment_id", table_name="payments")
    op.drop_index("uq_payments_gateway_order_id", table_name="payments")

    op.create_index(
        "ix_payments_gateway_order_id",
        "payments",
        ["gateway_order_id"],
        unique=False,
    )
    op.create_index(
        "ix_payments_gateway_payment_id",
        "payments",
        ["gateway_payment_id"],
        unique=False,
    )

    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.drop_constraint(op.f("ck_payments_status_valid"), type_="check")
        batch_op.drop_constraint(op.f("ck_payments_method_valid"), type_="check")
        batch_op.drop_column("manual_reconciliation_required")
        batch_op.drop_column("gateway_captured_at")
        batch_op.drop_column("gateway_currency")
        batch_op.drop_column("gateway_amount_paise")
