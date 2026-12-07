"""add an idempotency key to booking creation

Revision ID: 0006_booking_client_request
Revises: 0005_duplicate_reference_reason
Create Date: 2026-12-06 12:00:00.000000

A customer can tap "Confirm booking" twice before the first response lands.
The mobile client guards against it, but a retried request (or a flaky network
retry) must also be safe at the server. ``client_request_id`` is an optional,
client-generated identifier scoped to the customer; the unique constraint makes
the second insert fail and lets the service return the original booking.

The column is nullable so every historical row and every client that does not
send the key keeps working. SQLite allows multiple NULLs in a unique
constraint, so no backfill is needed.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_booking_client_request"
down_revision: str | None = "0005_duplicate_reference_reason"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("client_request_id", sa.String(length=64), nullable=True)
        )
        batch_op.create_unique_constraint(
            "customer_booking_request",
            ["customer_id", "client_request_id"],
        )


def downgrade() -> None:
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.drop_constraint("customer_booking_request", type_="unique")
        batch_op.drop_column("client_request_id")
