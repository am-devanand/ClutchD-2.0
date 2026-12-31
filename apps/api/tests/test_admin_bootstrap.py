"""First-admin bootstrap: environment gates, MFA, database identity and CLI.

The security properties under test are deliberately redundant:

* the process must report ``DEPLOYMENT_ENV=staging``;
* the database must carry its own ``staging`` identity row;
* MFA is mandatory and has no bypass parameter;
* the role grant and its audit row are one transaction.
"""

from __future__ import annotations

import inspect
import io
import uuid

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.cli import bootstrap_admin as cli
from app.cli import init_deployment_identity as init_cli
from app.core.config import Settings, get_settings
from app.db.session import get_session_factory
from app.models import AuditLog, DeploymentIdentity, RoleAssignment, User
from app.services.admin_bootstrap import AdminBootstrapError, bootstrap_admin
from app.services.deployment_identity import (
    DeploymentIdentityError,
    database_target,
    require_staging_database,
)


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


async def _seed_identity(session, environment: str = "staging") -> None:
    session.add(DeploymentIdentity(id=1, environment=environment))
    await session.commit()


async def _roles(session, user_id) -> list[str]:
    result = await session.execute(
        select(RoleAssignment.role).where(RoleAssignment.user_id == user_id)
    )
    return sorted(result.scalars().all())


async def _audit_count(session, action: str = "admin.bootstrap") -> int:
    result = await session.scalar(
        select(func.count()).select_from(AuditLog).where(AuditLog.action == action)
    )
    return int(result or 0)


def _staging_settings() -> Settings:
    return get_settings().model_copy(update={"deployment_env": "staging"})


def _database_name(settings: Settings) -> str:
    return database_target(settings).database


def _confirm(settings: Settings):
    name = _database_name(settings)
    return lambda prompt: name


@pytest.fixture
def stdout() -> io.StringIO:
    return io.StringIO()


@pytest.fixture
def stderr() -> io.StringIO:
    return io.StringIO()


# ── H-1: MFA is mandatory ─────────────────────────────────────────────────


def test_production_rejects_disabled_admin_mfa() -> None:
    production = {
        "app_env": "production",
        "database_url": "sqlite+aiosqlite:///./.pytest.db",
        "jwt_secret": "p" * 60,
        "cookie_secure": True,
        "auth_debug_codes": False,
        "payment_gateway": "razorpay",
        "razorpay_key_id": "rzp_test_placeholder",
        "razorpay_key_secret": "placeholder-secret",
        "razorpay_webhook_secret": "placeholder-webhook",
        "kyc_storage_backend": "s3",
        "kyc_storage_bucket": "clutchd-kyc-prod",
        "kyc_storage_region": "ap-south-1",
        "kyc_scanner_backend": "clamav",
        "public_checkout_origin": "https://checkout.example.com",
    }
    with pytest.raises(ValidationError, match="ADMIN_MFA_REQUIRED"):
        Settings(**production, admin_mfa_required=False)

    # The same settings load with MFA required, so the assertion above is about
    # this specific control and not an unrelated production validator.
    assert Settings(**production, admin_mfa_required=True).admin_mfa_required is True


def test_development_may_disable_admin_mfa() -> None:
    settings = Settings(
        app_env="development",
        database_url="sqlite+aiosqlite:///./.pytest.db",
        jwt_secret="d" * 40,
        admin_mfa_required=False,
    )
    assert settings.admin_mfa_required is False


async def test_admin_dependency_requires_mfa_even_if_setting_is_off(monkeypatch) -> None:
    from types import SimpleNamespace

    from app.api import deps
    from app.core.errors import ApiError

    # H-1 belt-and-braces: production cannot load this configuration, but the
    # dependency itself also refuses an admin without MFA.
    monkeypatch.setattr(
        deps,
        "get_settings",
        lambda: SimpleNamespace(admin_mfa_required=False, app_env="production"),
    )
    auth = SimpleNamespace(
        user_id=uuid.uuid4(),
        session_id=uuid.uuid4(),
        roles=("admin",),
        mfa=False,
        user=SimpleNamespace(mfa_enabled=False),
    )

    with pytest.raises(ApiError) as exc:
        await deps.require_roles("admin")(auth)
    assert exc.value.code == "mfa_required"


async def test_bootstrap_has_no_mfa_bypass_parameter() -> None:
    parameters = inspect.signature(bootstrap_admin).parameters
    assert "require_mfa" not in parameters


async def test_mfa_is_refused_even_when_settings_disable_the_requirement(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session, mfa_enabled=False)
    await _seed_identity(db_session)
    settings = get_settings().model_copy(
        update={"deployment_env": "staging", "admin_mfa_required": False}
    )

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=_confirm(settings),
    )

    assert code == 1
    assert "MFA" in stderr.getvalue()
    assert await _roles(db_session, user.id) == ["customer"]
    assert await _audit_count(db_session) == 0


# ── H-2: database-side deployment identity ───────────────────────────────


async def test_staging_process_and_staging_database_can_bootstrap(db_session) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session, "staging")

    result = await bootstrap_admin(
        db_session, email=user.email, deployment_env="staging"
    )
    await db_session.commit()

    assert result.user_id == user.id
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    audit = await db_session.scalar(
        select(AuditLog).where(AuditLog.action == "admin.bootstrap")
    )
    assert audit.payload["database_environment"] == "staging"


async def test_production_process_and_production_database_are_refused(db_session) -> None:
    user = await _add_user(db_session)
    user_id = user.id
    await _seed_identity(db_session, "production")

    with pytest.raises(AdminBootstrapError, match="DEPLOYMENT_ENV=staging"):
        await bootstrap_admin(
            db_session, email=user.email, deployment_env="production"
        )
    await db_session.rollback()

    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_staging_process_with_a_production_database_is_refused(db_session) -> None:
    user = await _add_user(db_session)
    user_id = user.id
    await _seed_identity(db_session, "production")

    with pytest.raises(AdminBootstrapError, match="marked 'production'") as exc:
        await bootstrap_admin(
            db_session, email=user.email, deployment_env="staging"
        )
    assert exc.value.code == "database_not_staging"
    await db_session.rollback()

    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_production_process_with_a_staging_database_is_refused(db_session) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session, "staging")

    with pytest.raises(AdminBootstrapError, match="DEPLOYMENT_ENV=staging"):
        await bootstrap_admin(
            db_session, email=user.email, deployment_env="production"
        )
    await db_session.rollback()

    assert await _roles(db_session, user.id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_missing_database_identity_fails_closed(db_session) -> None:
    user = await _add_user(db_session)
    user_id = user.id

    with pytest.raises(AdminBootstrapError, match="no deployment identity") as exc:
        await bootstrap_admin(
            db_session, email=user.email, deployment_env="staging"
        )
    assert exc.value.code == "deployment_identity_missing"
    await db_session.rollback()

    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_unknown_database_identity_fails_closed(db_session, monkeypatch) -> None:
    from types import SimpleNamespace

    async def fake_get(model, key, **kwargs):
        assert model is DeploymentIdentity
        return SimpleNamespace(environment="preview")

    monkeypatch.setattr(db_session, "get", fake_get, raising=False)

    with pytest.raises(DeploymentIdentityError) as exc:
        await require_staging_database(db_session)
    assert exc.value.code == "deployment_identity_unknown"


async def test_bootstrap_accepts_no_database_identity_override(db_session) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session, "production")

    parameters = inspect.signature(bootstrap_admin).parameters
    assert "database_identity" not in parameters
    assert "database_environment" not in parameters

    with pytest.raises(TypeError):
        await bootstrap_admin(
            db_session,
            email=user.email,
            deployment_env="staging",
            database_identity="staging",  # type: ignore[call-arg]
        )


async def test_identity_initialisation_refuses_to_relabel_a_production_database(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    await _seed_identity(db_session, "production")
    settings = _staging_settings()

    code = await init_cli.run(
        "staging",
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=_confirm(settings),
    )

    assert code == 1
    assert "cannot be relabelled" in stderr.getvalue()
    identity = await db_session.get(DeploymentIdentity, 1)
    await db_session.refresh(identity)
    assert identity.environment == "production"
    assert await _audit_count(db_session, "deployment.identity.initialized") == 0


async def test_identity_initialisation_refuses_a_database_with_accounts(db_session) -> None:
    # Simulates an established database that was never marked: it must not be
    # claimable as staging after accounts exist.
    await _add_user(db_session)
    settings = _staging_settings()
    target = database_target(settings)

    from app.services.deployment_identity import initialize_deployment_identity

    with pytest.raises(DeploymentIdentityError, match="already contains accounts") as exc:
        await initialize_deployment_identity(
            db_session,
            environment="staging",
            process_environment="staging",
            operator="test",
            target=target,
        )
    assert exc.value.code == "database_not_empty"
    await db_session.rollback()
    assert await db_session.get(DeploymentIdentity, 1) is None


async def test_identity_initialisation_is_one_time(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    settings = _staging_settings()
    common = {
        "settings": settings,
        "session_factory": get_session_factory(),
        "stdout": stdout,
        "stderr": stderr,
        "confirm": _confirm(settings),
    }

    first = await init_cli.run("staging", **common)
    second = await init_cli.run("staging", **common)

    assert (first, second) == (0, 1)
    identity = await db_session.get(DeploymentIdentity, 1)
    await db_session.refresh(identity)
    assert identity.environment == "staging"
    assert await _audit_count(db_session, "deployment.identity.initialized") == 1


async def test_identity_initialisation_requires_matching_process_environment(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    settings = get_settings().model_copy(update={"deployment_env": "production"})
    code = await init_cli.run(
        "staging",
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=_confirm(settings),
    )

    assert code == 2
    assert "DEPLOYMENT_ENV" in stderr.getvalue()
    assert await db_session.get(DeploymentIdentity, 1) is None


def test_database_target_never_includes_credentials() -> None:
    settings = get_settings().model_copy(
        update={
            "database_url": (
                "postgresql+asyncpg://clutchd:supersecret@db.internal:5432/"
                "clutchd_staging?ssl=require"
            )
        }
    )
    described = database_target(settings).describe()

    assert "supersecret" not in described
    assert "clutchd:" not in described
    assert "db.internal:5432/clutchd_staging" in described
    assert "sha256:" in described


# ── B-05: eligibility and repeatability ───────────────────────────────────


async def test_email_is_matched_exactly_not_case_or_prefix(db_session) -> None:
    user = await _add_user(db_session, email="Admin@Example.com")
    await _seed_identity(db_session)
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
    await _seed_identity(db_session, "staging")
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
    await _seed_identity(db_session)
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
    await _seed_identity(db_session)
    await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    await db_session.commit()

    with pytest.raises(AdminBootstrapError, match="administrator already exists"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    user_id = user.id
    await db_session.rollback()

    assert await _roles(db_session, user_id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


async def test_missing_user_is_refused(db_session) -> None:
    await _seed_identity(db_session)
    with pytest.raises(AdminBootstrapError, match="No account exists"):
        await bootstrap_admin(
            db_session, email="missing@example.com", deployment_env="staging"
        )


async def test_mfa_is_required_before_the_role_is_granted(db_session) -> None:
    user = await _add_user(db_session, mfa_enabled=False)
    await _seed_identity(db_session)
    with pytest.raises(AdminBootstrapError, match="enable MFA"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")
    user_id = user.id
    await db_session.rollback()
    assert await _roles(db_session, user_id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_inactive_account_is_refused(db_session) -> None:
    user = await _add_user(db_session, is_active=False)
    await _seed_identity(db_session)
    with pytest.raises(AdminBootstrapError, match="disabled"):
        await bootstrap_admin(db_session, email=user.email, deployment_env="staging")


# ── CLI behaviour ─────────────────────────────────────────────────────────


async def test_cli_grants_admin_in_a_staging_deployment(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session)
    settings = _staging_settings()

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=_confirm(settings),
    )

    assert code == 0
    assert "Granted admin" in stdout.getvalue()
    # The operator sees which database is targeted, without credentials.
    assert "Database target:" in stdout.getvalue()
    assert "Database deployment identity: staging" in stdout.getvalue()
    assert stderr.getvalue() == ""
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


async def test_cli_wrong_environment_exits_two_and_uses_stderr(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session, "staging")
    settings = get_settings().model_copy(update={"deployment_env": "production"})

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
    )

    assert code == 2
    assert stdout.getvalue() == ""
    assert "DEPLOYMENT_ENV" in stderr.getvalue()
    assert await _roles(db_session, user.id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_cli_refusal_keeps_stderr_separate(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session)  # no identity row
    settings = _staging_settings()

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=_confirm(settings),
    )

    assert code == 1
    assert "Database target:" in stdout.getvalue()
    assert "Refusing" not in stdout.getvalue()
    assert "Refusing" in stderr.getvalue()
    assert await _roles(db_session, user.id) == ["customer"]


async def test_cli_refuses_a_wrong_confirmation(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session)
    settings = _staging_settings()

    code = await cli.run(
        user.email,
        settings=settings,
        session_factory=get_session_factory(),
        stdout=stdout,
        stderr=stderr,
        confirm=lambda prompt: "not-the-database",
    )

    assert code == 1
    assert "confirmation did not match" in stderr.getvalue()
    assert await _roles(db_session, user.id) == ["customer"]
    assert await _audit_count(db_session) == 0


async def test_cli_refuses_a_second_run(
    db_session, stdout: io.StringIO, stderr: io.StringIO
) -> None:
    user = await _add_user(db_session)
    await _seed_identity(db_session)
    settings = _staging_settings()
    factory = get_session_factory()
    common = {
        "settings": settings,
        "session_factory": factory,
        "stdout": stdout,
        "stderr": stderr,
        "confirm": _confirm(settings),
    }

    first = await cli.run(user.email, **common)
    second = await cli.run(user.email, **common)

    assert (first, second) == (0, 1)
    assert await _roles(db_session, user.id) == ["admin", "customer"]
    assert await _audit_count(db_session) == 1


def test_cli_never_accepts_a_password_argument() -> None:
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(
            ["--email", "admin@example.com", "--password", "plaintext"]
        )
