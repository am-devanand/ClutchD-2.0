"""record the deployment identity inside the database

Revision ID: 0008_deployment_identity
Revises: 0007_payment_checkout_sessions
Create Date: 2026-12-16 12:00:00.000000

``DEPLOYMENT_ENV`` is process configuration that an operator can override on a
command line, so it cannot be the only protection in front of an operation that
grants a first administrator. This singleton row is the database's own,
persistent identity. It is created empty: a newly provisioned database has no
identity until an operator runs the one-time initialisation command, and the
first-admin bootstrap refuses to run while it is missing. The row is never
updated by the bootstrap, so a production database cannot be relabelled as
staging by a later bootstrap attempt.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_deployment_identity"
down_revision: str | None = "0007_payment_checkout_sessions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "deployment_identity",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("environment", sa.String(length=16), nullable=False),
        sa.Column("initialized_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("initialized_by", sa.String(length=120), nullable=True),
        sa.CheckConstraint(
            "id = 1",
            name=op.f("ck_deployment_identity_singleton_row"),
        ),
        sa.CheckConstraint(
            "environment IN ('staging', 'production')",
            name=op.f("ck_deployment_identity_environment_valid"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_deployment_identity")),
    )


def downgrade() -> None:
    op.drop_table("deployment_identity")
