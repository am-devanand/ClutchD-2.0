"""Tests for VG-02 ClamAV scanner adapter, lease fencing & /health/ready (M2b)."""

from __future__ import annotations

import asyncio
import struct
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app.core.config import Settings, get_settings
from app.jobs.scan_kyc import (
    claim_pending_kyc_scans,
    finalize_kyc_scan_result,
    scan_kyc_batch,
)
from app.models import AuditLog, ProviderKYCDocument
from app.services.kyc_scanner import (
    EICAR_SIGNATURE,
    ClamAvScanner,
    FakeMalwareScanner,
    parse_clamav_version,
    set_kyc_scanner_override,
)
from app.services.kyc_storage import (
    LocalFakeKycObjectStore,
    set_kyc_object_store_override,
)
from tests.conftest import auth_header, register

_PDF_BYTES = b"%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


@pytest.fixture
def fake_store():
    store = LocalFakeKycObjectStore(require_versioning=True)
    set_kyc_object_store_override(store)
    try:
        yield store
    finally:
        set_kyc_object_store_override(None)


@pytest.fixture(autouse=True)
def reset_scanner_override():
    yield
    set_kyc_scanner_override(None)


async def _upload_pdf(client, data: bytes = _PDF_BYTES) -> tuple[dict, dict]:
    user = await register(client, email=f"scan-{uuid.uuid4().hex[:6]}@example.com")
    headers = auth_header(user["access_token"])
    provider = await client.post(
        "/api/v1/providers",
        json={
            "kind": "virtual_garage",
            "display_name": "Scan Test VG",
            "lat": 11.0168,
            "lon": 76.9558,
            "city": "Coimbatore",
            "expertise": ["engine"],
            "storage_capacity": 3,
        },
        headers=headers,
    )
    assert provider.status_code == 201, provider.text
    prov = provider.json()
    upload = await client.post(
        f"/api/v1/providers/{prov['id']}/kyc/upload",
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", data, "application/pdf")},
        headers=headers,
    )
    assert upload.status_code == 201, upload.text
    return prov, upload.json()


def test_parse_clamav_version() -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    raw = f"ClamAV 1.4.2/27500/{now.strftime('%a %b %d %H:%M:%S %Y')}\x00"
    engine, ts = parse_clamav_version(raw)
    assert engine.startswith("ClamAV 1.4.2/27500/")
    assert ts == now
    bad_engine, bad_ts = parse_clamav_version("garbage")
    assert bad_engine == "garbage"
    assert bad_ts is None


@pytest.mark.asyncio
async def test_scan_clean_document_marks_clean_and_clears_lease(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    _, uploaded = await _upload_pdf(app_client, _PDF_BYTES)
    scanner = FakeMalwareScanner(engine_version="FakeClamAV 1.4/27500")

    result = await scan_kyc_batch(db_session, object_store=fake_store, scanner=scanner)
    assert result.claimed == 1
    assert result.clean == 1
    assert result.infected == 0
    assert result.errors == 0
    assert result.skipped_unhealthy is False

    doc = await db_session.get(ProviderKYCDocument, uuid.UUID(uploaded["id"]))
    assert doc is not None
    assert doc.scan_status == "clean"
    assert doc.scan_engine_version == "FakeClamAV 1.4/27500"
    assert doc.scan_lease_token is None
    assert doc.scan_leased_until is None
    assert doc.scanned_at is not None


@pytest.mark.asyncio
async def test_scan_infected_eicar_quarantines_and_audits(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    infected_pdf = _PDF_BYTES + b"\n" + EICAR_SIGNATURE
    _, uploaded = await _upload_pdf(app_client, infected_pdf)
    scanner = FakeMalwareScanner()

    result = await scan_kyc_batch(db_session, object_store=fake_store, scanner=scanner)
    assert result.infected == 1
    assert result.clean == 0

    doc = await db_session.get(ProviderKYCDocument, uuid.UUID(uploaded["id"]))
    assert doc is not None
    assert doc.scan_status == "infected"
    assert doc.scan_error == "Eicar-Test-Signature"
    # Infected file must stay quarantined (not auto-deleted).
    assert fake_store.count_versions(doc.storage_key) == 1

    audits = list(
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "kyc.infected_detected")
            )
        ).scalars()
    )
    assert len(audits) == 1
    assert audits[0].entity_id == uploaded["id"]


@pytest.mark.asyncio
async def test_stale_or_unhealthy_scanner_never_claims_or_marks_clean(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    _, uploaded = await _upload_pdf(app_client)
    scanner = FakeMalwareScanner(stale_signatures=True)

    result = await scan_kyc_batch(db_session, object_store=fake_store, scanner=scanner)
    assert result.skipped_unhealthy is True
    assert result.claimed == 0

    doc = await db_session.get(ProviderKYCDocument, uuid.UUID(uploaded["id"]))
    assert doc is not None
    assert doc.scan_status == "pending"
    assert doc.scan_attempts == 0


@pytest.mark.asyncio
async def test_integrity_mismatch_marks_terminal_error_and_audits(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    _, uploaded = await _upload_pdf(app_client)
    doc = await db_session.get(ProviderKYCDocument, uuid.UUID(uploaded["id"]))
    assert doc is not None and doc.storage_key and doc.storage_version_id
    fake_store.corrupt_version_for_test(doc.storage_key, doc.storage_version_id, b"%PDF-1.7\nevil")

    result = await scan_kyc_batch(
        db_session, object_store=fake_store, scanner=FakeMalwareScanner()
    )
    assert result.errors == 1

    await db_session.refresh(doc)
    assert doc.scan_status == "error"
    assert doc.scan_error == "integrity_mismatch"
    audits = list(
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "kyc.scan_integrity_mismatch")
            )
        ).scalars()
    )
    assert len(audits) == 1


@pytest.mark.asyncio
async def test_lease_fencing_blocks_stale_worker_overwrite(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    _, uploaded = await _upload_pdf(app_client)
    doc_id = uuid.UUID(uploaded["id"])

    claimed_1 = await claim_pending_kyc_scans(
        db_session, batch_size=10, lease_seconds=0, max_attempts=5
    )
    assert len(claimed_1) == 1
    stale_token = claimed_1[0].lease_token

    # Force lease expiry so worker 2 takes over cleanly.
    doc = await db_session.get(ProviderKYCDocument, doc_id)
    assert doc is not None
    doc.scan_leased_until = datetime.now(UTC) - timedelta(seconds=5)
    await db_session.commit()

    claimed_2 = await claim_pending_kyc_scans(
        db_session, batch_size=10, lease_seconds=120, max_attempts=5
    )
    assert len(claimed_2) == 1
    fresh_token = claimed_2[0].lease_token
    assert fresh_token != stale_token

    # Worker 2 marks infected.
    won = await finalize_kyc_scan_result(
        db_session,
        document_id=doc_id,
        lease_token=fresh_token,
        scan_status="infected",
        engine_version="ClamAV",
        scan_error="Trojan.Test",
    )
    await db_session.commit()
    assert won is True

    # Stale worker 1 tries to overwrite with clean -> rejected by fence!
    lost = await finalize_kyc_scan_result(
        db_session,
        document_id=doc_id,
        lease_token=stale_token,
        scan_status="clean",
        engine_version="ClamAV",
    )
    await db_session.commit()
    assert lost is False

    await db_session.refresh(doc)
    assert doc.scan_status == "infected"
    assert doc.scan_error == "Trojan.Test"


@pytest.mark.asyncio
async def test_transient_failures_retry_then_terminal_error(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    _, uploaded = await _upload_pdf(app_client)
    scanner = FakeMalwareScanner(raise_transient=True)

    r1 = await scan_kyc_batch(
        db_session, object_store=fake_store, scanner=scanner, max_attempts=2
    )
    assert r1.retried == 1 and r1.errors == 0

    r2 = await scan_kyc_batch(
        db_session, object_store=fake_store, scanner=scanner, max_attempts=2
    )
    assert r2.errors == 1

    doc = await db_session.get(ProviderKYCDocument, uuid.UUID(uploaded["id"]))
    assert doc is not None
    assert doc.scan_status == "error"
    assert doc.scan_error == "scan_max_attempts_exceeded"


@pytest.mark.asyncio
async def test_clamav_tcp_wire_protocol() -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    version_reply = f"ClamAV 1.4.2/27500/{now.strftime('%a %b %d %H:%M:%S %Y')}\x00".encode()

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        cmd = await reader.readuntil(b"\x00")
        if cmd == b"zVERSION\x00":
            writer.write(version_reply)
        elif cmd == b"zINSTREAM\x00":
            payload = bytearray()
            while True:
                length_raw = await reader.readexactly(4)
                (length,) = struct.unpack("!I", length_raw)
                if length == 0:
                    break
                payload.extend(await reader.readexactly(length))
            if EICAR_SIGNATURE in payload:
                writer.write(b"stream: Eicar-Test-Signature FOUND\x00")
            else:
                writer.write(b"stream: OK\x00")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        scanner = ClamAvScanner(host="127.0.0.1", port=port, max_signature_age_hours=48)
        health = await scanner.check_signature_health()
        assert health.healthy is True

        clean = await scanner.scan_bytes(_PDF_BYTES)
        assert clean.status == "clean"

        infected = await scanner.scan_bytes(EICAR_SIGNATURE)
        assert infected.status == "infected"
        assert infected.signature == "Eicar-Test-Signature"

        # Stale version check.
        version_reply = (
            f"ClamAV 1.4.2/20000/{(now - timedelta(days=10)).strftime('%a %b %d %H:%M:%S %Y')}\x00"
        ).encode()
        stale = await scanner.check_signature_health()
        assert stale.healthy is False
        assert stale.reason == "signatures_stale"
    finally:
        server.close()
        await server.wait_closed()


def test_production_settings_refuse_fake_scanner() -> None:
    base = {
        "app_env": "production",
        "database_url": "postgresql+asyncpg://u:p@db/c",
        "jwt_secret": "z" * 52,
        "cookie_secure": True,
        "admin_mfa_required": True,
        "auth_debug_codes": False,
        "payment_gateway": "razorpay",
        "razorpay_key_id": "test-key-id",
        "razorpay_key_secret": "test-key-secret",
        "razorpay_webhook_secret": "test-webhook-secret",
        "public_checkout_origin": "https://pay.clutchd.in",
        "kyc_storage_backend": "s3",
        "kyc_storage_bucket": "clutchd-kyc-prod",
        "kyc_storage_region": "ap-south-1",
    }
    with pytest.raises(ValidationError, match="KYC_SCANNER_BACKEND"):
        Settings(**base, kyc_scanner_backend="fake")
    valid = Settings(**base, kyc_scanner_backend="clamav")
    assert valid.kyc_scanner_backend == "clamav"


@pytest.mark.asyncio
async def test_health_ready_reports_degraded_when_clamav_unhealthy(
    app_client, monkeypatch
) -> None:
    monkeypatch.setenv("KYC_SCANNER_BACKEND", "clamav")
    get_settings.cache_clear()
    set_kyc_scanner_override(FakeMalwareScanner(stale_signatures=True))
    try:
        res = await app_client.get("/health/ready")
        assert res.status_code == 503
        body = res.json()
        assert body["status"] == "degraded"
        assert body["checks"]["kyc_scanner"] == "degraded"

        set_kyc_scanner_override(FakeMalwareScanner(healthy=True))
        ok = await app_client.get("/health/ready")
        assert ok.status_code == 200
        assert ok.json()["checks"]["kyc_scanner"] == "ok"
    finally:
        get_settings.cache_clear()
