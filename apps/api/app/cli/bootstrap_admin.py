"""CLI entry points for staging operations."""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Callable, Sequence
from typing import TextIO

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine, get_session_factory
from app.services.admin_bootstrap import (
    AdminBootstrapError,
    AdminBootstrapResult,
    bootstrap_admin,
)
from app.services.deployment_identity import (
    DeploymentIdentityError,
    database_target,
    read_deployment_identity,
)

logger = get_logger("clutchd.cli.bootstrap_admin")

#: Prompt reader. Tests inject a deterministic answer; production reads a TTY.
Ask = Callable[[str], str]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.bootstrap_admin",
        description=(
            "Grant the first admin role to an existing staging account. "
            "Requires DEPLOYMENT_ENV=staging from the deployment configuration, "
            "a database whose own identity is staging, and an account that has "
            "already enabled MFA. No password or secret is accepted on the "
            "command line."
        ),
    )
    parser.add_argument(
        "--email",
        required=True,
        help="Exact email of an existing, active account with MFA enabled",
    )
    return parser


async def run(
    email: str,
    *,
    settings: Settings | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    confirm: Ask | None = None,
) -> int:
    """Run one bootstrap.

    Returns ``0`` on success, ``1`` on a refusal and ``2`` when the process
    ``DEPLOYMENT_ENV`` is not staging. ``session_factory``, the streams and the
    confirmation reader are injectable so tests never touch the process-wide
    engine or a real TTY.
    """
    settings = settings or get_settings()
    owns_engine = session_factory is None
    factory = session_factory or get_session_factory()
    out = stdout or sys.stdout
    err = stderr or sys.stderr
    ask = confirm or input

    try:
        if settings.deployment_env != "staging":
            print(
                "Refusing: DEPLOYMENT_ENV must be exactly 'staging' for admin "
                f"bootstrap (this process reports {settings.deployment_env!r}).",
                file=err,
            )
            logger.error(
                "admin bootstrap refused",
                extra={
                    "path": "/cli/bootstrap_admin",
                    "method": "CLI",
                    "event": "admin_bootstrap_refused",
                    "reason": "wrong_environment",
                },
            )
            return 2

        target = database_target(settings)
        print(f"Database target: {target.describe()}", file=out)

        result: AdminBootstrapResult | None = None
        async with factory() as session:
            try:
                identity = await read_deployment_identity(session)
                print(
                    f"Database deployment identity: {identity.environment} "
                    f"(initialised {identity.initialized_at.isoformat()})",
                    file=out,
                )
                if identity.environment != "staging":
                    print(
                        "Refusing: this database is marked "
                        f"{identity.environment!r}; staging operations are refused.",
                        file=err,
                    )
                    return 1

                answer = ask(f"Type the database name ({target.database}) to confirm: ")
                if answer.strip() != target.database:
                    print(
                        "Refusing: confirmation did not match the database name.",
                        file=err,
                    )
                    return 1

                result = await bootstrap_admin(
                    session,
                    email=email,
                    deployment_env=settings.deployment_env,
                )
                await session.commit()
            except (AdminBootstrapError, DeploymentIdentityError) as exc:
                await session.rollback()
                print(f"Refusing: {exc.message}", file=err)
                logger.error(
                    "admin bootstrap refused",
                    extra={
                        "path": "/cli/bootstrap_admin",
                        "method": "CLI",
                        "event": "admin_bootstrap_refused",
                        "reason": exc.code,
                    },
                )
                return 1
            except Exception:
                await session.rollback()
                raise

        assert result is not None
        print(
            f"Granted admin to {result.email} ({result.user_id}). "
            "The grant and its audit row were committed.",
            file=out,
        )
        logger.info(
            "admin bootstrap complete",
            extra={
                "path": "/cli/bootstrap_admin",
                "method": "CLI",
                "event": "admin_bootstrap",
                "reason": f"user_id={result.user_id}",
            },
        )
        return 0
    finally:
        if owns_engine:
            await dispose_engine()


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    configure_logging(get_settings().debug)
    return asyncio.run(run(args.email))


if __name__ == "__main__":
    raise SystemExit(main())
