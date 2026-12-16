"""Per-session MFA assurance (PR #21).

Covers the three weaknesses from the PR #20 second audit:

* admin access trusted ``users.mfa_enabled`` without the token's ``mfa`` claim;
* refresh rotation re-derived assurance from ``user.mfa_enabled``, upgrading
  sessions that logged in before enrolment;
* MFA enrolment left pre-enrolment sessions usable.

The session flag ``auth_sessions.mfa_verified`` is the server-side source of
truth: set only by a login that completed TOTP, preserved verbatim by
rotation, and ``False`` for every legacy/pre-enrolment session.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from types import SimpleNamespace

import pyotp
import pytest
from sqlalchemy import select

from app.core.security import decode_access_token, hash_password
from app.db.base import utcnow
from app.models import AuthSession, RoleAssignment, User
from app.services.auth import (
    confirm_mfa_enrolment,
    issue_session,
    rotate_refresh,
    start_mfa_enrolment,
)
from tests.conftest import auth_header, register

PASSWORD = "StrongPass1"


def _claim(token: str) -> dict:
    payload = decode_access_token(token)
    assert payload is not None
    return payload


async def _sessions(db_session, user_id: uuid.UUID) -> list[AuthSession]:
    await db_session.rollback()
    result = await db_session.execute(
        select(AuthSession)
        .where(AuthSession.user_id == user_id)
        .order_by(AuthSession.created_at)
    )
    return list(result.scalars().all())


async def _enrol_mfa(app_client, token: str) -> str:
    """Start + confirm enrolment through the API; returns the TOTP secret."""
    setup = await app_client.post(
        "/api/v1/auth/mfa/setup", headers=auth_header(token)
    )
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    enable = await app_client.post(
        "/api/v1/auth/mfa/enable",
        json={"code": pyotp.TOTP(secret).now()},
        headers=auth_header(token),
    )
    assert enable.status_code == 204, enable.text
    return secret


async def _login(app_client, email: str, *, totp_code: str | None = None) -> dict:
    body: dict = {"email": email, "password": PASSWORD}
    if totp_code is not None:
        body["totp_code"] = totp_code
    response = await app_client.post(
        "/api/v1/auth/login",
        json=body,
        headers={"X-Client-Type": "mobile"},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _grant_role(db_session, user_id: uuid.UUID, role: str) -> None:
    db_session.add(RoleAssignment(user_id=user_id, role=role))
    await db_session.commit()


# ── 1/2: login produces the right session assurance ────────────────────────


@pytest.mark.asyncio
async def test_login_without_mfa_produces_unverified_session(
    app_client, db_session
) -> None:
    await register(app_client, email="rider@example.com")
    login = await _login(app_client, "rider@example.com")

    payload = _claim(login["access_token"])
    assert payload["mfa"] is False

    sessions = await _sessions(db_session, uuid.UUID(payload["sub"]))
    assert sessions[-1].id == uuid.UUID(payload["sid"])
    assert sessions[-1].mfa_verified is False


@pytest.mark.asyncio
async def test_totp_login_produces_mfa_verified_session(
    app_client, db_session
) -> None:
    registered = await register(app_client, email="rider@example.com")
    secret = await _enrol_mfa(app_client, registered["access_token"])

    login = await _login(
        app_client, "rider@example.com", totp_code=pyotp.TOTP(secret).now()
    )
    payload = _claim(login["access_token"])
    assert payload["mfa"] is True

    sessions = await _sessions(db_session, uuid.UUID(payload["sub"]))
    by_id = {s.id: s for s in sessions}
    assert by_id[uuid.UUID(payload["sid"])].mfa_verified is True


# ── 3/4: refresh preserves, never upgrades ─────────────────────────────────


@pytest.mark.asyncio
async def test_refresh_preserves_verified_assurance(app_client, db_session) -> None:
    registered = await register(app_client, email="rider@example.com")
    secret = await _enrol_mfa(app_client, registered["access_token"])
    login = await _login(
        app_client, "rider@example.com", totp_code=pyotp.TOTP(secret).now()
    )

    rotated = await app_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": login["refresh_token"]},
        headers={"X-Client-Type": "mobile"},
    )
    assert rotated.status_code == 200, rotated.text
    payload = _claim(rotated.json()["access_token"])
    assert payload["mfa"] is True

    sessions = await _sessions(db_session, uuid.UUID(payload["sub"]))
    by_id = {s.id: s for s in sessions}
    assert by_id[uuid.UUID(payload["sid"])].mfa_verified is True


@pytest.mark.asyncio
async def test_refresh_does_not_upgrade_unverified_session(db_session) -> None:
    """Even if the account flag flips to enabled, rotation must not upgrade."""
    user = User(
        email="legacy@example.com",
        full_name="Legacy",
        password_hash=hash_password(PASSWORD),
        mfa_enabled=False,
    )
    user.roles.append(RoleAssignment(role="customer"))
    db_session.add(user)
    await db_session.flush()
    _access, refresh_plain, _csrf, _ttl = await issue_session(
        db_session, user, user_agent="test", ip_address="127.0.0.1"
    )
    await db_session.commit()

    # Account enables MFA out-of-band; the old session was never verified.
    user.mfa_enabled = True
    await db_session.commit()

    _user, new_access, _new_refresh, _csrf, _ttl = await rotate_refresh(
        db_session, refresh_plain, user_agent="test", ip_address="127.0.0.1"
    )
    await db_session.commit()

    payload = _claim(new_access)
    assert payload["mfa"] is False
    replacement = await db_session.get(AuthSession, uuid.UUID(payload["sid"]))
    assert replacement is not None
    assert replacement.mfa_verified is False


# ── 5/6/7: enrolment revokes prior sessions ────────────────────────────────


@pytest.mark.asyncio
async def test_confirm_mfa_enrolment_revokes_prior_sessions(
    app_client, db_session
) -> None:
    registered = await register(app_client, email="rider@example.com")
    await _login(app_client, "rider@example.com")  # second pre-MFA session
    other = await register(app_client, email="other@example.com")

    await _enrol_mfa(app_client, registered["access_token"])

    sessions = await _sessions(db_session, uuid.UUID(registered["user"]["id"]))
    assert sessions
    assert all(s.revoked_at is not None for s in sessions)
    assert all(s.revoked_reason == "mfa_enrolled" for s in sessions)

    # Unrelated users are untouched.
    other_sessions = await _sessions(db_session, uuid.UUID(other["user"]["id"]))
    assert other_sessions and all(s.revoked_at is None for s in other_sessions)


@pytest.mark.asyncio
async def test_pre_enrolment_access_token_cannot_use_admin_route(
    app_client, db_session
) -> None:
    registered = await register(app_client, email="boss@example.com")
    await _grant_role(db_session, uuid.UUID(registered["user"]["id"]), "admin")
    token = registered["access_token"]

    # Pre-enrolment: role passes but MFA assurance does not.
    before = await app_client.get(
        "/api/v1/admin/stats", headers=auth_header(token)
    )
    assert before.status_code == 403
    assert before.json()["error"]["code"] == "mfa_required"

    await _enrol_mfa(app_client, token)

    # The pre-enrolment access token itself is dead (session revoked).
    after = await app_client.get("/api/v1/admin/stats", headers=auth_header(token))
    assert after.status_code == 401
    assert after.json()["error"]["code"] == "session_revoked"
    me = await app_client.get("/api/v1/me", headers=auth_header(token))
    assert me.status_code == 401


@pytest.mark.asyncio
async def test_pre_enrolment_refresh_token_is_rejected_after_enrolment(
    app_client,
) -> None:
    registered = await register(app_client, email="rider@example.com")
    await _enrol_mfa(app_client, registered["access_token"])

    replay = await app_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": registered["refresh_token"]},
        headers={"X-Client-Type": "mobile"},
    )
    assert replay.status_code == 401


# ── 8/9: admin endpoint assurance ──────────────────────────────────────────


@pytest.mark.asyncio
async def test_admin_route_rejects_unverified_session(app_client, db_session) -> None:
    """``mfa_enabled=true`` on the account is not enough without claim+session."""
    user = User(
        email="boss@example.com",
        full_name="Boss",
        password_hash=hash_password("AdminPass123"),
        mfa_enabled=True,
    )
    user.roles.append(RoleAssignment(role="admin"))
    db_session.add(user)
    await db_session.flush()
    # Default issuance: no completed TOTP challenge behind this session.
    access, _refresh, _csrf, _ttl = await issue_session(
        db_session, user, user_agent="test", ip_address="127.0.0.1"
    )
    await db_session.commit()
    assert _claim(access)["mfa"] is False

    response = await app_client.get(
        "/api/v1/admin/stats", headers=auth_header(access)
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "mfa_required"


@pytest.mark.asyncio
async def test_admin_route_accepts_mfa_verified_session(
    app_client, db_session
) -> None:
    registered = await register(app_client, email="boss@example.com")
    await _grant_role(db_session, uuid.UUID(registered["user"]["id"]), "admin")
    secret = await _enrol_mfa(app_client, registered["access_token"])

    login = await _login(
        app_client, "boss@example.com", totp_code=pyotp.TOTP(secret).now()
    )
    response = await app_client.get(
        "/api/v1/admin/stats", headers=auth_header(login["access_token"])
    )
    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_require_roles_checks_claim_and_account_flag(monkeypatch) -> None:
    from app.api import deps
    from app.core.errors import ApiError

    mandatory = SimpleNamespace(admin_mfa_required=True, app_env="test")
    monkeypatch.setattr(deps, "get_settings", lambda: mandatory)

    def auth(*, user_mfa: bool, claim: bool) -> SimpleNamespace:
        return SimpleNamespace(
            user_id=uuid.uuid4(),
            session_id=uuid.uuid4(),
            roles=("admin",),
            mfa=claim,
            user=SimpleNamespace(mfa_enabled=user_mfa),
        )

    # Account flag true but token/session assurance false: refuse.
    with pytest.raises(ApiError) as exc:
        await deps.require_roles("admin")(auth(user_mfa=True, claim=False))
    assert exc.value.code == "mfa_required"

    # Claim true but account flag false: refuse.
    with pytest.raises(ApiError) as exc:
        await deps.require_roles("admin")(auth(user_mfa=False, claim=True))
    assert exc.value.code == "mfa_required"

    # Both true: accept.
    verified = auth(user_mfa=True, claim=True)
    assert await deps.require_roles("admin")(verified) is verified

    # Deliberately-disabled development profile keeps its old behaviour.
    monkeypatch.setattr(
        deps,
        "get_settings",
        lambda: SimpleNamespace(admin_mfa_required=False, app_env="development"),
    )
    relaxed = auth(user_mfa=False, claim=False)
    assert await deps.require_roles("admin")(relaxed) is relaxed


# ── 11/12: legacy default + transactional enrolment ────────────────────────


@pytest.mark.asyncio
async def test_new_session_defaults_to_unverified(db_session) -> None:
    user = User(
        email="legacy@example.com",
        full_name="Legacy",
        password_hash=hash_password(PASSWORD),
    )
    user.roles.append(RoleAssignment(role="customer"))
    db_session.add(user)
    await db_session.flush()

    auth_session = AuthSession(
        user_id=user.id,
        refresh_hash="ab" * 32,
        created_at=utcnow(),
        expires_at=utcnow() + timedelta(days=30),
    )
    db_session.add(auth_session)
    await db_session.flush()
    assert auth_session.mfa_verified is False


@pytest.mark.asyncio
async def test_enrolment_and_revocation_roll_back_together(db_session) -> None:
    from app.db.session import get_session_factory

    user = User(
        email="rider@example.com",
        full_name="Rider",
        password_hash=hash_password(PASSWORD),
    )
    user.roles.append(RoleAssignment(role="customer"))
    db_session.add(user)
    await db_session.flush()
    _access, _refresh, _csrf, _ttl = await issue_session(
        db_session, user, user_agent="test", ip_address="127.0.0.1"
    )
    secret, _uri = await start_mfa_enrolment(db_session, user)
    await db_session.commit()
    user_id = user.id

    factory = get_session_factory()
    with pytest.raises(RuntimeError, match="operator abort"):
        async with factory() as session, session.begin():
            pending = await session.get(User, user_id)
            await confirm_mfa_enrolment(
                session, pending, pyotp.TOTP(secret).now()
            )
            # Inside the transaction: enabled and revoked together.
            assert pending.mfa_enabled is True
            active = await session.execute(
                select(AuthSession).where(
                    AuthSession.user_id == user_id,
                    AuthSession.revoked_at.is_(None),
                )
            )
            assert active.scalars().all() == []
            raise RuntimeError("operator abort")

    # After rollback neither half survived.
    sessions = await _sessions(db_session, user_id)
    assert sessions and all(s.revoked_at is None for s in sessions)
    reloaded = await db_session.get(User, user_id)
    assert reloaded is not None
    assert reloaded.mfa_enabled is False
