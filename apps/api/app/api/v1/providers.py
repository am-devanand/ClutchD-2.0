from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Query
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep, owned_provider
from app.core.errors import ApiError
from app.models import ProviderKYCDocument
from app.schemas import (
    KycIn,
    ProviderIn,
    ProviderMatchOut,
    ProviderOut,
    ProviderUpdate,
)
from app.services import providers as provider_service

router = APIRouter(prefix="/providers", tags=["providers"])


@router.get("/search", response_model=list[ProviderMatchOut])
async def search(
    auth: AuthDep,
    db: SessionDep,
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
    issue_tag: str | None = None,
    service_id: str | None = None,
    kind: str | None = Query(default=None, pattern="^(mechanic|virtual_garage|physical_garage)$"),
    limit: int = Query(default=10, ge=1, le=30),
) -> list[ProviderMatchOut]:
    return await provider_service.search_providers(
        db,
        lat=lat,
        lon=lon,
        issue_tag=issue_tag,
        service_id=service_id,
        kind=kind,
        limit=limit,
    )


@router.post("", response_model=ProviderOut, status_code=201)
async def create_provider(
    payload: ProviderIn, auth: AuthDep, db: SessionDep
) -> ProviderOut:
    provider = await provider_service.create_provider(db, auth.user, payload)
    await db.commit()
    return ProviderOut(**provider_service.provider_payload(provider))


@router.get("/me", response_model=list[ProviderOut])
async def my_providers(auth: AuthDep, db: SessionDep) -> list[ProviderOut]:
    items = await provider_service.my_providers(db, auth.user_id)
    return [ProviderOut(**provider_service.provider_payload(item)) for item in items]


@router.get("/{provider_id}", response_model=ProviderOut)
async def get_provider(
    provider_id: UUID, auth: AuthDep, db: SessionDep
) -> ProviderOut:
    from app.models import Provider

    provider = await db.get(Provider, provider_id)
    if provider is None:
        raise ApiError("not_found", "Provider not found", status_code=404)
    return ProviderOut(**provider_service.provider_payload(provider))


@router.patch("/{provider_id}", response_model=ProviderOut)
async def update_provider(
    provider_id: UUID, payload: ProviderUpdate, auth: AuthDep, db: SessionDep
) -> ProviderOut:
    provider = await owned_provider(db, provider_id, auth.user_id)
    await provider_service.update_provider(db, provider, payload)
    await db.commit()
    return ProviderOut(**provider_service.provider_payload(provider))


@router.post("/{provider_id}/kyc", status_code=201)
async def upload_kyc(
    provider_id: UUID, payload: KycIn, auth: AuthDep, db: SessionDep
) -> dict:
    provider = await owned_provider(db, provider_id, auth.user_id)
    document = await provider_service.add_kyc(
        db,
        provider,
        document_type=payload.document_type,
        identifier_masked=payload.identifier_masked,
    )
    await db.commit()
    return {"id": document.id, "status": document.status}


@router.get("/{provider_id}/kyc")
async def list_kyc(
    provider_id: UUID, auth: AuthDep, db: SessionDep
) -> list[dict]:
    provider = await owned_provider(db, provider_id, auth.user_id)
    result = await db.execute(
        select(ProviderKYCDocument).where(
            ProviderKYCDocument.provider_id == provider.id
        )
    )
    return [
        {
            "id": doc.id,
            "document_type": doc.document_type,
            "status": doc.status,
            "notes": doc.notes,
            "created_at": doc.created_at,
        }
        for doc in result.scalars()
    ]
