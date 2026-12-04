"""persist the reconciliation reason for migration-repaired duplicate references

Revision ID: 0005_duplicate_reference_reason
Revises: 0004_manual_reference_retry
Create Date: 2026-12-04 15:00:00.000000

``0004`` repaired historical duplicate manual UPI/bank references by keeping one
canonical owner, setting ``manual_reconciliation_required = true`` on the other
rows and writing one ``payment.manual_reference_duplicate`` outbox report per
duplicate. It deliberately left ``payments.failure_reason`` untouched, so the
admin queue could not show a persistent, localised reason for those rows.

``failure_reason`` is a nullable ``VARCHAR(255)`` with no CHECK constraint, and
``duplicate_manual_reference`` is already a canonical
``payment_failure_reasons`` id in ``packages/domain/taxonomy.json``. No schema
change or new enum value is needed; this revision only backfills that reason on
rows that have durable duplicate-report evidence and are still flagged for
manual reconciliation. No other payment field is changed.

Downgrade clears the reason only on the same evidenced rows and only when it is
still ``duplicate_manual_reference``. Outbox evidence, ownership and the
reconciliation flag survive.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_duplicate_reference_reason"
down_revision: str | None = "0004_manual_reference_retry"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DUPLICATE_TOPIC = "payment.manual_reference_duplicate"
REASON = "duplicate_manual_reference"

outbox_events = sa.table(
    "outbox_events",
    sa.column("topic", sa.String()),
    sa.column("payload", sa.JSON()),
)

payments = sa.table(
    "payments",
    sa.column("id", sa.Uuid()),
    sa.column("failure_reason", sa.String()),
    sa.column("manual_reconciliation_required", sa.Boolean()),
)


def _repaired_duplicate_ids(bind) -> list[uuid.UUID]:
    rows = bind.execute(
        sa.select(outbox_events.c.payload).where(
            outbox_events.c.topic == DUPLICATE_TOPIC
        )
    ).scalars()
    ids: list[uuid.UUID] = []
    for payload in rows:
        if not isinstance(payload, dict):
            continue
        value = payload.get("payment_id")
        if not isinstance(value, str):
            continue
        try:
            ids.append(uuid.UUID(value))
        except (ValueError, AttributeError):
            continue
    return ids


def upgrade() -> None:
    bind = op.get_bind()
    ids = _repaired_duplicate_ids(bind)
    if not ids:
        return
    bind.execute(
        sa.update(payments)
        .where(
            payments.c.id.in_(ids),
            payments.c.manual_reconciliation_required.is_(True),
        )
        .values(failure_reason=REASON)
    )


def downgrade() -> None:
    bind = op.get_bind()
    ids = _repaired_duplicate_ids(bind)
    if not ids:
        return
    bind.execute(
        sa.update(payments)
        .where(
            payments.c.id.in_(ids),
            payments.c.failure_reason == REASON,
        )
        .values(failure_reason=None)
    )
