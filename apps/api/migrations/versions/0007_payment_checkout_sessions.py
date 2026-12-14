"""add single-use hosted checkout sessions for native Razorpay checkout

Revision ID: 0007_payment_checkout_sessions
Revises: 0006_booking_client_request
Create Date: 2026-12-14 12:00:00.000000

The native Customer app cannot use the authenticated Web booking page as a
checkout surface. This table stores a short-lived, single-use browser capability
bound to one server-created Razorpay payment intent. Only the SHA-256 hash of
the opaque token is persisted; the raw token exists only in the checkout URL
returned once to the authenticated app.

The row copies the amount/currency snapshot so the public page never has to
calculate or accept an amount. Creation and exchange both follow the existing
booking -> payment lock order. Downgrade drops only this table.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_payment_checkout_sessions"
down_revision: str | None = "0006_booking_client_request"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "payment_checkout_sessions",
        sa.Column("payment_id", sa.Uuid(), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("method", sa.String(length=20), nullable=False),
        sa.Column("amount_paise", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "amount_paise > 0",
            name=op.f("ck_payment_checkout_sessions_amount_positive"),
        ),
        sa.CheckConstraint(
            "method = 'razorpay'",
            name=op.f("ck_payment_checkout_sessions_method_razorpay"),
        ),
        sa.ForeignKeyConstraint(
            ["booking_id"],
            ["bookings.id"],
            name=op.f("fk_payment_checkout_sessions_booking_id_bookings"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["users.id"],
            name=op.f("fk_payment_checkout_sessions_customer_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["payments.id"],
            name=op.f("fk_payment_checkout_sessions_payment_id_payments"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_checkout_sessions")),
        sa.UniqueConstraint(
            "token_hash", name=op.f("uq_payment_checkout_sessions_token_hash")
        ),
    )
    with op.batch_alter_table("payment_checkout_sessions", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_payment_checkout_sessions_booking_id"),
            ["booking_id"],
            unique=False,
        )
        batch_op.create_index(
            batch_op.f("ix_payment_checkout_sessions_customer_id"),
            ["customer_id"],
            unique=False,
        )
        batch_op.create_index(
            batch_op.f("ix_payment_checkout_sessions_expires_at"),
            ["expires_at"],
            unique=False,
        )
        batch_op.create_index(
            batch_op.f("ix_payment_checkout_sessions_payment_id"),
            ["payment_id"],
            unique=False,
        )


def downgrade() -> None:
    with op.batch_alter_table("payment_checkout_sessions", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_payment_checkout_sessions_payment_id"))
        batch_op.drop_index(batch_op.f("ix_payment_checkout_sessions_expires_at"))
        batch_op.drop_index(batch_op.f("ix_payment_checkout_sessions_customer_id"))
        batch_op.drop_index(batch_op.f("ix_payment_checkout_sessions_booking_id"))
    op.drop_table("payment_checkout_sessions")
