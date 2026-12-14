from __future__ import annotations

import time
import uuid
from urllib.parse import urlsplit

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import get_settings
from app.core.errors import error_body
from app.core.logging import get_logger

logger = get_logger("clutchd.http")

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _origin(value: str) -> tuple[str, str] | None:
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    if not parts.scheme or not parts.netloc:
        return None
    return parts.scheme.lower(), parts.netloc.lower()


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
        request.state.request_id = request_id
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            logger.exception(
                "request_failed",
                extra={
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                },
            )
            raise
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        response.headers["X-Request-ID"] = request_id
        logger.info(
            "request",
            extra={
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        settings = get_settings()
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy", "geolocation=(self), camera=(), microphone=()"
        )
        response.headers.setdefault("Cross-Origin-Resource-Policy", "same-site")
        if settings.is_production:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        if request.url.path.startswith(settings.api_prefix):
            response.headers.setdefault("Cache-Control", "no-store")
        return response


class RequestSizeLimitMiddleware:
    """Reject oversized bodies even when Content-Length is absent (chunked)."""

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers") or [])
        content_length = headers.get(b"content-length")
        if content_length:
            try:
                if int(content_length) > self.max_bytes:
                    await self._reject(scope, receive, send)
                    return
            except ValueError:
                await self._reject(scope, receive, send)
                return

        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise _BodyTooLarge
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _BodyTooLarge:
            await self._reject(scope, receive, send)

    async def _reject(self, scope: Scope, receive: Receive, send: Send) -> None:
        request_id = scope.get("state", {}).get("request_id", "unknown")
        response = JSONResponse(
            status_code=413,
            content=error_body("payload_too_large", "Request body is too large.", request_id),
        )
        await response(scope, receive, send)


class _BodyTooLarge(Exception):
    pass


class OriginCSRFMiddleware(BaseHTTPMiddleware):
    """Browser-origin validation plus double-submit CSRF for cookie sessions.

    * Rejects unsafe requests whose Origin is present but untrusted.
    * When authentication is cookie-based (no Authorization header), requires
      ``X-CSRF-Token`` to match the non-HttpOnly CSRF cookie.
    * Bearer-token clients (mobile) are not subject to CSRF, and login/webhook
      endpoints are exempt because no authenticated cookie is required yet.
    """

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)
        self.settings = get_settings()
        self.allowed = {_origin(o) for o in self.settings.allowed_origins if _origin(o)}
        self.exempt_paths = {
            f"{self.settings.api_prefix}/auth/login",
            f"{self.settings.api_prefix}/auth/register",
            f"{self.settings.api_prefix}/auth/refresh",
            f"{self.settings.api_prefix}/auth/logout",
            f"{self.settings.api_prefix}/auth/password/forgot",
            f"{self.settings.api_prefix}/auth/password/reset",
            f"{self.settings.api_prefix}/payments/webhook",
            # The public checkout exchange is authenticated by its single-use
            # token, not by a cookie or CSRF token. It deliberately carries no
            # credentials; Origin is still restricted to PUBLIC_CHECKOUT_ORIGIN
            # through ``allowed_origins``.
            f"{self.settings.api_prefix}/payments/checkout-sessions/exchange",
        }

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        if request.method in UNSAFE_METHODS:
            origin_header = request.headers.get("origin")
            if origin_header:
                origin = _origin(origin_header)
                if origin not in self.allowed and not self._is_allowed_dev_origin(origin):
                    return JSONResponse(
                        status_code=403,
                        content=error_body(
                            "origin_not_allowed",
                            "Request origin is not allowed.",
                            getattr(request.state, "request_id", "unknown"),
                        ),
                    )

            is_exempt = request.url.path in self.exempt_paths
            has_bearer = request.headers.get("authorization", "").lower().startswith("bearer ")
            has_access_cookie = self.settings.access_cookie_name in request.cookies
            if not is_exempt and has_access_cookie and not has_bearer:
                csrf_cookie = request.cookies.get(self.settings.csrf_cookie_name)
                csrf_header = request.headers.get(self.settings.csrf_header_name)
                if not csrf_cookie or not csrf_header or csrf_cookie != csrf_header:
                    return JSONResponse(
                        status_code=403,
                        content=error_body(
                            "csrf_failed",
                            "CSRF token missing or invalid.",
                            getattr(request.state, "request_id", "unknown"),
                        ),
                    )

        return await call_next(request)

    def _is_allowed_dev_origin(self, origin: tuple[str, str] | None) -> bool:
        if not self.settings.allow_localhost_origins or origin is None:
            return False
        scheme, netloc = origin
        host = netloc.split(":")[0]
        return scheme in {"http", "https", "capacitor"} and host in {
            "localhost",
            "127.0.0.1",
        }
