"""manual QR settlement: persist the admin-verified bank/UPI reference

Revision ID: 0003_manual_qr_reference
Revises: 0002_payment_integrity
Create Date: 2026-12-03 10:00:00.000000

QR/UPI intents are settled manually by an admin after verifying the transfer.
The bank/UPI reference is durable evidence and must be distinguishable from a
Razorpay gateway payment id (which drives gateway refunds), so it gets its own
nullable column. Existing rows stay NULL; cash and Razorpay payments never set
it. Downgrade drops only this evidence column.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_manual_qr_reference"
down_revision: str | None = "0002_payment_integrity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("manual_reference", sa.String(length=120), nullable=True)
        )


def downgrade() -> None:
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.drop_column("manual_reference")
