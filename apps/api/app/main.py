"""FastAPI application factory."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import (
    admin,
    auth,
    bookings,
    catalog,
    geocode,
    health,
    me,
    payments,
    providers,
    vehicles,
    ws,
)
from app.core.config import get_settings
from app.core.errors import install_error_handlers
from app.core.limiter import limiter
from app.core.logging import configure_logging, get_logger
from app.core.middleware import (
    OriginCSRFMiddleware,
    RequestContextMiddleware,
    RequestSizeLimitMiddleware,
    SecurityHeadersMiddleware,
)
from app.db.session import dispose_engine
from app.ws.manager import manager

logger = get_logger("clutchd.app")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Cookie flags are validated by Settings, which refuses to boot production
    # with COOKIE_SECURE=false. A warning here would be unreachable, so the
    # enforcement lives in app/core/config.py instead.
    logger.info("startup", extra={"path": "/", "method": "LIFESPAN"})
    settings = get_settings()
    try:
        await manager.start_redis_pubsub(settings.redis_url)
    except Exception as exc:
        logger.warning(
            "ws_pubsub_unavailable_at_startup",
            extra={"path": "/", "method": "LIFESPAN", "reason": type(exc).__name__},
        )
    yield
    await manager.stop_redis_pubsub()
    await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.debug)

    app = FastAPI(
        title=settings.app_name,
        version="2.0.0",
        docs_url="/docs" if not settings.is_production else None,
        redoc_url=None,
        openapi_url="/openapi.json" if not settings.is_production else None,
        lifespan=lifespan,
    )
    app.state.limiter = limiter
    install_error_handlers(app)

    # Middleware is added inner-to-outer: the last one added runs first.
    app.add_middleware(
        RequestSizeLimitMiddleware, max_bytes=settings.max_upload_mb * 1024 * 1024
    )
    app.add_middleware(RequestContextMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(OriginCSRFMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-CSRF-Token",
            "X-Request-ID",
            "X-Client-Type",
            "Idempotency-Key",
        ],
        expose_headers=["X-Request-ID", "Retry-After"],
    )

    app.include_router(health.router)
    for module in (
        auth,
        me,
        catalog,
        providers,
        vehicles,
        bookings,
        payments,
        geocode,
        admin,
    ):
        app.include_router(module.router, prefix=settings.api_prefix)
    app.include_router(ws.router)

    @app.get("/", include_in_schema=False)
    async def root() -> dict:
        return {"name": settings.app_name, "version": "2.0.0", "docs": "/docs"}

    return app


app = create_app()
