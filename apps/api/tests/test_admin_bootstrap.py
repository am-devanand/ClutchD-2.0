"""First-admin bootstrap: environment gate, eligibility, atomicity, CLI."""

from __future__ import annotations

import io

import pytest
from sqlalchemy import func, select

from app.cli import bootstrap_admin as cli
from app.core.config import get_settings
from app.db.session import get_session_factory
from app.models import AuditLog, RoleAssignment, User
from app.services.admin_bootstrap import AdminBootstrapError, bootstrap_admin


async def _add_user(
    session,
    *,
    email: str = "first-admin@example.com",
    mfa_enabled: bool = True,
    is_active: bool = True,
) -> User:
    user = User(
        email=email.strip().lower(),
        full_name="First Admin",
        password_hash="not-a-real-hash",
        is_active=is_active,
        mfa_enabled=mfa_enabled,
    )
    user.roles.append(RoleAssignment(role="customer"))
    session.add(user)
    await session.commit()
    return user


async def _roles(session, user_id) -> list[str]:
    result = await session.execute(
        select(RoleAssignment.role).where(RoleAssignment.user_id == user_id)
    )
    return sorted(result.scalars().all())


async def _audit_count(session) -> int:
    result = await session.scalar(
        select(func.count()).select_from(AuditLog).where(AuditLog.action == "admin.bootstrap")
    )
    return int(result or 0)


async def test_bootstrap_grants_admin_and_writes_an_audit_row(db_session) -> None:
    user = await _add_user(db_session)

    result = await bootstrap_admin(
        db_session, email=user.email, deployment_env="staging"
    )
    await db_session.commit()

    assert result.user_id == user.id
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1
    audit = await db_session.scalar(
        select(AuditLog).where(AuditLog.action == "admin.bootstrap")
    )
    assert audit.actor_user_id is None
    assert audit.payload["email"] == user.email
    assert audit.payload["deployment_env"] == "staging"


async def test_email_is_matched_exactly_not_case_or_prefix(db_session) -> None:
    user = await _add_user(db_session, email="Admin@Example.com")
    with pytest.raises(AdminBootstrapError, match="No account exists"):
        await bootstrap_admin(
            db_session,
            email="admin@example.co",  # prefix must not match
            deployment_env="staging",
        )
    # Normalisation is the only transformation: upper case still matches.
    await bootstrap_admin(db_session, email="ADMIN@EXAMPLE.COM", deployment_env="staging")
    await db_session.commit()
    assert await _roles(db_session, user.id) == ["admin", "customer"]


@pytest.mark.parametrize("deployment_env", ["development", "production", "staging-ish"])
async def test_bootstrap_refuses_every_environment_but_staging(
    db_session, deployment_env: str
) -> None:
    user = await _add_user(db_session)
    with pytest.raises(AdminBootstrapError, match="DEPLOYMENT_ENV=staging"):
        await bootstrap_admin(
            db_session, email=user.email, deployment_env=deployment_env
        )
    user_id = user.id
    await db_session.rollback()
    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_bootstrap_refuses_when_an_admin_already_exists(db_session) -> None:
    first = await _add_user(db_session, email="first@example.com")
    second = await _add_user(db_session, email="second@example.com")
    await bootstrap_admin(db_session, email=first.email, deployment_env="staging")
    await db_session.commit()

    with pytest.raises(AdminBootstrapError, match="administrator already exists"):
        await bootstrap_admin(db_session, email=second.email, deployment_env="staging")
    second_id = second.id
    await db_session.rollback()

    assert await _roles(db_session, second_id) == ["customer"]
    assert await _audit_count(db_session) == 1


async def test_repeated_bootstrap_is_refused_without_side_effects(db_session) -> None:
    user = await _add_user(db_session)
    await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    await db_session.commit()

    with pytest.raises(AdminBootstrapError, match="administrator already exists"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    user_id = user.id
    await db_session.rollback()

    assert await _roles(db_session, user_id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


async def test_missing_user_is_refused(db_session) -> None:
    with pytest.raises(AdminBootstrapError, match="No account exists"):
        await bootstrap_admin(
            db_session, email="missing@example.com", deployment_env="staging"
        )


async def test_mfa_is_required_before_the_role_is_granted(db_session) -> None:
    user = await _add_user(db_session, mfa_enabled=False)
    with pytest.raises(AdminBootstrapError, match="enable MFA"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    user_id = user.id
    await db_session.rollback()
    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_inactive_account_is_refused(db_session) -> None:
    user = await _add_user(db_session, is_active=False)
    with pytest.raises(AdminBootstrapError, match="disabled"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")


async def test_mfa_requirement_can_only_be_relaxed_by_settings(db_session) -> None:
    # This mirrors ADMIN_MFA_REQUIRED=false; the default path is covered above.
    user = await _add_user(db_session, mfa_enabled=False)
    await bootstrap_admin(
        db_session,
        email=user.email,
        deployment_env="staging",
        require_mfa=False,
    )
    await db_session.commit()
    assert await _roles(db_session, user.id) == ["admin", "customer"]


async def test_cli_grants_admin_in_a_staging_deployment(db_session) -> None:
    user = await _add_user(db_session)
    settings = get_settings().model_copy(update={"deployment_env": "staging"})
    output = io.StringIO()

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=output,
    )

    assert code == 0
    assert "Granted admin" in output.getvalue()
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


async def test_cli_refuses_outside_staging(db_session) -> None:
    user = await _add_user(db_session)
    settings = get_settings().model_copy(update={"deployment_env": "production"})
    output = io.StringIO()

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=output,
    )

    assert code == 2
    assert "DEPLOYMENT_ENV" in output.getvalue()
    assert await _roles(db_session, user.id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_cli_refuses_a_second_run(db_session) -> None:
    user = await _add_user(db_session)
    settings = get_settings().model_copy(update={"deployment_env": "staging"})
    factory = get_session_factory()

    first = await cli.run(
        user.email, settings=settings, session_factory=factory, stdout=io.StringIO()
    )
    second = await cli.run(
        user.email, settings=settings, session_factory=factory, stdout=io.StringIO()
    )

    assert (first, second) == (0, 1)
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


def test_cli_never_accepts_a_password_argument() -> None:
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(
            ["--email", "admin@example.com", "--password", "plaintext"]
        )
