"""First-administrator bootstrap.

The normal admin path is an existing administrator granting the role through
``POST /admin/users/{id}/roles``. That cannot work on a fresh deployment, so this
module provides the one deliberate exception:

* the process must report ``DEPLOYMENT_ENV=staging`` **and** the database must
  carry its own ``staging`` identity row; either check alone is not enough;
* the target must be an exact, existing, active account with MFA already
  enabled — this module has no parameter that can relax that requirement;
* it refuses if any administrator already exists, so a second run cannot grant
  a second first admin;
* the role grant and its audit row are written in one transaction, and on
  PostgreSQL a transaction-scoped advisory lock serialises concurrent attempts.

No password, TOTP secret or other credential is accepted here: the operator
authenticates the account through the normal login/MFA flow, then grants it the
role out of band.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, RoleAssignment, User
from app.services.auth import normalize_email
from app.services.deployment_identity import (
    DeploymentIdentityError,
    require_staging_database,
)


class AdminBootstrapError(Exception):
    """A refusal with a stable code for the CLI and tests."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class AdminBootstrapResult:
    user_id: uuid.UUID
    email: str


#: Stable 64-bit key for ``pg_advisory_xact_lock``. All bootstrap attempts must
#: use the same value or two operators could both observe "no admin".
ADMIN_BOOTSTRAP_LOCK_KEY = 0x434C55544348_0002


async def _serialize_bootstrap(session: AsyncSession) -> None:
    """Serialise concurrent bootstraps for the rest of the transaction.

    PostgreSQL is the only supported deployment database. SQLite is used by
    tests and local development, where a single process and SQLite's write lock
    already serialize the operation.
    """
    bind = session.get_bind()
    if bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:key)"),
            {"key": ADMIN_BOOTSTRAP_LOCK_KEY},
        )


async def bootstrap_admin(
    session: AsyncSession,
    *,
    email: str,
    deployment_env: str,
) -> AdminBootstrapResult:
    """Grant the first ``admin`` role to an existing staging user.

    The caller owns the transaction: it must commit on success and roll back on
    :class:`AdminBootstrapError`. The audit row is added to the same session, so
    it cannot be separated from the role grant. MFA is mandatory and cannot be
    disabled by a caller; production rejects ``ADMIN_MFA_REQUIRED=false`` at
    configuration load.
    """
    if deployment_env != "staging":
        raise AdminBootstrapError(
            "wrong_environment",
            "Admin bootstrap is only allowed when DEPLOYMENT_ENV=staging "
            f"(this process reports {deployment_env!r})",
        )

    # The database's own identity is an independent guard against an operator
    # overriding DEPLOYMENT_ENV on the command line. Missing, unknown and
    # production identities all fail closed before anything is written.
    try:
        identity = await require_staging_database(session)
    except DeploymentIdentityError as exc:
        raise AdminBootstrapError(exc.code, exc.message) from exc

    normalized = normalize_email(email)
    if not normalized:
        raise AdminBootstrapError("invalid_email", "An exact account email is required")

    await _serialize_bootstrap(session)

    existing_admin = await session.scalar(
        select(RoleAssignment.id).where(RoleAssignment.role == "admin").limit(1)
    )
    if existing_admin is not None:
        raise AdminBootstrapError(
            "admin_exists",
            "An administrator already exists; use the admin API to grant further roles",
        )

    user = (
        await session.execute(
            select(User).where(User.email == normalized).with_for_update()
        )
    ).scalar_one_or_none()
    if user is None:
        raise AdminBootstrapError(
            "user_not_found", f"No account exists with the exact email {normalized!r}"
        )
    if not user.is_active:
        raise AdminBootstrapError("user_inactive", "The target account is disabled")
    if not user.mfa_enabled:
        raise AdminBootstrapError(
            "mfa_required",
            "The target account must enable MFA before it can become an administrator",
        )

    session.add(RoleAssignment(user_id=user.id, role="admin"))
    session.add(
        AuditLog(
            actor_user_id=None,
            action="admin.bootstrap",
            entity_type="user",
            entity_id=str(user.id),
            payload={
                "email": normalized,
                "deployment_env": deployment_env,
                "database_environment": identity.environment,
                "via": "cli",
                "mfa_enabled": bool(user.mfa_enabled),
            },
        )
    )
    await session.flush()
    return AdminBootstrapResult(user_id=user.id, email=normalized)
