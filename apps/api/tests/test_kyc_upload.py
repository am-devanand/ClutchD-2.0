"""Integration tests for VG-02 bounded KYC evidence upload (M2a)."""

from __future__ import annotations

import uuid

import pytest
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.domain.kyc_media import (
    MAX_KYC_UPLOAD_BYTES,
    compute_sha256_hex,
    sha256_hex_to_base64,
)
from app.services.kyc_storage import (
    LocalFakeKycObjectStore,
    set_kyc_object_store_override,
)
from tests.conftest import auth_header, register

_PDF_BYTES = b"%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
_JPEG_BYTES = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00`\x00`\x00\x00\xff\xd9"
_PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x00IEND\xaeB`\x82"
)


@pytest.fixture
def fake_store():
    store = LocalFakeKycObjectStore(require_versioning=True)
    set_kyc_object_store_override(store)
    try:
        yield store
    finally:
        set_kyc_object_store_override(None)


async def _create_provider(client, headers: dict[str, str], kind: str = "virtual_garage") -> dict:
    payload = {
        "kind": kind,
        "display_name": f"Test {kind}",
        "lat": 11.0168,
        "lon": 76.9558,
        "city": "Coimbatore",
        "expertise": ["engine"],
    }
    if kind == "virtual_garage":
        payload["storage_capacity"] = 4
    response = await client.post("/api/v1/providers", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("filename", "content", "client_mime", "expected_mime"),
    [
        ("id.pdf", _PDF_BYTES, "application/octet-stream", "application/pdf"),
        ("licence.jpg", _JPEG_BYTES, "text/plain", "image/jpeg"),
        ("shop.png", _PNG_BYTES, "image/svg+xml", "image/png"),
    ],
)
async def test_upload_kyc_accepts_pdf_jpeg_png_by_magic_bytes(
    app_client,
    fake_store: LocalFakeKycObjectStore,
    filename: str,
    content: bytes,
    client_mime: str,
    expected_mime: str,
) -> None:
    user = await register(app_client, email=f"kyc-{uuid.uuid4().hex[:6]}@example.com")
    headers = auth_header(user["access_token"])
    provider = await _create_provider(app_client, headers)

    digest_b64 = sha256_hex_to_base64(compute_sha256_hex(content))
    response = await app_client.post(
        f"/api/v1/providers/{provider['id']}/kyc/upload",
        data={"document_type": "aadhaar", "identifier_masked": "XXXX-4321"},
        files={"file": (filename, content, client_mime)},
        headers={**headers, "X-Content-SHA256": digest_b64},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "pending"
    assert body["upload_status"] == "completed"
    assert body["scan_status"] == "pending"
    assert body["is_legacy"] is False
    assert body["mime_type"] == expected_mime
    assert body["size_bytes"] == len(content)
    # Never expose internal object keys.
    assert "storage_key" not in body
    assert "file_key" not in body
    assert fake_store.count_versions() == 1


@pytest.mark.asyncio
async def test_upload_kyc_rejects_oversize_empty_spoofed_and_bad_checksum(
    app_client, fake_store: LocalFakeKycObjectStore
) -> None:
    user = await register(app_client, email="kyc-reject@example.com")
    headers = auth_header(user["access_token"])
    provider = await _create_provider(app_client, headers)
    url = f"/api/v1/providers/{provider['id']}/kyc/upload"

    # Oversize: 8 MiB + 1 byte -> 413 with zero object storage writes.
    oversize = _PDF_BYTES + (b"x" * (MAX_KYC_UPLOAD_BYTES - len(_PDF_BYTES) + 1))
    res = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("big.pdf", oversize, "application/pdf")},
        headers=headers,
    )
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "payload_too_large"
    assert fake_store.count_versions() == 0

    # Empty file -> 422.
    res = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("empty.pdf", b"", "application/pdf")},
        headers=headers,
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "invalid_file"

    # Spoofed SVG/HTML with .pdf filename -> 422 unsupported_media_type.
    res = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", b"<svg><script>alert(1)</script></svg>", "application/pdf")},
        headers=headers,
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "unsupported_media_type"

    # Checksum mismatch -> 422 checksum_mismatch.
    res = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", _PDF_BYTES, "application/pdf")},
        headers={**headers, "X-Content-SHA256": "0" * 64},
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "checksum_mismatch"
    assert fake_store.count_versions() == 0


@pytest.mark.asyncio
async def test_upload_kyc_idempotency_and_idor_and_versioning_fail_closed(
    app_client, fake_store: LocalFakeKycObjectStore
) -> None:
    owner = await register(app_client, email="kyc-owner@example.com")
    stranger = await register(app_client, email="kyc-stranger@example.com")
    owner_headers = auth_header(owner["access_token"])
    stranger_headers = auth_header(stranger["access_token"])
    provider = await _create_provider(app_client, owner_headers)
    url = f"/api/v1/providers/{provider['id']}/kyc/upload"

    # Unrelated user gets 404 (IDOR protection).
    res = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", _PDF_BYTES, "application/pdf")},
        headers=stranger_headers,
    )
    assert res.status_code == 404

    # Idempotent replay creates exactly one object version.
    first = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", _PDF_BYTES, "application/pdf")},
        headers={**owner_headers, "Idempotency-Key": "upload-once-001"},
    )
    assert first.status_code == 201, first.text
    second = await app_client.post(
        url,
        data={"document_type": "aadhaar"},
        files={"file": ("doc.pdf", _PDF_BYTES, "application/pdf")},
        headers={**owner_headers, "Idempotency-Key": "upload-once-001"},
    )
    assert second.status_code == 200, second.text
    assert second.json()["id"] == first.json()["id"]
    assert fake_store.count_versions() == 1

    # Missing VersionId fails closed with 503 storage_versioning_required.
    fake_store._emit_version_id = False
    res = await app_client.post(
        url,
        data={"document_type": "driving_licence"},
        files={"file": ("dl.pdf", _PDF_BYTES, "application/pdf")},
        headers=owner_headers,
    )
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "storage_versioning_required"
    assert fake_store.count_versions() == 1


@pytest.mark.asyncio
async def test_upload_kyc_enforces_active_doc_quota(
    app_client, fake_store: LocalFakeKycObjectStore, monkeypatch
) -> None:
    user = await register(app_client, email="kyc-quota@example.com")
    headers = auth_header(user["access_token"])
    provider = await _create_provider(app_client, headers)
    url = f"/api/v1/providers/{provider['id']}/kyc/upload"

    monkeypatch.setenv("KYC_MAX_ACTIVE_DOCS_PER_PROVIDER", "2")
    get_settings.cache_clear()
    try:
        for idx in range(2):
            res = await app_client.post(
                url,
                data={"document_type": "aadhaar"},
                files={"file": (f"d{idx}.pdf", _PDF_BYTES, "application/pdf")},
                headers=headers,
            )
            assert res.status_code == 201, res.text

        blocked = await app_client.post(
            url,
            data={"document_type": "aadhaar"},
            files={"file": ("d2.pdf", _PDF_BYTES, "application/pdf")},
            headers=headers,
        )
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "kyc_upload_quota_exceeded"
        assert fake_store.count_versions() == 2
    finally:
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_legacy_identifier_endpoint_flag_and_evidence_required(
    app_client, monkeypatch
) -> None:
    user = await register(app_client, email="kyc-legacy@example.com")
    headers = auth_header(user["access_token"])
    provider = await _create_provider(app_client, headers)
    url = f"/api/v1/providers/{provider['id']}/kyc"

    # Enabled during rollout -> returns evidence_required=True.
    ok = await app_client.post(
        url,
        json={"document_type": "aadhaar", "identifier_masked": "XXXX-9999"},
        headers=headers,
    )
    assert ok.status_code == 201, ok.text
    assert ok.json()["evidence_required"] is True

    # Retired -> 410 kyc_upload_required.
    monkeypatch.setenv("KYC_ALLOW_LEGACY_IDENTIFIER_ONLY", "false")
    get_settings.cache_clear()
    try:
        retired = await app_client.post(
            url,
            json={"document_type": "aadhaar", "identifier_masked": "XXXX-9999"},
            headers=headers,
        )
        assert retired.status_code == 410
        assert retired.json()["error"]["code"] == "kyc_upload_required"
    finally:
        get_settings.cache_clear()


def test_production_settings_refuse_local_or_unversioned_kyc_storage() -> None:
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
    }
    with pytest.raises(ValidationError, match="KYC_STORAGE_BACKEND"):
        Settings(**base, kyc_storage_backend="local")
    with pytest.raises(ValidationError, match="KYC_STORAGE_BUCKET"):
        Settings(**base, kyc_storage_backend="s3", kyc_storage_bucket="")
    with pytest.raises(ValidationError, match="KYC_REQUIRE_VERSIONING"):
        Settings(
            **base,
            kyc_storage_backend="s3",
            kyc_storage_bucket="clutchd-kyc-prod",
            kyc_require_versioning=False,
        )
    valid = Settings(
        **base,
        kyc_storage_backend="s3",
        kyc_storage_bucket="clutchd-kyc-prod",
        kyc_storage_region="ap-south-1",
        kyc_scanner_backend="clamav",
    )
    assert valid.kyc_storage_region == "ap-south-1"
