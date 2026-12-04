"""unique normalized manual reference + bounded webhook retry bookkeeping

Revision ID: 0004_manual_reference_retry
Revises: 0003_manual_qr_reference
Create Date: 2026-12-03 12:00:00.000000

Freebuff identified that one real UPI/bank transfer could settle several
bookings. The application now claims a case/whitespace-normalized reference for
each manual QR settlement. This migration makes that invariant structural:

* adds ``payments.manual_reference_normalized``;
* repairs historical duplicates *before* the unique index exists. One row keeps
  the canonical reference (earliest settlement); the others keep their original
  ``manual_reference`` untouched, get a NULL normalized form, are marked
  ``manual_reconciliation_required`` and are reported through the outbox. No
  evidence is deleted or rewritten;
* creates the partial unique index ``uq_payments_manual_reference_normalized``;
* adds delivery bookkeeping (``attempts``/``last_seen_at``) to
  ``payment_webhook_events`` so unmatched webhooks can be retried for a bounded
  window and then closed as terminal ``unknown_order``.

Downgrade drops only this migration's columns and index. The duplicate report
rows stay in the outbox as durable history.
"""

from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0004_manual_reference_retry"
down_revision: str | None = "0003_manual_qr_reference"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DUPLICATE_TOPIC = "payment.manual_reference_duplicate"

log = logging.getLogger("alembic.runtime.migration")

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


def _normalize(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = " ".join(value.split()).casefold()
    return normalized or None


def _sort_time(value) -> str:
    return "" if value is None else str(value)


def _repair_duplicate_references(bind) -> None:
    """Keep one canonical owner per reference and report the rest durably.

    The repair is idempotent: it runs again whenever this revision is
    re-applied (``downgrade`` followed by ``upgrade``), and duplicate reports
    are durable evidence that survive the downgrade. Each report therefore has
    a deterministic dedupe key derived from the affected payment, and an
    already reported payment is not reported twice.
    """
    rows = [
        dict(row._mapping)
        for row in bind.execute(
            sa.text(
                "SELECT id, booking_id, manual_reference, manual_reference_normalized, "
                "created_at FROM payments WHERE manual_reference IS NOT NULL"
            )
        )
    ]

    groups: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        normalized = _normalize(row["manual_reference"])
        if normalized is not None:
            groups[normalized].append(row)

    now = datetime.now(UTC)
    for normalized, group in groups.items():
        ordered = sorted(
            group, key=lambda row: (_sort_time(row["created_at"]), str(row["id"]))
        )
        keeper = ordered[0]
        bind.execute(
            sa.text(
                "UPDATE payments SET manual_reference_normalized = :normalized "
                "WHERE id = :id"
            ),
            {"normalized": normalized, "id": keeper["id"]},
        )
        log.info(
            "manual reference %r has %d legacy owner(s); keeping payment %s",
            normalized,
            len(ordered),
            keeper["id"],
        )
        for duplicate in ordered[1:]:
            # The original reference stays exactly as entered; only the
            # canonical claim is released and the row is flagged for a human.
            bind.execute(
                sa.text(
                    "UPDATE payments SET manual_reference_normalized = NULL, "
                    "manual_reconciliation_required = :required WHERE id = :id"
                ),
                {"required": True, "id": duplicate["id"]},
            )
            dedupe_key = f"{DUPLICATE_TOPIC}:{duplicate['id']}"
            already_reported = bind.execute(
                sa.text("SELECT 1 FROM outbox_events WHERE dedupe_key = :k LIMIT 1"),
                {"k": dedupe_key},
            ).scalar()
            if already_reported:
                # A previous application of this revision already recorded the
                # evidence and the row survives the downgrade. Re-reporting it
                # would violate uq_outbox_events_dedupe_key.
                log.info(
                    "duplicate reference for payment %s already reported",
                    duplicate["id"],
                )
                continue
            bind.execute(
                outbox_events.insert().values(
                    id=uuid.uuid4(),
                    topic=DUPLICATE_TOPIC,
                    payload={
                        "payment_id": str(duplicate["id"]),
                        "booking_id": str(duplicate["booking_id"]),
                        "kept_payment_id": str(keeper["id"]),
                        "manual_reference": duplicate["manual_reference"],
                        "kept_manual_reference": keeper["manual_reference"],
                        "normalized_reference": normalized,
                        "reason": "duplicate_manual_reference",
                        "manual_reconciliation_required": True,
                        "refund_executed": False,
                    },
                    dedupe_key=dedupe_key,
                    attempts=0,
                    available_at=now,
                    created_at=now,
                )
            )


def upgrade() -> None:
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "manual_reference_normalized", sa.String(length=120), nullable=True
            )
        )

    with op.batch_alter_table("payment_webhook_events", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "attempts", sa.Integer(), nullable=False, server_default=sa.text("0")
            )
        )
        batch_op.add_column(
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True)
        )

    _repair_duplicate_references(op.get_bind())

    op.create_index(
        "uq_payments_manual_reference_normalized",
        "payments",
        ["manual_reference_normalized"],
        unique=True,
        postgresql_where=sa.text("manual_reference_normalized IS NOT NULL"),
        sqlite_where=sa.text("manual_reference_normalized IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_payments_manual_reference_normalized",
        table_name="payments",
        postgresql_where=sa.text("manual_reference_normalized IS NOT NULL"),
        sqlite_where=sa.text("manual_reference_normalized IS NOT NULL"),
    )
    with op.batch_alter_table("payment_webhook_events", schema=None) as batch_op:
        batch_op.drop_column("last_seen_at")
        batch_op.drop_column("attempts")
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.drop_column("manual_reference_normalized")
