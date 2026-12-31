"""Tests for VG-02 configurable DPDP retention, version-aware deletion & orphan sweeper (M2e)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.domain.kyc_media import compute_sha256_hex
from app.jobs.kyc_retention import run_kyc_retention_sweep
from app.models import AuditLog, Provider, ProviderKYCDocument
from app.services.kyc_storage import (
    KycStorageError,
    LocalFakeKycObjectStore,
    set_kyc_object_store_override,
)
from tests.conftest import auth_header, register

_NOW = datetime(2026, 12, 31, 6, 0, 0, tzinfo=UTC)
_PNG_DATA = b"\x89PNG\r\n\x1a\n" + b"kyc-retention-test"


class _FlakyDeleteStore(LocalFakeKycObjectStore):
    def __init__(self) -> None:
        super().__init__(require_versioning=True)
        self.fail_next_delete = False

    async def delete_object_version(self, *, key: str, version_id: str) -> None:
        if self.fail_next_delete:
            self.fail_next_delete = False
            raise KycStorageError("Simulated transient S3 delete failure")
        await super().delete_object_version(key=key, version_id=version_id)


@pytest.fixture
def fake_store():
    store = _FlakyDeleteStore()
    set_kyc_object_store_override(store)
    try:
        yield store
    finally:
        set_kyc_object_store_override(None)


async def _create_provider(client, db) -> tuple[uuid.UUID, uuid.UUID]:
    user = await register(client, email=f"ret-{uuid.uuid4().hex[:6]}@example.com")
    headers = auth_header(user["access_token"])
    resp = await client.post(
        "/api/v1/providers",
        json={
            "kind": "virtual_garage",
            "display_name": "Retention Test VG",
            "lat": 11.0168,
            "lon": 76.9558,
            "city": "Coimbatore",
            "expertise": ["engine"],
            "storage_capacity": 8,
        },
        headers=headers,
    )
    assert resp.status_code == 201, resp.text
    provider_id = uuid.UUID(resp.json()["id"])
    row = await db.get(Provider, provider_id)
    assert row is not None
    return provider_id, row.owner_user_id


async def _put_object(store: LocalFakeKycObjectStore, provider_id: uuid.UUID, name: str):
    key = f"kyc/{provider_id}/{uuid.uuid4()}/{name}"
    sha = compute_sha256_hex(_PNG_DATA)
    obj = await store.put_object(
        key=key, data=_PNG_DATA, content_type="image/png", sha256_hex=sha
    )
    return obj


@pytest.mark.asyncio
async def test_retention_defaults_to_dry_run_and_preserves_evidence(
    app_client, db_session, fake_store
):
    client, db = app_client, db_session
    provider_id, owner_id = await _create_provider(client, db)
    rej_obj = await _put_object(fake_store, provider_id, "rejected")
    orphan_obj = await _put_object(fake_store, provider_id, "orphan")
    fake_store.set_object_last_modified_for_test(
        orphan_obj.key, orphan_obj.version_id, _NOW - timedelta(hours=48)
    )

    rejected_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="aadhaar",
        status="rejected",
        upload_status="completed",
        scan_status="clean",
        is_legacy=False,
        storage_key=rej_obj.key,
        storage_version_id=rej_obj.version_id,
        mime_type="image/png",
        size_bytes=rej_obj.size_bytes,
        sha256_hex=rej_obj.sha256_hex,
        rejection_reason="unreadable",
        reviewed_by_user_id=owner_id,
        reviewer_user_id_snapshot=owner_id,
        reviewer_email_snapshot="admin@clutchd.test",
        historical_reviewer_unavailable=False,
        reviewed_at=_NOW - timedelta(days=120),
        created_at=_NOW - timedelta(days=121),
    )
    db.add(rejected_doc)
    await db.commit()

    cfg = get_settings().model_copy(update={"kyc_retention_enforcement_enabled": False})
    result = await run_kyc_retention_sweep(
        db, object_store=fake_store, settings=cfg, enforce=True, now=_NOW
    )

    assert result.dry_run is True
    assert result.candidates_marked == 1
    assert result.storage_deleted == 0
    assert result.orphans_found == 1
    assert result.orphans_deleted == 0
    assert fake_store.count_versions(rej_obj.key) == 1
    assert fake_store.count_versions(orphan_obj.key) == 1

    await db.refresh(rejected_doc)
    assert rejected_doc.deleted_at is None
    assert rejected_doc.storage_deleted_at is None


@pytest.mark.asyncio
async def test_retention_enforces_only_expired_non_approved_and_holds_infected(
    app_client, db_session, fake_store
):
    client, db = app_client, db_session
    provider_id, owner_id = await _create_provider(client, db)
    app_obj = await _put_object(fake_store, provider_id, "approved")
    rej_obj = await _put_object(fake_store, provider_id, "rejected")
    sup_obj = await _put_object(fake_store, provider_id, "superseded")
    inf_obj = await _put_object(fake_store, provider_id, "infected")
    inc_obj = await _put_object(fake_store, provider_id, "incomplete")

    approved_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="aadhaar",
        status="approved",
        upload_status="completed",
        scan_status="clean",
        is_legacy=False,
        storage_key=app_obj.key,
        storage_version_id=app_obj.version_id,
        mime_type="image/png",
        size_bytes=app_obj.size_bytes,
        sha256_hex=app_obj.sha256_hex,
        reviewed_by_user_id=owner_id,
        reviewer_user_id_snapshot=owner_id,
        reviewer_email_snapshot="admin@clutchd.test",
        historical_reviewer_unavailable=False,
        reviewed_at=_NOW - timedelta(days=400),
        created_at=_NOW - timedelta(days=401),
    )
    rejected_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="pan",
        status="rejected",
        upload_status="completed",
        scan_status="clean",
        is_legacy=False,
        storage_key=rej_obj.key,
        storage_version_id=rej_obj.version_id,
        mime_type="image/png",
        size_bytes=rej_obj.size_bytes,
        sha256_hex=rej_obj.sha256_hex,
        rejection_reason="expired",
        reviewed_by_user_id=owner_id,
        reviewer_user_id_snapshot=owner_id,
        reviewer_email_snapshot="admin@clutchd.test",
        historical_reviewer_unavailable=False,
        reviewed_at=_NOW - timedelta(days=100),
        created_at=_NOW - timedelta(days=101),
    )
    incomplete_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="gst",
        status="pending",
        upload_status="failed",
        scan_status="pending",
        is_legacy=False,
        storage_key=inc_obj.key,
        storage_version_id=inc_obj.version_id,
        mime_type="image/png",
        size_bytes=inc_obj.size_bytes,
        sha256_hex=inc_obj.sha256_hex,
        created_at=_NOW - timedelta(days=10),
    )
    infected_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="trade_license",
        status="pending",
        upload_status="completed",
        scan_status="infected",
        is_legacy=False,
        storage_key=inf_obj.key,
        storage_version_id=inf_obj.version_id,
        mime_type="image/png",
        size_bytes=inf_obj.size_bytes,
        sha256_hex=inf_obj.sha256_hex,
        scanned_at=_NOW - timedelta(days=30),
        created_at=_NOW - timedelta(days=31),
    )
    db.add_all([approved_doc, rejected_doc, incomplete_doc, infected_doc])
    await db.flush()

    superseded_doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="aadhaar",
        status="superseded",
        upload_status="completed",
        scan_status="clean",
        is_legacy=False,
        storage_key=sup_obj.key,
        storage_version_id=sup_obj.version_id,
        mime_type="image/png",
        size_bytes=sup_obj.size_bytes,
        sha256_hex=sup_obj.sha256_hex,
        superseded_by_document_id=approved_doc.id,
        superseded_at=_NOW - timedelta(days=200),
        created_at=_NOW - timedelta(days=210),
    )
    db.add(superseded_doc)
    await db.commit()

    cfg = get_settings().model_copy(
        update={
            "kyc_retention_enforcement_enabled": True,
            "kyc_auto_delete_infected": False,
        }
    )
    result = await run_kyc_retention_sweep(
        db, object_store=fake_store, settings=cfg, now=_NOW
    )

    assert result.dry_run is False
    assert result.candidates_marked == 3
    assert result.storage_deleted == 3
    assert result.storage_errors == 0
    assert result.skipped_infected == 1

    # Active approved and quarantined infected remain intact.
    assert fake_store.count_versions(app_obj.key) == 1
    assert fake_store.count_versions(inf_obj.key) == 1
    # Expired rejected, superseded, and incomplete are deleted.
    assert fake_store.count_versions(rej_obj.key) == 0
    assert fake_store.count_versions(sup_obj.key) == 0
    assert fake_store.count_versions(inc_obj.key) == 0

    audits = list(
        (
            await db.execute(
                select(AuditLog).where(AuditLog.action == "kyc.storage_deleted")
            )
        ).scalars()
    )
    assert len(audits) == 3

    # Enabling kyc_auto_delete_infected removes the held infected document.
    cfg_infected = cfg.model_copy(update={"kyc_auto_delete_infected": True})
    second = await run_kyc_retention_sweep(
        db, object_store=fake_store, settings=cfg_infected, now=_NOW
    )
    assert second.candidates_marked == 1
    assert second.storage_deleted == 1
    assert fake_store.count_versions(inf_obj.key) == 0


@pytest.mark.asyncio
async def test_retention_retries_transient_storage_failure_and_sweeps_aged_orphans(
    app_client, db_session, fake_store
):
    client, db = app_client, db_session
    provider_id, owner_id = await _create_provider(client, db)
    rej_obj = await _put_object(fake_store, provider_id, "retry-me")
    old_orphan = await _put_object(fake_store, provider_id, "old-orphan")
    fresh_orphan = await _put_object(fake_store, provider_id, "fresh-orphan")

    fake_store.set_object_last_modified_for_test(
        old_orphan.key, old_orphan.version_id, _NOW - timedelta(hours=36)
    )
    fake_store.set_object_last_modified_for_test(
        fresh_orphan.key, fresh_orphan.version_id, _NOW - timedelta(hours=2)
    )
    fake_store.set_object_last_modified_for_test(
        rej_obj.key, rej_obj.version_id, _NOW - timedelta(days=120)
    )

    doc = ProviderKYCDocument(
        provider_id=provider_id,
        document_type="aadhaar",
        status="rejected",
        upload_status="completed",
        scan_status="clean",
        is_legacy=False,
        storage_key=rej_obj.key,
        storage_version_id=rej_obj.version_id,
        mime_type="image/png",
        size_bytes=rej_obj.size_bytes,
        sha256_hex=rej_obj.sha256_hex,
        rejection_reason="tampered",
        reviewed_by_user_id=owner_id,
        reviewer_user_id_snapshot=owner_id,
        reviewer_email_snapshot="admin@clutchd.test",
        historical_reviewer_unavailable=False,
        reviewed_at=_NOW - timedelta(days=100),
        created_at=_NOW - timedelta(days=101),
    )
    db.add(doc)
    await db.commit()

    cfg = get_settings().model_copy(
        update={
            "kyc_retention_enforcement_enabled": True,
            "kyc_orphan_min_age_hours": 24,
        }
    )

    fake_store.fail_next_delete = True
    first = await run_kyc_retention_sweep(
        db, object_store=fake_store, settings=cfg, now=_NOW
    )
    assert first.candidates_marked == 1
    assert first.storage_errors == 1
    assert first.storage_deleted == 0
    assert first.orphans_found == 1
    assert first.orphans_deleted == 1

    await db.refresh(doc)
    assert doc.deleted_at is not None
    assert doc.storage_deleted_at is None
    assert fake_store.count_versions(rej_obj.key) == 1
    assert fake_store.count_versions(old_orphan.key) == 0
    assert fake_store.count_versions(fresh_orphan.key) == 1

    orphan_audits = list(
        (
            await db.execute(
                select(AuditLog).where(AuditLog.action == "kyc.orphan_deleted")
            )
        ).scalars()
    )
    assert len(orphan_audits) == 1

    # Second sweep retries the failed delete and succeeds.
    second = await run_kyc_retention_sweep(
        db, object_store=fake_store, settings=cfg, now=_NOW
    )
    assert second.candidates_marked == 0
    assert second.storage_errors == 0
    assert second.storage_deleted == 1
    assert fake_store.count_versions(rej_obj.key) == 0

    await db.refresh(doc)
    assert doc.storage_deleted_at is not None
