"""Authentication and account-security workflows."""

from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta

import pyotp
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.security import (
    create_access_token,
    decrypt_secret,
    encrypt_secret,
    hash_password,
    hash_refresh_token,
    new_refresh_token,
    password_policy_errors,
    verify_password,
)
from app.db.base import as_utc, utcnow
from app.models import AuthSession, PasswordResetToken, RoleAssignment, User

# A fixed hash used to keep failed-login timing similar for unknown emails.
# Generated once at import; never a real account credential.
_DUMMY_HASH = hash_password("clutchd-dummy-password-not-a-secret")


def normalize_email(email: str) -> str:
    return email.strip().lower()


def role_names(user: User) -> list[str]:
    return sorted({assignment.role for assignment in user.roles})


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "phone": user.phone,
        "full_name": user.full_name,
        "locale": user.locale,
        "is_active": user.is_active,
        "mfa_enabled": user.mfa_enabled,
        "roles": role_names(user),
        "created_at": user.created_at,
    }


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(
        select(User).where(User.email == normalize_email(email))
    )
    return result.scalar_one_or_none()


async def get_user(session: AsyncSession, user_id) -> User:
    user = await session.get(User, user_id)
    if user is None:
        raise ApiError("not_found", "Account not found", status_code=404)
    return user


def _assert_password_policy(password: str) -> None:
    errors = password_policy_errors(password)
    if errors:
        raise ApiError(
            "weak_password",
            "Password does not meet the policy",
            status_code=422,
            details={"problems": errors},
        )


async def register_user(
    session: AsyncSession,
    *,
    email: str,
    password: str,
    full_name: str,
    phone: str | None,
    locale: str,
) -> User:
    _assert_password_policy(password)
    normalized = normalize_email(email)
    if await get_user_by_email(session, normalized) is not None:
        # Registration inherently reveals whether an address is taken; keep the
        # message generic and rate-limit the endpoint.
        raise ApiError("email_taken", "An account with this email already exists", status_code=409)

    user = User(
        email=normalized,
        phone=phone,
        full_name=full_name.strip(),
        password_hash=hash_password(password),
        locale=locale,
    )
    user.roles.append(RoleAssignment(role="customer"))
    session.add(user)
    await session.flush()
    return user


async def authenticate(
    session: AsyncSession,
    *,
    email: str,
    password: str,
    totp_code: str | None,
) -> tuple[User, bool]:
    """Verify credentials; return ``(user, mfa_verified)``.

    ``mfa_verified`` is True only when the account had MFA enabled **and** a
    valid TOTP code was presented in this login. It is the sole input allowed
    to mark a new session MFA-verified — never the account flag alone.
    """
    user = await get_user_by_email(session, email)
    if user is None:
        verify_password(password, _DUMMY_HASH)
        raise ApiError("invalid_credentials", "Invalid email or password", status_code=401)
    if not user.is_active:
        raise ApiError("account_disabled", "This account is disabled", status_code=403)
    if not verify_password(password, user.password_hash):
        raise ApiError("invalid_credentials", "Invalid email or password", status_code=401)

    mfa_verified = False
    if user.mfa_enabled:
        if not totp_code:
            raise ApiError("mfa_required", "A TOTP code is required", status_code=401)
        secret = decrypt_secret(user.mfa_secret_encrypted or "")
        if not pyotp.TOTP(secret).verify(totp_code, valid_window=1):
            raise ApiError("mfa_invalid", "Invalid TOTP code", status_code=401)
        mfa_verified = True

    user.last_login_at = utcnow()
    await session.flush()
    return user, mfa_verified


async def issue_session(
    session: AsyncSession,
    user: User,
    *,
    user_agent: str | None,
    ip_address: str | None,
    mfa_verified: bool = False,
) -> tuple[str, str, str, int]:
    """Create a login session. Returns (access_token, refresh_plain, csrf, ttl).

    ``mfa_verified`` must come from a completed TOTP check in ``authenticate``
    for this login. It is stored on the session and copied into the access
    token's ``mfa`` claim; it is never derived from ``user.mfa_enabled``, and
    an account without MFA enabled can never be marked verified.
    """
    from app.core.config import get_settings

    settings = get_settings()
    verified = bool(mfa_verified and user.mfa_enabled)
    refresh_plain, refresh_hash = new_refresh_token()
    now = utcnow()
    auth_session = AuthSession(
        user_id=user.id,
        refresh_hash=refresh_hash,
        mfa_verified=verified,
        user_agent=(user_agent or "")[:255] or None,
        ip_address=ip_address,
        created_at=now,
        last_used_at=now,
        expires_at=now + timedelta(days=settings.refresh_token_ttl_days),
    )
    session.add(auth_session)
    await session.flush()

    access = create_access_token(
        user_id=user.id,
        session_id=auth_session.id,
        roles=role_names(user),
        mfa=verified,
        now=now,
    )
    csrf = secrets.token_urlsafe(32)
    return access, refresh_plain, csrf, settings.access_token_ttl_minutes * 60


async def _revoke_family(
    session: AsyncSession, family_id, reason: str
) -> None:
    await session.execute(
        update(AuthSession)
        .where(AuthSession.family_id == family_id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=utcnow(), revoked_reason=reason)
    )


async def rotate_refresh(
    session: AsyncSession,
    raw_refresh: str,
    *,
    user_agent: str | None,
    ip_address: str | None,
) -> tuple[User, str, str, str, int]:
    """Rotate a refresh token.

    Replaying an already-rotated token revokes the entire family (theft
    detection). Returns (user, access, refresh_plain, csrf, ttl).
    """
    from app.core.config import get_settings

    settings = get_settings()
    token_hash = hash_refresh_token(raw_refresh)
    result = await session.execute(
        select(AuthSession).where(AuthSession.refresh_hash == token_hash)
    )
    auth_session = result.scalar_one_or_none()
    if auth_session is None:
        raise ApiError("invalid_refresh", "Refresh token is invalid", status_code=401)

    if auth_session.revoked_at is not None:
        # Security state must survive the rollback that follows the raised
        # error, so commit the revocation explicitly.
        await _revoke_family(session, auth_session.family_id, "replay_detected")
        await session.commit()
        raise ApiError("refresh_reused", "Refresh token was already used", status_code=401)

    expires_at = as_utc(auth_session.expires_at)
    if expires_at is None or expires_at <= utcnow():
        auth_session.revoked_at = utcnow()
        auth_session.revoked_reason = "expired"
        await session.flush()
        raise ApiError("refresh_expired", "Refresh token has expired", status_code=401)

    user = await session.get(User, auth_session.user_id)
    if user is None or not user.is_active:
        raise ApiError("account_disabled", "This account is disabled", status_code=403)

    now = utcnow()
    new_plain, new_hash = new_refresh_token()
    auth_session.revoked_at = now
    auth_session.revoked_reason = "rotated"
    # Refresh preserves the session's stored MFA assurance verbatim. Deriving
    # it from ``user.mfa_enabled`` here would silently upgrade a session that
    # logged in before MFA enrolment (or before TOTP was completed).
    verified = bool(auth_session.mfa_verified)
    replacement = AuthSession(
        user_id=user.id,
        family_id=auth_session.family_id,
        refresh_hash=new_hash,
        mfa_verified=verified,
        user_agent=(user_agent or "")[:255] or None,
        ip_address=ip_address,
        created_at=now,
        last_used_at=now,
        expires_at=now + timedelta(days=settings.refresh_token_ttl_days),
    )
    session.add(replacement)
    await session.flush()
    auth_session.replaced_by_id = replacement.id

    access = create_access_token(
        user_id=user.id,
        session_id=replacement.id,
        roles=role_names(user),
        mfa=verified,
        now=now,
    )
    csrf = secrets.token_urlsafe(32)
    return user, access, new_plain, csrf, settings.access_token_ttl_minutes * 60


async def revoke_session(session: AsyncSession, session_id) -> None:
    auth_session = await session.get(AuthSession, session_id)
    if auth_session is not None and auth_session.revoked_at is None:
        auth_session.revoked_at = utcnow()
        auth_session.revoked_reason = "logout"
        await session.flush()


async def revoke_all_sessions(
    session: AsyncSession, user_id, *, reason: str = "password_reset"
) -> None:
    await session.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=utcnow(), revoked_reason=reason)
    )


async def active_session(session: AsyncSession, session_id):
    auth_session = await session.get(AuthSession, session_id)
    if auth_session is None or auth_session.revoked_at is not None:
        return None
    expires_at = as_utc(auth_session.expires_at)
    if expires_at is not None and expires_at <= utcnow():
        return None
    return auth_session


# ── MFA ─────────────────────────────────────────────────────────────────
def generate_mfa_secret() -> tuple[str, str]:
    secret = pyotp.random_base32()
    uri = pyotp.TOTP(secret).provisioning_uri(name="ClutchD", issuer_name="ClutchD")
    return secret, uri


async def start_mfa_enrolment(session: AsyncSession, user: User) -> tuple[str, str]:
    if user.mfa_enabled:
        raise ApiError("mfa_already_enabled", "MFA is already enabled", status_code=409)
    secret, uri = generate_mfa_secret()
    user.mfa_secret_encrypted = encrypt_secret(secret)
    await session.flush()
    return secret, uri


async def confirm_mfa_enrolment(
    session: AsyncSession, user: User, code: str
) -> None:
    if not user.mfa_secret_encrypted:
        raise ApiError("mfa_not_started", "Start MFA enrolment first", status_code=409)
    secret = decrypt_secret(user.mfa_secret_encrypted)
    if not pyotp.TOTP(secret).verify(code, valid_window=1):
        raise ApiError("mfa_invalid", "Invalid TOTP code", status_code=401)
    user.mfa_enabled = True
    # Sessions created before enrolment never completed a TOTP challenge, so
    # none of them may survive -- including the current one. Revoking in this
    # same transaction makes enable+revoke atomic: the caller commits both or
    # neither. The user must log in again with password + TOTP, which is the
    # only path that creates an MFA-verified session.
    await revoke_all_sessions(session, user.id, reason="mfa_enrolled")
    await session.flush()


# ── Password reset ──────────────────────────────────────────────────────
def _code_hash(code: str) -> str:
    return hashlib.sha256(f"clutchd-reset:{code}".encode()).hexdigest()


async def request_password_reset(
    session: AsyncSession, email: str
) -> str | None:
    """Always succeeds from the caller's perspective. Returns the plaintext code
    only when AUTH_DEBUG_CODES=true (never allowed in production)."""
    from app.core.config import get_settings

    user = await get_user_by_email(session, email)
    if user is None or not user.is_active:
        return None

    code = f"{secrets.randbelow(1_000_000):06d}"
    now = utcnow()
    session.add(
        PasswordResetToken(
            user_id=user.id,
            code_hash=_code_hash(code),
            expires_at=now + timedelta(minutes=15),
            created_at=now,
        )
    )
    await session.flush()
    return code if get_settings().auth_debug_codes else None


async def reset_password(
    session: AsyncSession, *, email: str, code: str, new_password: str
) -> None:
    _assert_password_policy(new_password)
    user = await get_user_by_email(session, email)
    if user is None:
        raise ApiError("invalid_code", "Invalid or expired code", status_code=400)

    result = await session.execute(
        select(PasswordResetToken)
        .where(
            PasswordResetToken.user_id == user.id,
            PasswordResetToken.used_at.is_(None),
        )
        .order_by(PasswordResetToken.created_at.desc())
        .limit(1)
    )
    token = result.scalar_one_or_none()
    if token is None or token.attempts >= 5:
        raise ApiError("invalid_code", "Invalid or expired code", status_code=400)

    expires_at = as_utc(token.expires_at)
    if expires_at is None or expires_at <= utcnow():
        raise ApiError("invalid_code", "Invalid or expired code", status_code=400)

    if not secrets.compare_digest(token.code_hash, _code_hash(code)):
        token.attempts += 1
        await session.commit()
        raise ApiError("invalid_code", "Invalid or expired code", status_code=400)

    token.used_at = utcnow()
    user.password_hash = hash_password(new_password)
    await revoke_all_sessions(session, user.id)
    await session.flush()
