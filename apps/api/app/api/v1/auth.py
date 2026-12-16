"""Authentication endpoints. Cookies are the default for web; mobile clients
receive the refresh token in the body when they identify with X-Client-Type."""

from fastapi import APIRouter, Request, Response

from app.api.deps import AuthDep, SessionDep, client_ip
from app.core.config import get_settings
from app.core.limiter import limiter
from app.schemas import (
    LoginIn,
    MfaEnableIn,
    MfaSetupOut,
    PasswordForgotIn,
    PasswordResetIn,
    RefreshIn,
    RegisterIn,
    TokenOut,
    UserOut,
)
from app.services import auth as auth_service

router = APIRouter(prefix="/auth", tags=["auth"])


def _is_mobile(request: Request) -> bool:
    return request.headers.get("x-client-type", "").lower() in {"mobile", "capacitor"}


def _cookie_params() -> dict:
    settings = get_settings()
    return {
        "secure": settings.cookie_secure,
        "samesite": "none" if settings.cookie_cross_site else "lax",
        "domain": None,
    }


def set_auth_cookies(
    response: Response, *, access: str, refresh: str, csrf: str, max_age: int
) -> None:
    settings = get_settings()
    params = _cookie_params()
    response.set_cookie(
        settings.access_cookie_name,
        access,
        max_age=max_age,
        httponly=True,
        path="/",
        **params,
    )
    response.set_cookie(
        settings.refresh_cookie_name,
        refresh,
        max_age=settings.refresh_token_ttl_days * 86_400,
        httponly=True,
        path=settings.refresh_cookie_path,
        **params,
    )
    # Double-submit token: readable by JavaScript by design, never HttpOnly.
    response.set_cookie(
        settings.csrf_cookie_name,
        csrf,
        max_age=settings.refresh_token_ttl_days * 86_400,
        httponly=False,
        path="/",
        **params,
    )


def clear_auth_cookies(response: Response) -> None:
    settings = get_settings()
    params = _cookie_params()
    response.delete_cookie(settings.access_cookie_name, path="/", **params)
    response.delete_cookie(
        settings.refresh_cookie_name, path=settings.refresh_cookie_path, **params
    )
    response.delete_cookie(settings.csrf_cookie_name, path="/", **params)


def _token_response(
    request: Request,
    response: Response,
    *,
    user,
    access: str,
    refresh: str,
    csrf: str,
    ttl: int,
) -> TokenOut:
    set_auth_cookies(response, access=access, refresh=refresh, csrf=csrf, max_age=ttl)
    return TokenOut(
        access_token=access,
        expires_in=ttl,
        refresh_token=refresh if _is_mobile(request) else None,
        csrf_token=csrf,
        user=UserOut(**auth_service.user_payload(user)),
    )


@router.post("/register", response_model=TokenOut, status_code=201)
@limiter.limit(get_settings().rate_limit_register)
async def register(
    request: Request,
    response: Response,
    payload: RegisterIn,
    db: SessionDep,
) -> TokenOut:
    user = await auth_service.register_user(
        db,
        email=payload.email,
        password=payload.password,
        full_name=payload.full_name,
        phone=payload.phone,
        locale=payload.locale,
    )
    access, refresh, csrf, ttl = await auth_service.issue_session(
        db,
        user,
        user_agent=request.headers.get("user-agent"),
        ip_address=client_ip(request),
    )
    await db.commit()
    return _token_response(
        request,
        response,
        user=user,
        access=access,
        refresh=refresh,
        csrf=csrf,
        ttl=ttl,
    )


@router.post("/login", response_model=TokenOut)
@limiter.limit(get_settings().rate_limit_login)
async def login(
    request: Request,
    response: Response,
    payload: LoginIn,
    db: SessionDep,
) -> TokenOut:
    user, mfa_verified = await auth_service.authenticate(
        db, email=payload.email, password=payload.password, totp_code=payload.totp_code
    )
    access, refresh, csrf, ttl = await auth_service.issue_session(
        db,
        user,
        user_agent=request.headers.get("user-agent"),
        ip_address=client_ip(request),
        mfa_verified=mfa_verified,
    )
    await db.commit()
    return _token_response(
        request,
        response,
        user=user,
        access=access,
        refresh=refresh,
        csrf=csrf,
        ttl=ttl,
    )


@router.post("/refresh", response_model=TokenOut)
@limiter.limit("60/minute")
async def refresh(
    request: Request,
    response: Response,
    db: SessionDep,
    payload: RefreshIn | None = None,
) -> TokenOut:
    settings = get_settings()
    raw = (payload.refresh_token if payload else None) or request.cookies.get(
        settings.refresh_cookie_name
    )
    if not raw:
        from app.core.errors import ApiError

        raise ApiError("invalid_refresh", "Refresh token is missing", status_code=401)
    user, access, new_refresh, csrf, ttl = await auth_service.rotate_refresh(
        db,
        raw,
        user_agent=request.headers.get("user-agent"),
        ip_address=client_ip(request),
    )
    await db.commit()
    return _token_response(
        request,
        response,
        user=user,
        access=access,
        refresh=new_refresh,
        csrf=csrf,
        ttl=ttl,
    )


@router.post("/logout", status_code=204)
async def logout(
    request: Request,
    response: Response,
    db: SessionDep,
    auth: AuthDep,
) -> Response:
    settings = get_settings()
    await auth_service.revoke_session(db, auth.session_id)
    raw = request.cookies.get(settings.refresh_cookie_name)
    if raw:
        from sqlalchemy import select

        from app.models import AuthSession

        result = await db.execute(
            select(AuthSession).where(
                AuthSession.refresh_hash
                == auth_service.hash_refresh_token(raw)
            )
        )
        found = result.scalar_one_or_none()
        if found is not None:
            await auth_service.revoke_session(db, found.id)
    await db.commit()
    clear_auth_cookies(response)
    response.status_code = 204
    return response


@router.post("/password/forgot")
@limiter.limit("5/minute")
async def forgot_password(
    request: Request, response: Response, payload: PasswordForgotIn, db: SessionDep
) -> dict:
    code = await auth_service.request_password_reset(db, payload.email)
    await db.commit()
    # Same response whether or not the address exists (no account enumeration).
    body: dict = {"sent": True}
    if code is not None:
        body["debug_code"] = code
    return body


@router.post("/password/reset", status_code=204)
@limiter.limit("5/minute")
async def reset_password(
    request: Request, payload: PasswordResetIn, db: SessionDep
) -> Response:
    await auth_service.reset_password(
        db, email=payload.email, code=payload.code, new_password=payload.new_password
    )
    await db.commit()
    return Response(status_code=204)


@router.post("/mfa/setup", response_model=MfaSetupOut)
async def setup_mfa(auth: AuthDep, db: SessionDep) -> MfaSetupOut:
    secret, uri = await auth_service.start_mfa_enrolment(db, auth.user)
    await db.commit()
    return MfaSetupOut(secret=secret, otpauth_uri=uri)


@router.post("/mfa/enable", status_code=204)
async def enable_mfa(
    payload: MfaEnableIn, auth: AuthDep, db: SessionDep
) -> Response:
    await auth_service.confirm_mfa_enrolment(db, auth.user, payload.code)
    await db.commit()
    return Response(status_code=204)
