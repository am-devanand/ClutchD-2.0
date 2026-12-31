"""Add traceable manual/gateway refund evidence columns and uniqueness constraint.

Revision ID: 0011_payment_refund_evidence
Revises: 0010_kyc_evidence_lifecycle
Create Date: 2026-12-31
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011_payment_refund_evidence"
down_revision = "0010_kyc_evidence_lifecycle"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("refund_reference", sa.String(length=120), nullable=True)
        )
        batch_op.add_column(
            sa.Column(
                "refund_reference_normalized", sa.String(length=120), nullable=True
            )
        )
        batch_op.add_column(
            sa.Column("refund_source", sa.String(length=32), nullable=True)
        )
        batch_op.add_column(
            sa.Column("refund_attested_by_user_id", sa.Uuid(), nullable=True)
        )
        batch_op.create_foreign_key(
            op.f("fk_payments_refund_attested_by_user_id_users"),
            "users",
            ["refund_attested_by_user_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_check_constraint(
            op.f("ck_payments_refund_source_valid"),
            "refund_source IS NULL OR refund_source IN "
            "('manual_attestation', 'gateway_verified')",
        )
    op.create_index(
        "uq_payments_refund_reference_normalized",
        "payments",
        ["refund_reference_normalized"],
        unique=True,
        postgresql_where=sa.text("refund_reference_normalized IS NOT NULL"),
        sqlite_where=sa.text("refund_reference_normalized IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_payments_refund_reference_normalized", table_name="payments")
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.drop_constraint(
            op.f("ck_payments_refund_source_valid"), type_="check"
        )
        batch_op.drop_constraint(
            op.f("fk_payments_refund_attested_by_user_id_users"),
            type_="foreignkey",
        )
        batch_op.drop_column("refund_attested_by_user_id")
        batch_op.drop_column("refund_source")
        batch_op.drop_column("refund_reference_normalized")
        batch_op.drop_column("refund_reference")
