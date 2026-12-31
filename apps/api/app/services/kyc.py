"""KYC evidence upload service (bounded server-streamed upload)."""

from __future__ import annotations

import logging
import secrets
import tempfile
import uuid
from datetime import timedelta

from fastapi import UploadFile
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import utcnow
from app.domain.kyc_media import (
    compute_sha256_hex,
    sniff_kyc_mime,
    validate_idempotency_key,
    verify_client_sha256,
)
from app.domain.kyc_state import (
    KycDocumentSnapshot,
    KycStateError,
    assert_kyc_review_transition,
    is_evidence_eligible,
)
from app.domain.taxonomy import kyc_document_type_ids
from app.models import Provider, ProviderKYCDocument
from app.services import providers as provider_service
from app.services.kyc_storage import (
    KycObjectStore,
    KycStorageError,
    StorageVersioningError,
)

logger = logging.getLogger("clutchd.kyc")

_CHUNK_BYTES = 64 * 1024  # 64 KiB
_SPOOL_MEMORY_BYTES = 1024 * 1024  # 1 MiB before spilling to temp disk


def kyc_document_payload(doc: ProviderKYCDocument) -> dict:
    """Safe provider-facing KYC document summary.

    Never exposes internal ``storage_key`` or legacy ``file_key``.
    """
    return {
        "id": doc.id,
        "document_type": doc.document_type,
        "status": doc.status,
        "upload_status": doc.upload_status,
        "scan_status": doc.scan_status,
        "is_legacy": doc.is_legacy,
        "mime_type": doc.mime_type,
        "size_bytes": doc.size_bytes,
        "rejection_reason": doc.rejection_reason,
        "notes": doc.notes,
        "uploaded_at": doc.uploaded_at,
        "created_at": doc.created_at,
    }


async def upload_kyc_evidence(
    db: AsyncSession,
    provider: Provider,
    *,
    actor_user_id: uuid.UUID,
    document_type: str,
    identifier_masked: str | None,
    upload: UploadFile,
    idempotency_key_raw: str | None,
    client_sha256_header: str | None,
    object_store: KycObjectStore,
) -> tuple[ProviderKYCDocument, bool]:
    """Stream, validate, hash and store a KYC evidence document.

    Returns ``(document, created)``. When an ``Idempotency-Key`` matches an
    existing document for the same provider, returns ``(existing, False)``
    without touching object storage.
    """
    settings = get_settings()

    if document_type not in kyc_document_type_ids():
        raise ApiError(
            "validation_error",
            "Unsupported KYC document type",
            status_code=422,
            details={"document_type": document_type},
        )

    cleaned_identifier: str | None = None
    if identifier_masked is not None:
        stripped = identifier_masked.strip()
        if len(stripped) > 40:
            raise ApiError(
                "validation_error",
                "Masked identifier must be at most 40 characters",
                status_code=422,
            )
        cleaned_identifier = stripped or None

    try:
        idempotency_key = validate_idempotency_key(idempotency_key_raw)
    except ValueError as exc:
        raise ApiError(
            "invalid_idempotency_key",
            str(exc),
            status_code=422,
        ) from exc

    # Serialize quota checks and idempotency lookup on the provider row.
    await db.execute(
        select(Provider.id).where(Provider.id == provider.id).with_for_update()
    )

    if idempotency_key is not None:
        existing = (
            await db.execute(
                select(ProviderKYCDocument).where(
                    ProviderKYCDocument.provider_id == provider.id,
                    ProviderKYCDocument.idempotency_key == idempotency_key,
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing, False

    active_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(ProviderKYCDocument)
                .where(
                    ProviderKYCDocument.provider_id == provider.id,
                    ProviderKYCDocument.is_legacy.is_(False),
                    ProviderKYCDocument.deleted_at.is_(None),
                    ProviderKYCDocument.status.in_(("pending", "approved")),
                )
            )
        ).scalar()
        or 0
    )
    if active_count >= settings.kyc_max_active_docs_per_provider:
        raise ApiError(
            "kyc_upload_quota_exceeded",
            "Maximum active KYC documents reached for this provider",
            status_code=429,
        )

    since = utcnow() - timedelta(hours=24)
    recent_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(ProviderKYCDocument)
                .where(
                    ProviderKYCDocument.provider_id == provider.id,
                    ProviderKYCDocument.is_legacy.is_(False),
                    ProviderKYCDocument.created_at >= since,
                )
            )
        ).scalar()
        or 0
    )
    if recent_count >= settings.kyc_max_uploads_per_24h:
        raise ApiError(
            "kyc_upload_quota_exceeded",
            "Daily KYC upload quota reached for this provider",
            status_code=429,
        )

    max_bytes = settings.kyc_max_upload_bytes
    total = 0
    with tempfile.SpooledTemporaryFile(max_size=_SPOOL_MEMORY_BYTES) as spool:
        while True:
            chunk = await upload.read(_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ApiError(
                    "payload_too_large",
                    f"KYC document exceeds maximum allowed size of {max_bytes} bytes",
                    status_code=413,
                )
            spool.write(chunk)

        if total == 0:
            raise ApiError(
                "invalid_file",
                "Uploaded KYC file is empty",
                status_code=422,
            )

        spool.seek(0)
        data = spool.read()

    sniffed_mime = sniff_kyc_mime(data)
    if sniffed_mime is None:
        raise ApiError(
            "unsupported_media_type",
            "Only valid PDF, JPEG, and PNG documents are accepted",
            status_code=422,
        )

    sha256_hex = compute_sha256_hex(data)
    if client_sha256_header is not None and not verify_client_sha256(
        sha256_hex, client_sha256_header
    ):
        raise ApiError(
            "checksum_mismatch",
            "Uploaded document checksum did not match X-Content-SHA256",
            status_code=422,
        )

    document_id = uuid.uuid4()
    storage_key = f"kyc/{provider.id}/{document_id}/{secrets.token_hex(16)}"

    try:
        stored = await object_store.put_object(
            key=storage_key,
            data=data,
            content_type=sniffed_mime,
            sha256_hex=sha256_hex,
        )
    except StorageVersioningError as exc:
        logger.error(
            "kyc_storage_versioning_error",
            extra={"provider_id": str(provider.id), "document_id": str(document_id)},
        )
        raise ApiError(
            "storage_versioning_required",
            "KYC object storage versioning is required but unavailable",
            status_code=503,
        ) from exc
    except KycStorageError as exc:
        logger.error(
            "kyc_storage_write_failed",
            extra={"provider_id": str(provider.id), "document_id": str(document_id)},
        )
        raise ApiError(
            "storage_versioning_required",
            "Unable to store KYC evidence securely right now",
            status_code=503,
        ) from exc

    now = utcnow()
    document = ProviderKYCDocument(
        id=document_id,
        provider_id=provider.id,
        document_type=document_type,
        identifier_masked=cleaned_identifier,
        file_key=None,
        status="pending",
        upload_status="completed",
        scan_status="pending",
        is_legacy=False,
        storage_key=stored.key,
        storage_version_id=stored.version_id,
        mime_type=sniffed_mime,
        size_bytes=stored.size_bytes,
        sha256_hex=stored.sha256_hex,
        idempotency_key=idempotency_key,
        uploaded_by_user_id=actor_user_id,
        uploaded_at=now,
        created_at=now,
    )
    db.add(document)
    try:
        await db.flush()
    except Exception:
        # Best-effort cleanup of the newly written object version if DB write fails.
        try:
            await object_store.delete_object_version(
                key=stored.key, version_id=stored.version_id
            )
        except Exception:
            logger.warning(
                "kyc_orphan_cleanup_failed",
                extra={"provider_id": str(provider.id), "document_id": str(document_id)},
            )
        raise

    logger.info(
        "kyc_evidence_uploaded",
        extra={
            "provider_id": str(provider.id),
            "document_id": str(document_id),
            "mime_type": sniffed_mime,
            "size_bytes": stored.size_bytes,
        },
    )
    return document, True


def _doc_snapshot(doc: ProviderKYCDocument) -> KycDocumentSnapshot:
    return KycDocumentSnapshot(
        id=doc.id,
        status=doc.status,
        upload_status=doc.upload_status,
        scan_status=doc.scan_status,
        is_legacy=doc.is_legacy,
        storage_version_id=doc.storage_version_id,
        sha256_hex=doc.sha256_hex,
        deleted_at=doc.deleted_at,
    )


def admin_kyc_payload(doc: ProviderKYCDocument) -> dict:
    """Safe admin KYC queue item. Never exposes ``storage_key`` or ``file_key``."""
    eligible = is_evidence_eligible(_doc_snapshot(doc))
    return {
        "id": doc.id,
        "provider_id": doc.provider_id,
        "document_type": doc.document_type,
        "identifier_masked": doc.identifier_masked,
        "status": doc.status,
        "upload_status": doc.upload_status,
        "scan_status": doc.scan_status,
        "is_legacy": doc.is_legacy,
        "mime_type": doc.mime_type,
        "size_bytes": doc.size_bytes,
        "rejection_reason": doc.rejection_reason,
        "notes": doc.notes,
        "reviewer_email_snapshot": doc.reviewer_email_snapshot,
        "historical_reviewer_unavailable": doc.historical_reviewer_unavailable,
        "scan_engine_version": doc.scan_engine_version,
        "scanned_at": doc.scanned_at,
        "evidence_eligible": eligible,
        "preview_available": eligible,
        "created_at": doc.created_at,
    }


async def review_kyc_document(
    db: AsyncSession,
    *,
    document_id: uuid.UUID,
    status: str,
    notes: str | None,
    rejection_reason: str | None,
    superseded_by_document_id: uuid.UUID | None,
    reviewer_id: uuid.UUID,
    reviewer_email: str | None,
) -> ProviderKYCDocument:
    """Apply an enforced KYC review decision under ``providers -> document`` lock."""
    provider_id = (
        await db.execute(
            select(ProviderKYCDocument.provider_id).where(
                ProviderKYCDocument.id == document_id
            )
        )
    ).scalar_one_or_none()
    if provider_id is None:
        raise ApiError("not_found", "Document not found", status_code=404)

    # Global lock order: provider row FIRST, then KYC document row(s).
    await db.execute(
        select(Provider.id).where(Provider.id == provider_id).with_for_update()
    )
    document = (
        await db.execute(
            select(ProviderKYCDocument)
            .where(ProviderKYCDocument.id == document_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if document is None:
        raise ApiError("not_found", "Document not found", status_code=404)

    try:
        assert_kyc_review_transition(
            _doc_snapshot(document),
            target_status=status,
            rejection_reason=rejection_reason,
            superseded_by_document_id=superseded_by_document_id,
        )
    except KycStateError as exc:
        http_status = 422 if exc.code == "validation_error" else 409
        raise ApiError(exc.code, exc.message, status_code=http_status) from exc

    now = utcnow()
    if status == "superseded":
        assert superseded_by_document_id is not None
        replacement = (
            await db.execute(
                select(ProviderKYCDocument)
                .where(
                    ProviderKYCDocument.id == superseded_by_document_id,
                    ProviderKYCDocument.provider_id == provider_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if replacement is None:
            raise ApiError(
                "not_found",
                "Replacement KYC document not found for this provider",
                status_code=404,
            )
        if replacement.status != "approved" or not is_evidence_eligible(
            _doc_snapshot(replacement)
        ):
            raise ApiError(
                "kyc_evidence_not_eligible",
                "Replacement document must be approved, completed, and scan-clean",
                status_code=409,
            )
        document.status = "superseded"
        document.superseded_by_document_id = replacement.id
        document.superseded_by_user_id = reviewer_id
        document.superseded_at = now
        if notes is not None:
            document.notes = notes
        await db.flush()
        return document

    document.status = status
    document.notes = notes
    document.reviewed_by_user_id = reviewer_id
    document.reviewer_user_id_snapshot = reviewer_id
    document.reviewer_email_snapshot = reviewer_email
    document.historical_reviewer_unavailable = False
    document.reviewed_at = now
    if status == "rejected":
        document.rejection_reason = rejection_reason
    await db.flush()
    return document


async def verify_provider_with_kyc_gate(
    db: AsyncSession,
    *,
    provider_id: uuid.UUID,
    verified: bool,
    actor_id: uuid.UUID,
) -> Provider:
    """Verify or unverify a provider under the ``providers`` row lock."""
    provider = (
        await db.execute(
            select(Provider).where(Provider.id == provider_id).with_for_update()
        )
    ).scalar_one_or_none()
    if provider is None:
        raise ApiError("not_found", "Provider not found", status_code=404)

    if verified:
        eligible_count = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(ProviderKYCDocument)
                    .where(
                        ProviderKYCDocument.provider_id == provider.id,
                        ProviderKYCDocument.is_legacy.is_(False),
                        ProviderKYCDocument.status == "approved",
                        ProviderKYCDocument.upload_status == "completed",
                        ProviderKYCDocument.scan_status == "clean",
                        ProviderKYCDocument.storage_version_id.is_not(None),
                        ProviderKYCDocument.sha256_hex.is_not(None),
                        ProviderKYCDocument.deleted_at.is_(None),
                    )
                )
            ).scalar()
            or 0
        )
        if eligible_count == 0:
            raise ApiError(
                "kyc_required",
                "Approve at least one scanned KYC evidence document before verifying the provider",
                status_code=409,
            )

    return await provider_service.set_verification(
        db, provider, verified=verified, actor_id=actor_id
    )


async def load_clean_evidence_bytes(
    db: AsyncSession,
    *,
    document_id: uuid.UUID,
    object_store: KycObjectStore,
) -> tuple[ProviderKYCDocument, bytes]:
    """Load exact pinned clean bytes for safe rasterized admin preview."""
    settings = get_settings()
    document = await db.get(ProviderKYCDocument, document_id)
    if document is None:
        raise ApiError("not_found", "Document not found", status_code=404)
    if not is_evidence_eligible(_doc_snapshot(document)) or not document.storage_key:
        raise ApiError(
            "kyc_evidence_not_eligible",
            "Only completed, malware-clean, version-pinned evidence can be previewed",
            status_code=409,
        )
    try:
        data = await object_store.get_object_version(
            key=document.storage_key,
            version_id=str(document.storage_version_id),
            max_bytes=settings.kyc_max_upload_bytes,
        )
    except KycStorageError as exc:
        raise ApiError(
            "preview_unavailable",
            "Document preview is temporarily unavailable",
            status_code=422,
        ) from exc

    if compute_sha256_hex(data) != (document.sha256_hex or "").lower():
        raise ApiError(
            "preview_unavailable",
            "Document integrity check failed; preview blocked",
            status_code=422,
        )
    return document, data
