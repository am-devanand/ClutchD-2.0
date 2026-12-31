"""Durable lease-fenced KYC malware scanner job."""

from __future__ import annotations

import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.base import utcnow
from app.db.session import get_session_factory
from app.domain.kyc_media import compute_sha256_hex, sniff_kyc_mime
from app.models import AuditLog, ProviderKYCDocument
from app.services.kyc_scanner import (
    MalwareScanner,
    TransientScannerError,
    get_kyc_scanner,
)
from app.services.kyc_storage import (
    KycObjectStore,
    KycStorageError,
    get_kyc_object_store,
)

logger = logging.getLogger("clutchd.jobs.scan_kyc")


@dataclass(frozen=True)
class ClaimedKycScan:
    document_id: uuid.UUID
    provider_id: uuid.UUID
    storage_key: str
    storage_version_id: str
    sha256_hex: str
    mime_type: str
    lease_token: str
    attempts: int


@dataclass(frozen=True)
class KycScanBatchResult:
    claimed: int = 0
    clean: int = 0
    infected: int = 0
    errors: int = 0
    retried: int = 0
    skipped_unhealthy: bool = False


async def claim_pending_kyc_scans(
    db: AsyncSession,
    *,
    batch_size: int,
    lease_seconds: int,
    max_attempts: int,
) -> list[ClaimedKycScan]:
    """Claim pending uploaded KYC documents with a unique fencing lease token."""
    now = utcnow()
    leased_until = now + timedelta(seconds=lease_seconds)

    query = (
        select(ProviderKYCDocument)
        .where(
            ProviderKYCDocument.is_legacy.is_(False),
            ProviderKYCDocument.upload_status == "completed",
            ProviderKYCDocument.deleted_at.is_(None),
            ProviderKYCDocument.scan_status == "pending",
            ProviderKYCDocument.scan_attempts < max_attempts,
            ProviderKYCDocument.storage_key.is_not(None),
            ProviderKYCDocument.storage_version_id.is_not(None),
            or_(
                ProviderKYCDocument.scan_leased_until.is_(None),
                ProviderKYCDocument.scan_leased_until < now,
            ),
        )
        .order_by(ProviderKYCDocument.created_at.asc())
        .limit(batch_size)
    )
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)

    rows = list((await db.execute(query)).scalars())
    claimed: list[ClaimedKycScan] = []
    for doc in rows:
        token = secrets.token_hex(16)
        doc.scan_lease_token = token
        doc.scan_leased_until = leased_until
        doc.scan_attempts = int(doc.scan_attempts or 0) + 1
        claimed.append(
            ClaimedKycScan(
                document_id=doc.id,
                provider_id=doc.provider_id,
                storage_key=str(doc.storage_key),
                storage_version_id=str(doc.storage_version_id),
                sha256_hex=str(doc.sha256_hex or ""),
                mime_type=str(doc.mime_type or ""),
                lease_token=token,
                attempts=doc.scan_attempts,
            )
        )
    if claimed:
        await db.commit()
    return claimed


async def finalize_kyc_scan_result(
    db: AsyncSession,
    *,
    document_id: uuid.UUID,
    lease_token: str,
    scan_status: str,
    engine_version: str | None = None,
    scan_error: str | None = None,
    clear_lease_only: bool = False,
) -> bool:
    """Apply a scan outcome fenced on ``scan_lease_token`` and ``pending``.

    Returns ``True`` iff this worker still held the lease and updated the row.
    """
    values: dict = {
        "scan_lease_token": None,
        "scan_leased_until": None,
    }
    if not clear_lease_only:
        values["scan_status"] = scan_status
        values["scanned_at"] = utcnow()
        if engine_version is not None:
            values["scan_engine_version"] = engine_version[:128]
        values["scan_error"] = scan_error[:500] if scan_error else None

    result = await db.execute(
        update(ProviderKYCDocument)
        .where(
            ProviderKYCDocument.id == document_id,
            ProviderKYCDocument.scan_lease_token == lease_token,
            ProviderKYCDocument.scan_status == "pending",
        )
        .values(**values)
    )
    return int(result.rowcount or 0) == 1


async def _record_scan_audit(
    db: AsyncSession, *, action: str, document_id: uuid.UUID, provider_id: uuid.UUID, reason: str
) -> None:
    db.add(
        AuditLog(
            actor_user_id=None,
            action=action,
            entity_type="kyc_document",
            entity_id=str(document_id),
            payload={"provider_id": str(provider_id), "reason": reason},
        )
    )


async def scan_kyc_batch(
    db: AsyncSession,
    *,
    object_store: KycObjectStore,
    scanner: MalwareScanner,
    batch_size: int | None = None,
    lease_seconds: int | None = None,
    max_attempts: int | None = None,
    max_bytes: int | None = None,
) -> KycScanBatchResult:
    """Check signature freshness, claim pending uploads, verify integrity & scan."""
    settings = get_settings()
    batch_size = batch_size if batch_size is not None else settings.kyc_scan_batch_size
    lease_seconds = lease_seconds if lease_seconds is not None else settings.kyc_scan_lease_seconds
    max_attempts = max_attempts if max_attempts is not None else settings.kyc_scan_max_attempts
    max_bytes = max_bytes if max_bytes is not None else settings.kyc_max_upload_bytes

    health = await scanner.check_signature_health()
    if not health.healthy:
        logger.warning(
            "kyc_scanner_unhealthy",
            extra={"reason": health.reason or "unknown", "engine": health.engine_version},
        )
        return KycScanBatchResult(skipped_unhealthy=True)

    claimed = await claim_pending_kyc_scans(
        db,
        batch_size=batch_size,
        lease_seconds=lease_seconds,
        max_attempts=max_attempts,
    )
    if not claimed:
        return KycScanBatchResult()

    clean = infected = errors = retried = 0
    for item in claimed:
        try:
            data = await object_store.get_object_version(
                key=item.storage_key,
                version_id=item.storage_version_id,
                max_bytes=max_bytes,
            )
        except KycStorageError:
            updated = await finalize_kyc_scan_result(
                db,
                document_id=item.document_id,
                lease_token=item.lease_token,
                scan_status="error",
                engine_version=health.engine_version,
                scan_error="integrity_mismatch",
            )
            if updated:
                await _record_scan_audit(
                    db,
                    action="kyc.scan_integrity_mismatch",
                    document_id=item.document_id,
                    provider_id=item.provider_id,
                    reason="storage_read_failed",
                )
                await db.commit()
                errors += 1
            continue

        actual_sha = compute_sha256_hex(data)
        sniffed = sniff_kyc_mime(data)
        if actual_sha != item.sha256_hex.lower() or sniffed != item.mime_type:
            updated = await finalize_kyc_scan_result(
                db,
                document_id=item.document_id,
                lease_token=item.lease_token,
                scan_status="error",
                engine_version=health.engine_version,
                scan_error="integrity_mismatch",
            )
            if updated:
                await _record_scan_audit(
                    db,
                    action="kyc.scan_integrity_mismatch",
                    document_id=item.document_id,
                    provider_id=item.provider_id,
                    reason="checksum_or_mime_mismatch",
                )
                await db.commit()
                errors += 1
            continue

        try:
            verdict = await scanner.scan_bytes(data)
        except (TransientScannerError, OSError):
            if item.attempts >= max_attempts:
                updated = await finalize_kyc_scan_result(
                    db,
                    document_id=item.document_id,
                    lease_token=item.lease_token,
                    scan_status="error",
                    engine_version=health.engine_version,
                    scan_error="scan_max_attempts_exceeded",
                )
                if updated:
                    await db.commit()
                    errors += 1
            else:
                updated = await finalize_kyc_scan_result(
                    db,
                    document_id=item.document_id,
                    lease_token=item.lease_token,
                    scan_status="pending",
                    clear_lease_only=True,
                )
                if updated:
                    await db.commit()
                    retried += 1
            continue

        if verdict.status == "clean":
            updated = await finalize_kyc_scan_result(
                db,
                document_id=item.document_id,
                lease_token=item.lease_token,
                scan_status="clean",
                engine_version=verdict.engine_version,
            )
            if updated:
                await db.commit()
                clean += 1
        else:
            updated = await finalize_kyc_scan_result(
                db,
                document_id=item.document_id,
                lease_token=item.lease_token,
                scan_status="infected",
                engine_version=verdict.engine_version,
                scan_error=verdict.signature or "infected",
            )
            if updated:
                await _record_scan_audit(
                    db,
                    action="kyc.infected_detected",
                    document_id=item.document_id,
                    provider_id=item.provider_id,
                    reason=verdict.signature or "infected",
                )
                await db.commit()
                infected += 1

    return KycScanBatchResult(
        claimed=len(claimed),
        clean=clean,
        infected=infected,
        errors=errors,
        retried=retried,
    )


async def run_once() -> KycScanBatchResult:
    async with get_session_factory()() as db:
        return await scan_kyc_batch(
            db,
            object_store=get_kyc_object_store(),
            scanner=get_kyc_scanner(),
        )
