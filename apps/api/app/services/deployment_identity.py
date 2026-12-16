"""Persistent, database-side deployment identity.

``DEPLOYMENT_ENV`` is process configuration. An operator can override it on a
command line, so on its own it cannot protect a destructive operation. This
module adds a second, independent guard that lives inside the database:

* a freshly provisioned database has **no** identity row, and every guarded
  operation fails closed until an operator records one;
* the row is written once by ``python -m app.cli.init_deployment_identity`` and
  is never updated afterwards, so no later command can relabel a production
  database as staging;
* staging initialisation refuses a database that already holds application
  data, so an established production database cannot be claimed as staging;
* readers treat a missing row, an unknown value or a mismatch as a refusal.

The database the process is connected to is displayed as
``host:port/database (sha256:…)``. The fingerprint is derived from those three
non-secret parts only: the URL, its user, password and query parameters are
never logged or printed.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

from sqlalchemy import func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.models import AuditLog, DeploymentIdentity, User

#: Values the database identity may hold. Anything else fails closed.
IDENTITY_ENVIRONMENTS = ("staging", "production")

#: Stable 64-bit key for ``pg_advisory_xact_lock``. Every initialisation attempt
#: must use the same value or two operators could both observe "no identity".
INIT_IDENTITY_LOCK_KEY = 0x434C55544348_0003


class DeploymentIdentityError(Exception):
    """A refusal with a stable code for the CLI and tests."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class DatabaseTarget:
    """Non-secret description of the database a process is connected to."""

    host: str
    port: int | None
    database: str
    fingerprint: str

    @property
    def identifier(self) -> str:
        return f"{self.host}:{self.port or 'default'}/{self.database}"

    def describe(self) -> str:
        return f"{self.identifier} (sha256:{self.fingerprint})"


def database_target(settings: Settings) -> DatabaseTarget:
    """Describe the configured database without exposing credentials."""
    url = make_url(settings.database_url_async)
    host = url.host or "local"
    database = url.database or "unknown"
    fingerprint = hashlib.sha256(
        f"{host}|{url.port or ''}|{database}".encode()
    ).hexdigest()[:12]
    return DatabaseTarget(
        host=host,
        port=url.port,
        database=database,
        fingerprint=fingerprint,
    )


async def _serialize_initialization(session: AsyncSession) -> None:
    """Serialise concurrent first writes on PostgreSQL.

    SQLite is used by tests and local development only, where a single writer
    already serialises the insert.
    """
    bind = session.get_bind()
    if bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:key)"),
            {"key": INIT_IDENTITY_LOCK_KEY},
        )


async def read_deployment_identity(session: AsyncSession) -> DeploymentIdentity:
    """Return the recorded identity, or fail closed.

    A missing row means the deployment was never initialised; an unrecognised
    value means the row was written outside the supported procedure. Neither may
    be guessed at, and neither is treated as staging.
    """
    identity = await session.get(DeploymentIdentity, 1)
    if identity is None:
        raise DeploymentIdentityError(
            "deployment_identity_missing",
            "This database has no deployment identity. Initialise it once on a "
            "newly provisioned database before using staging operations.",
        )
    if identity.environment not in IDENTITY_ENVIRONMENTS:
        raise DeploymentIdentityError(
            "deployment_identity_unknown",
            "This database reports an unrecognised deployment identity "
            f"{identity.environment!r}; refusing to proceed.",
        )
    return identity


async def require_staging_database(session: AsyncSession) -> DeploymentIdentity:
    """Return the identity only when the database itself is staging."""
    identity = await read_deployment_identity(session)
    if identity.environment != "staging":
        raise DeploymentIdentityError(
            "database_not_staging",
            "This database is marked "
            f"{identity.environment!r}; staging operations are refused.",
        )
    return identity


async def initialize_deployment_identity(
    session: AsyncSession,
    *,
    environment: str,
    process_environment: str,
    operator: str | None,
    target: DatabaseTarget,
) -> DeploymentIdentity:
    """Record the identity once, on a newly provisioned database.

    This is deliberately separate from the admin bootstrap: it cannot be invoked
    as a bootstrap option and it refuses to change an existing identity, so an
    already-identified or already-populated database cannot be relabelled
    through it. Staging initialisation additionally refuses a database that
    already contains users. It cannot by itself prove an empty database really
    is staging if the calling process is misconfigured; the runbook requires an
    independently verified provisioning record before this is run.
    """
    if environment not in IDENTITY_ENVIRONMENTS:
        raise DeploymentIdentityError(
            "unknown_environment",
            f"{environment!r} is not a supported deployment environment",
        )
    # The environment is recorded from the deployment's loaded configuration,
    # not from a command-line override; the explicit argument must agree with it.
    if process_environment != environment:
        raise DeploymentIdentityError(
            "environment_mismatch",
            "The process reports DEPLOYMENT_ENV="
            f"{process_environment!r} but the requested identity is "
            f"{environment!r}. Fix the deployment configuration; do not override "
            "it on the command line.",
        )

    await _serialize_initialization(session)

    existing = await session.get(DeploymentIdentity, 1)
    if existing is not None:
        raise DeploymentIdentityError(
            "deployment_identity_exists",
            "This database already has a deployment identity "
            f"({existing.environment!r}); it cannot be relabelled.",
        )

    if environment == "staging":
        users = await session.scalar(select(func.count()).select_from(User))
        if users:
            raise DeploymentIdentityError(
                "database_not_empty",
                "This database already contains accounts, so it cannot be "
                "initialised as staging. Initialise a genuinely new database "
                "before creating accounts.",
            )

    identity = DeploymentIdentity(
        id=1,
        environment=environment,
        initialized_by=operator,
    )
    session.add(identity)
    session.add(
        AuditLog(
            actor_user_id=None,
            action="deployment.identity.initialized",
            entity_type="deployment_identity",
            entity_id="1",
            payload={
                "environment": environment,
                "processed_environment": process_environment,
                "database": target.identifier,
                "database_fingerprint": target.fingerprint,
                "initialized_by": operator,
            },
        )
    )
    await session.flush()
    return identity
