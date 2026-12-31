from uuid import UUID

from fastapi import APIRouter, File, Form, Header, Query, Request, Response, UploadFile
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep, owned_provider
from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.limiter import limiter
from app.models import ProviderKYCDocument
from app.schemas import (
    KycIn,
    ProviderIn,
    ProviderMatchOut,
    ProviderMemberIn,
    ProviderMemberOut,
    ProviderOut,
    ProviderPaymentSummaryOut,
    ProviderUpdate,
)
from app.services import kyc as kyc_service
from app.services import providers as provider_service
from app.services.kyc_storage import get_kyc_object_store

# NOTE: Do NOT add `from __future__ import annotations` in this module —
# slowapi inspects real route signatures at registration time.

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


@router.post("/{provider_id}/kyc/upload", status_code=201)
@limiter.limit(lambda: get_settings().rate_limit_upload)
async def upload_kyc_evidence(
    request: Request,
    response: Response,
    provider_id: UUID,
    auth: AuthDep,
    db: SessionDep,
    document_type: str = Form(...),
    identifier_masked: str | None = Form(default=None),
    file: UploadFile = File(...),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    x_content_sha256: str | None = Header(default=None, alias="X-Content-SHA256"),
) -> dict:
    provider = await owned_provider(db, provider_id, auth.user_id)
    object_store = get_kyc_object_store()
    document, created = await kyc_service.upload_kyc_evidence(
        db,
        provider,
        actor_user_id=auth.user_id,
        document_type=document_type,
        identifier_masked=identifier_masked,
        upload=file,
        idempotency_key_raw=idempotency_key,
        client_sha256_header=x_content_sha256,
        object_store=object_store,
    )
    await db.commit()
    if not created:
        response.status_code = 200
    return kyc_service.kyc_document_payload(document)


@router.post("/{provider_id}/kyc", status_code=201)
async def upload_kyc(
    provider_id: UUID, payload: KycIn, auth: AuthDep, db: SessionDep
) -> dict:
    settings = get_settings()
    if not settings.kyc_allow_legacy_identifier_only:
        raise ApiError(
            "kyc_upload_required",
            "Identifier-only KYC submissions are retired; upload document evidence instead",
            status_code=410,
        )
    provider = await owned_provider(db, provider_id, auth.user_id)
    document = await provider_service.add_kyc(
        db,
        provider,
        document_type=payload.document_type,
        identifier_masked=payload.identifier_masked,
    )
    await db.commit()
    return {"id": document.id, "status": document.status, "evidence_required": True}


@router.get("/{provider_id}/kyc")
async def list_kyc(
    provider_id: UUID, auth: AuthDep, db: SessionDep
) -> list[dict]:
    provider = await owned_provider(db, provider_id, auth.user_id)
    result = await db.execute(
        select(ProviderKYCDocument)
        .where(ProviderKYCDocument.provider_id == provider.id)
        .order_by(ProviderKYCDocument.created_at.desc())
    )
    return [kyc_service.kyc_document_payload(doc) for doc in result.scalars()]


@router.get("/{provider_id}/payment-summary", response_model=ProviderPaymentSummaryOut)
async def get_payment_summary(
    provider_id: UUID, auth: AuthDep, db: SessionDep
) -> ProviderPaymentSummaryOut:
    # Owner-only until an explicit finance/bookkeeper role exists.
    provider = await owned_provider(db, provider_id, auth.user_id, allow_member=False)
    data = await provider_service.provider_payment_summary(db, provider)
    return ProviderPaymentSummaryOut(**data)


@router.get("/{provider_id}/members", response_model=list[ProviderMemberOut])
async def list_members(
    provider_id: UUID, auth: AuthDep, db: SessionDep
) -> list[ProviderMemberOut]:
    provider = await owned_provider(db, provider_id, auth.user_id, allow_member=True)
    items = await provider_service.list_provider_members(db, provider)
    return [ProviderMemberOut(**item) for item in items]


@router.post("/{provider_id}/members", response_model=ProviderMemberOut, status_code=201)
async def add_member(
    provider_id: UUID, payload: ProviderMemberIn, auth: AuthDep, db: SessionDep
) -> ProviderMemberOut:
    provider = await owned_provider(db, provider_id, auth.user_id, allow_member=False)
    item = await provider_service.add_provider_member(db, provider, email=payload.email)
    await db.commit()
    return ProviderMemberOut(**item)


@router.delete("/{provider_id}/members/{member_user_id}", status_code=204)
async def remove_member(
    provider_id: UUID, member_user_id: UUID, auth: AuthDep, db: SessionDep
) -> Response:
    provider = await owned_provider(db, provider_id, auth.user_id, allow_member=False)
    await provider_service.remove_provider_member(
        db, provider, member_user_id=member_user_id
    )
    await db.commit()
    return Response(status_code=204)
