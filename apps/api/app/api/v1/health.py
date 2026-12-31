from __future__ import annotations

from fastapi import APIRouter, Response
from sqlalchemy import text

from app.api.deps import SessionDep
from app.core.config import get_settings

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "service": settings.app_name,
        "env": settings.app_env,
    }


@router.get("/health/ready")
async def ready(db: SessionDep, response: Response) -> dict:
    checks: dict[str, str] = {}
    try:
        await db.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "error"
        response.status_code = 503

    settings = get_settings()
    if settings.kyc_scanner_backend == "clamav":
        from app.services.kyc_scanner import get_kyc_scanner

        try:
            sig = await get_kyc_scanner().check_signature_health()
            if sig.healthy:
                checks["kyc_scanner"] = "ok"
            else:
                checks["kyc_scanner"] = "degraded"
                response.status_code = 503
        except Exception:
            checks["kyc_scanner"] = "error"
            response.status_code = 503

    healthy = all(value == "ok" for value in checks.values())
    return {"status": "ok" if healthy else "degraded", "checks": checks}
