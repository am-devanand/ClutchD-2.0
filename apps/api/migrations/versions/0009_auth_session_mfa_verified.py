"""record per-session MFA verification state on auth_sessions

Revision ID: 0009_auth_session_mfa_verified
Revises: 0008_deployment_identity
Create Date: 2026-12-16 14:00:00.000000

Admin assurance previously trusted ``users.mfa_enabled`` alone: refresh
rotation minted ``mfa=user.mfa_enabled``, silently upgrading a session that
had logged in before MFA enrolment. This adds the server-side, per-session
flag that is set only when a login completes a TOTP challenge. Existing rows
are backfilled ``false`` — no pre-existing session is upgraded by the
migration, and affected users simply log in again with password + TOTP.

The downgrade drops the column. That cannot silently restore MFA trust:
re-upgrading backfills ``false`` again, and tokens minted while the column
was absent carry a claim that ``get_auth`` no longer accepts without the
matching session flag.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_auth_session_mfa_verified"
down_revision: str | None = "0008_deployment_identity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "auth_sessions",
        sa.Column(
            "mfa_verified",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("auth_sessions", "mfa_verified")
