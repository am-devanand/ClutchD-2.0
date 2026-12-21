"""One-time deployment identity initialisation.

Run exactly once on a **newly provisioned** database, before any account is
created:

    python -m app.cli.init_deployment_identity --environment staging

The command records the database's own identity row. It refuses to change an
existing identity, and staging initialisation refuses a database that already
contains accounts, so it cannot be used to relabel an established production
database. It is deliberately separate from the admin bootstrap: bootstrap has no
option that writes or changes this row.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from collections.abc import Callable, Sequence
from typing import TextIO

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine, get_session_factory
from app.services.deployment_identity import (
    IDENTITY_ENVIRONMENTS,
    DeploymentIdentityError,
    database_target,
    initialize_deployment_identity,
)

logger = get_logger("clutchd.cli.init_deployment_identity")

Ask = Callable[[str], str]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.init_deployment_identity",
        description=(
            "Record the deployment identity inside a newly provisioned database. "
            "Exactly one of staging/production; the process DEPLOYMENT_ENV from "
            "the deployment configuration must already match. The row cannot be "
            "changed afterwards. No password or secret is accepted."
        ),
    )
    parser.add_argument(
        "--environment",
        required=True,
        choices=IDENTITY_ENVIRONMENTS,
        help="Identity to record. Must match DEPLOYMENT_ENV from the loaded config",
    )
    parser.add_argument(
        "--operator",
        default=None,
        help="Optional human label recorded with the initialisation audit row",
    )
    return parser


async def run(
    environment: str,
    *,
    operator: str | None = None,
    settings: Settings | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    confirm: Ask | None = None,
) -> int:
    """Initialise the identity once. Returns 0, 1 on refusal or 2 on mismatch."""
    settings = settings or get_settings()
    owns_engine = session_factory is None
    factory = session_factory or get_session_factory()
    out = stdout or sys.stdout
    err = stderr or sys.stderr
    ask = confirm or input
    label = operator or os.environ.get("USER") or "unknown-operator"

    try:
        # The environment comes from the deployment's loaded configuration. A
        # command-line override cannot re-label the database.
        if settings.deployment_env != environment:
            print(
                "Refusing: this process reports DEPLOYMENT_ENV="
                f"{settings.deployment_env!r}, not {environment!r}. Fix the "
                "deployment configuration instead of overriding it on the command "
                "line.",
                file=err,
            )
            logger.error(
                "deployment identity refused",
                extra={
                    "path": "/cli/init_deployment_identity",
                    "method": "CLI",
                    "event": "deployment_identity_refused",
                    "reason": "environment_mismatch",
                },
            )
            return 2

        target = database_target(settings)
        print(f"Database target: {target.describe()}", file=out)
        print(f"Requested deployment identity: {environment}", file=out)

        answer = ask(f"Type the database name ({target.database}) to confirm: ")
        if answer.strip() != target.database:
            print("Refusing: confirmation did not match the database name.", file=err)
            return 1

        async with factory() as session:
            try:
                identity = await initialize_deployment_identity(
                    session,
                    environment=environment,
                    process_environment=settings.deployment_env,
                    operator=label,
                    target=target,
                )
                await session.commit()
            except DeploymentIdentityError as exc:
                await session.rollback()
                print(f"Refusing: {exc.message}", file=err)
                logger.error(
                    "deployment identity refused",
                    extra={
                        "path": "/cli/init_deployment_identity",
                        "method": "CLI",
                        "event": "deployment_identity_refused",
                        "reason": exc.code,
                    },
                )
                return 1
            except Exception:
                await session.rollback()
                raise

        print(
            f"Recorded deployment identity {identity.environment!r} for "
            f"{target.describe()} by {label!r}.",
            file=out,
        )
        logger.info(
            "deployment identity initialized",
            extra={
                "path": "/cli/init_deployment_identity",
                "method": "CLI",
                "event": "deployment_identity_initialized",
                "reason": f"environment={identity.environment}",
            },
        )
        return 0
    finally:
        if owns_engine:
            await dispose_engine()


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    configure_logging(get_settings().debug)
    return asyncio.run(run(args.environment, operator=args.operator))


if __name__ == "__main__":
    raise SystemExit(main())
