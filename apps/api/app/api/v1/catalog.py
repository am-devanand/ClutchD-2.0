from __future__ import annotations

from fastapi import APIRouter, Query

from app.domain.taxonomy import (
    expertise_ids,
    issue_tags,
    load_taxonomy,
    services,
)
from app.schemas import ORMModel  # noqa: F401  (ensures pydantic plugins loaded)

router = APIRouter(prefix="/catalog", tags=["catalog"])


@router.get("/taxonomy")
async def taxonomy() -> dict:
    """The entire canonical taxonomy, labels in English and Tamil."""
    return load_taxonomy()


@router.get("/issues")
async def list_issues(locale: str = Query(default="en", pattern="^(en|ta)$")) -> list[dict]:
    return [
        {
            "id": tag.id,
            "label": tag.label_ta if locale == "ta" else tag.label_en,
            "expertise": tag.expertise,
            "urgency": tag.urgency,
            "estimate_paise": {"min": tag.min_paise, "max": tag.max_paise},
        }
        for tag in issue_tags().values()
    ]


@router.get("/services")
async def list_services(
    locale: str = Query(default="en", pattern="^(en|ta)$")
) -> list[dict]:
    return [
        {
            "id": service.id,
            "category_id": service.category_id,
            "expertise": service.expertise,
            "label": service.label_ta if locale == "ta" else service.label_en,
        }
        for service in services().values()
    ]


@router.get("/expertise")
async def list_expertise() -> list[str]:
    return sorted(expertise_ids())
