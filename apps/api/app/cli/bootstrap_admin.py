"""CLI entry points for staging operations."""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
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

logger = get_logger("clutchd.cli.bootstrap_admin")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.bootstrap_admin",
        description=(
            "Grant the first admin role to an existing staging account. "
            "Requires DEPLOYMENT_ENV=staging and an account that has already "
            "enabled MFA. No password or secret is accepted on the command line."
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
) -> int:
    """Run one bootstrap. Returns 0 on success, 1 on refusal, 2 on bad env.

    ``session_factory`` is injectable so tests can use the prepared database
    without touching the process-wide engine.
    """
    settings = settings or get_settings()
    owns_engine = session_factory is None
    factory = session_factory or get_session_factory()
    out = stdout or sys.stdout
    err = stdout or sys.stderr

    try:
        if settings.deployment_env != "staging":
            message = (
                "Refusing: DEPLOYMENT_ENV must be exactly 'staging' for admin "
                f"bootstrap (this process reports {settings.deployment_env!r})."
            )
            print(message, file=err)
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

        result: AdminBootstrapResult | None = None
        async with factory() as session:
            try:
                result = await bootstrap_admin(
                    session,
                    email=email,
                    deployment_env=settings.deployment_env,
                    require_mfa=settings.admin_mfa_required,
                )
                await session.commit()
            except AdminBootstrapError as exc:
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
