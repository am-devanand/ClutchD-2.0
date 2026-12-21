"""FastAPI dependencies for authentication, roles and provider ownership."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.security import decode_access_token
from app.db.session import get_session
from app.models import Provider
from app.services.auth import active_session, role_names

SessionDep = Annotated[AsyncSession, Depends(get_session)]


@dataclass(frozen=True)
class AuthContext:
    user_id: uuid.UUID
    session_id: uuid.UUID
    roles: tuple[str, ...]
    mfa: bool
    user: object  # app.models.User; typed loosely to avoid import cycles


def client_ip(request: Request) -> str | None:
    # Uvicorn is configured with --proxy-headers and FORWARDED_ALLOW_IPS in
    # production, so request.client already reflects the trusted proxy chain.
    return request.client.host if request.client else None


async def _token_from_request(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip() or None
    settings = get_settings()
    return request.cookies.get(settings.access_cookie_name)


async def get_auth(request: Request, db: SessionDep) -> AuthContext:
    from app.models import User

    token = await _token_from_request(request)
    if not token:
        raise ApiError("unauthenticated", "Authentication required", status_code=401)
    payload = decode_access_token(token)
    if payload is None:
        raise ApiError("unauthenticated", "Invalid or expired token", status_code=401)

    try:
        session_id = uuid.UUID(str(payload.get("sid")))
        user_id = uuid.UUID(str(payload.get("sub")))
    except (TypeError, ValueError):
        raise ApiError("unauthenticated", "Invalid token subject", status_code=401) from None

    auth_session = await active_session(db, session_id)
    if auth_session is None:
        raise ApiError("session_revoked", "Session is no longer valid", status_code=401)

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        raise ApiError("account_disabled", "This account is disabled", status_code=403)

    return AuthContext(
        user_id=user.id,
        session_id=auth_session.id,
        roles=tuple(role_names(user)),
        # MFA assurance requires BOTH the signed claim and the server-side
        # session flag to agree. Legacy tokens minted from ``mfa_enabled``
        # alone cannot pass: their sessions were migrated as unverified.
        mfa=bool(payload.get("mfa")) and bool(auth_session.mfa_verified),
        user=user,
    )


AuthDep = Annotated[AuthContext, Depends(get_auth)]


def require_roles(*required: str) -> Callable[..., AuthContext]:
    """Dependency factory. Admin access always requires MFA in production and
    by default everywhere, per ``ADMIN_MFA_REQUIRED``. Production cannot disable
    the setting at all: ``Settings`` refuses to load it.

    When mandatory, BOTH the account flag (``user.mfa_enabled``) and the
    session's verified MFA assurance (``auth.mfa``: signed claim on an
    MFA-verified session, see ``get_auth``) must be true. The database flag
    alone never grants MFA assurance.
    """

    async def _dependency(auth: AuthDep) -> AuthContext:
        if not set(required) & set(auth.roles):
            raise ApiError("forbidden", "You do not have access to this resource", status_code=403)
        if "admin" in required:
            settings = get_settings()
            mfa_mandatory = settings.admin_mfa_required or settings.app_env == "production"
            if mfa_mandatory and not (
                getattr(auth.user, "mfa_enabled", False) and auth.mfa
            ):
                raise ApiError(
                    "mfa_required",
                    "Admin accounts must enable MFA before using admin endpoints",
                    status_code=403,
                )
        return auth

    return _dependency


async def owned_provider(
    db: AsyncSession, provider_id, user_id, *, allow_member: bool = True
) -> Provider:
    from sqlalchemy import select

    from app.models import ProviderMember

    provider = await db.get(Provider, provider_id)
    if provider is None:
        raise ApiError("not_found", "Provider not found", status_code=404)
    if str(provider.owner_user_id) == str(user_id):
        return provider
    if allow_member:
        result = await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == provider.id,
                ProviderMember.user_id == user_id,
            )
        )
        if result.scalar_one_or_none() is not None:
            return provider
    # Do not reveal that the provider exists to unrelated users.
    raise ApiError("not_found", "Provider not found", status_code=404)
