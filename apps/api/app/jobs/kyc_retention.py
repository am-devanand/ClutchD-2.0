"""Configurable, non-destructive-by-default KYC retention and orphan sweeper.

Implements VG-02 M2e:
- Dry-run unless ``settings.kyc_retention_enforcement_enabled`` is True.
- Never touches legacy identifier-only records or active ``approved`` evidence.
- Holds ``infected`` evidence unless ``settings.kyc_auto_delete_infected`` is True.
- DB-first deletion: marks ``deleted_at`` + ``deletion_reason`` first, then deletes
  the pinned object version and sets ``storage_deleted_at`` with an ``AuditLog``
  entry. Transient storage failures leave ``storage_deleted_at`` NULL for retry.
- Orphan sweeper: finds objects under ``kyc/`` older than
  ``settings.kyc_orphan_min_age_hours`` not actively referenced by any row.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.base import utcnow
from app.models import AuditLog, ProviderKYCDocument
from app.services.kyc_storage import KycObjectStore, KycStorageError

logger = logging.getLogger("clutchd.jobs.kyc_retention")


@dataclass(frozen=True)
class KycRetentionResult:
    dry_run: bool
    candidates_marked: int = 0
    storage_deleted: int = 0
    storage_errors: int = 0
    skipped_infected: int = 0
    orphans_found: int = 0
    orphans_deleted: int = 0
    orphan_errors: int = 0


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _retention_reason(
    doc: ProviderKYCDocument, *, settings: Settings, now: datetime
) -> tuple[str | None, bool]:
    """Return ``(deletion_reason, skipped_infected)`` for a non-deleted row."""
    if doc.is_legacy or doc.status == "approved":
        return None, False

    if doc.scan_status == "infected" and not settings.kyc_auto_delete_infected:
        return None, True

    if doc.scan_status == "infected" and settings.kyc_auto_delete_infected:
        anchor = _as_utc(doc.scanned_at or doc.uploaded_at or doc.created_at)
        cutoff = now - timedelta(days=settings.kyc_retention_days_incomplete)
        if anchor is not None and anchor <= cutoff:
            return "retention_infected", False
        return None, False

    if doc.upload_status in {"initiated", "failed", "expired"}:
        anchor = _as_utc(doc.created_at)
        cutoff = now - timedelta(days=settings.kyc_retention_days_incomplete)
        if anchor is not None and anchor <= cutoff:
            return "retention_incomplete", False
        return None, False

    if doc.status == "rejected":
        anchor = _as_utc(doc.reviewed_at or doc.created_at)
        cutoff = now - timedelta(days=settings.kyc_retention_days_rejected)
        if anchor is not None and anchor <= cutoff:
            return "retention_rejected", False
        return None, False

    if doc.status == "superseded":
        anchor = _as_utc(doc.superseded_at or doc.created_at)
        cutoff = now - timedelta(days=settings.kyc_retention_days_superseded)
        if anchor is not None and anchor <= cutoff:
            return "retention_superseded", False
        return None, False

    return None, False


async def run_kyc_retention_sweep(
    db: AsyncSession,
    *,
    object_store: KycObjectStore,
    settings: Settings | None = None,
    enforce: bool | None = None,
    now: datetime | None = None,
    orphan_limit: int = 1_000,
) -> KycRetentionResult:
    """Run one retention and orphan-sweep pass.

    Destructive writes only occur when ``settings.kyc_retention_enforcement_enabled``
    is ``True`` (and ``enforce`` is not explicitly ``False``).
    """
    cfg = settings or get_settings()
    current = _as_utc(now) or utcnow()
    effective_enforce = (
        bool(cfg.kyc_retention_enforcement_enabled)
        if enforce is None
        else (bool(enforce) and bool(cfg.kyc_retention_enforcement_enabled))
    )
    dry_run = not effective_enforce

    candidates_marked = 0
    storage_deleted = 0
    storage_errors = 0
    skipped_infected = 0
    orphans_found = 0
    orphans_deleted = 0
    orphan_errors = 0

    rows = list(
        (
            await db.execute(
                select(ProviderKYCDocument).where(
                    ProviderKYCDocument.is_legacy.is_(False),
                )
            )
        ).scalars()
    )

    pending_storage_deletes: list[ProviderKYCDocument] = []
    active_refs: set[tuple[str, str | None]] = set()

    for doc in rows:
        if doc.storage_key and doc.storage_deleted_at is None:
            active_refs.add((doc.storage_key, doc.storage_version_id))

        if doc.deleted_at is None:
            reason, held_infected = _retention_reason(doc, settings=cfg, now=current)
            if held_infected:
                skipped_infected += 1
                continue
            if reason is None:
                continue
            candidates_marked += 1
            if effective_enforce:
                doc.deleted_at = current
                doc.deletion_reason = reason
                pending_storage_deletes.append(doc)
        elif doc.storage_deleted_at is None:
            if doc.scan_status == "infected" and not cfg.kyc_auto_delete_infected:
                skipped_infected += 1
                continue
            if doc.status == "approved":
                continue
            pending_storage_deletes.append(doc)

    # Flush DB-first deleted_at markers before touching object storage.
    if effective_enforce and candidates_marked > 0:
        await db.commit()

    if effective_enforce:
        for doc in pending_storage_deletes:
            if not doc.storage_key or not doc.storage_version_id:
                doc.storage_deleted_at = current
                await db.commit()
                continue
            try:
                await object_store.delete_object_version(
                    key=doc.storage_key,
                    version_id=doc.storage_version_id,
                )
            except (KycStorageError, OSError) as exc:
                storage_errors += 1
                logger.warning(
                    "kyc_retention_storage_delete_failed",
                    extra={
                        "document_id": str(doc.id),
                        "error_type": type(exc).__name__,
                    },
                )
                continue

            doc.storage_deleted_at = current
            active_refs.discard((doc.storage_key, doc.storage_version_id))
            db.add(
                AuditLog(
                    actor_user_id=None,
                    action="kyc.storage_deleted",
                    entity_type="kyc_document",
                    entity_id=str(doc.id),
                    payload={
                        "provider_id": str(doc.provider_id),
                        "storage_key": doc.storage_key,
                        "storage_version_id": doc.storage_version_id,
                        "reason": doc.deletion_reason,
                    },
                )
            )
            storage_deleted += 1
            await db.commit()

    orphan_cutoff = current - timedelta(hours=cfg.kyc_orphan_min_age_hours)
    stored_refs = await object_store.list_keys(prefix="kyc/", limit=orphan_limit)
    for ref in stored_refs:
        if (ref.key, ref.version_id) in active_refs:
            continue
        modified = _as_utc(ref.last_modified)
        if modified is None or modified > orphan_cutoff:
            continue
        orphans_found += 1
        if not effective_enforce:
            continue
        try:
            await object_store.delete_object_version(
                key=ref.key,
                version_id=ref.version_id or "",
            )
        except (KycStorageError, OSError) as exc:
            orphan_errors += 1
            logger.warning(
                "kyc_retention_orphan_delete_failed",
                extra={"key": ref.key, "error_type": type(exc).__name__},
            )
            continue

        db.add(
            AuditLog(
                actor_user_id=None,
                action="kyc.orphan_deleted",
                entity_type="kyc_storage_object",
                entity_id=ref.key,
                payload={
                    "storage_version_id": ref.version_id,
                    "size_bytes": ref.size_bytes,
                },
            )
        )
        orphans_deleted += 1
        await db.commit()

    return KycRetentionResult(
        dry_run=dry_run,
        candidates_marked=candidates_marked,
        storage_deleted=storage_deleted,
        storage_errors=storage_errors,
        skipped_infected=skipped_infected,
        orphans_found=orphans_found,
        orphans_deleted=orphans_deleted,
        orphan_errors=orphan_errors,
    )
