"""Unit tests for pure KYC domain modules (state machine & media helpers)."""

from __future__ import annotations

import uuid

import pytest

from app.domain.kyc_media import (
    compute_sha256_hex,
    sha256_hex_to_base64,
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


def _doc(**overrides) -> KycDocumentSnapshot:
    defaults = {
        "id": uuid.uuid4(),
        "status": "pending",
        "upload_status": "completed",
        "scan_status": "clean",
        "is_legacy": False,
        "storage_version_id": "v-abc123",
        "sha256_hex": "a" * 64,
        "deleted_at": None,
    }
    defaults.update(overrides)
    return KycDocumentSnapshot(**defaults)


def test_sniff_kyc_mime_accepts_pdf_jpeg_png_only() -> None:
    assert sniff_kyc_mime(b"%PDF-1.7\n%test") == "application/pdf"
    assert sniff_kyc_mime(b"\xff\xd8\xff\xe0\x00\x10JFIF") == "image/jpeg"
    assert sniff_kyc_mime(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") == "image/png"


@pytest.mark.parametrize(
    "payload",
    [
        b"",
        b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        b"<html><script>alert(1)</script></html>",
        b"MZ\x90\x00\x03\x00",
        b"PK\x03\x04",
        b"GIF89a",
        b"plain text disguised as pdf",
    ],
)
def test_sniff_kyc_mime_rejects_unsafe_or_unknown_bytes(payload: bytes) -> None:
    assert sniff_kyc_mime(payload) is None


def test_verify_client_sha256_hex_and_base64() -> None:
    data = b"%PDF-1.4\nhello world"
    digest_hex = compute_sha256_hex(data)
    digest_b64 = sha256_hex_to_base64(digest_hex)

    assert verify_client_sha256(digest_hex, digest_hex) is True
    assert verify_client_sha256(digest_hex, digest_hex.upper()) is True
    assert verify_client_sha256(digest_hex, digest_b64) is True
    assert verify_client_sha256(digest_hex, "0" * 64) is False
    assert verify_client_sha256(digest_hex, "not-valid-base64!!!") is False
    assert verify_client_sha256(digest_hex, "") is False


def test_validate_idempotency_key() -> None:
    assert validate_idempotency_key(None) is None
    assert validate_idempotency_key("upload-key_123") == "upload-key_123"
    with pytest.raises(ValueError):
        validate_idempotency_key("   ")
    with pytest.raises(ValueError):
        validate_idempotency_key("has space")
    with pytest.raises(ValueError):
        validate_idempotency_key("a" * 81)
    with pytest.raises(ValueError):
        validate_idempotency_key("தமிழ்")


def test_evidence_eligibility_requires_all_invariants() -> None:
    assert is_evidence_eligible(_doc()) is True
    assert is_evidence_eligible(_doc(is_legacy=True)) is False
    assert is_evidence_eligible(_doc(upload_status="initiated")) is False
    assert is_evidence_eligible(_doc(scan_status="pending")) is False
    assert is_evidence_eligible(_doc(scan_status="infected")) is False
    assert is_evidence_eligible(_doc(scan_status="error")) is False
    assert is_evidence_eligible(_doc(storage_version_id=None)) is False
    assert is_evidence_eligible(_doc(sha256_hex=None)) is False
    assert is_evidence_eligible(_doc(deleted_at="2026-12-31T00:00:00Z")) is False


def test_state_machine_valid_transitions() -> None:
    assert_kyc_review_transition(_doc(), target_status="approved")
    assert_kyc_review_transition(
        _doc(scan_status="pending"),
        target_status="rejected",
        rejection_reason="unreadable_document",
    )
    assert_kyc_review_transition(
        _doc(status="approved"),
        target_status="superseded",
        superseded_by_document_id=uuid.uuid4(),
    )


def test_state_machine_rejects_invalid_and_legacy_transitions() -> None:
    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(_doc(is_legacy=True), target_status="approved")
    assert exc.value.code == "invalid_kyc_transition"

    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(_doc(scan_status="infected"), target_status="approved")
    assert exc.value.code == "kyc_evidence_not_eligible"

    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(_doc(), target_status="rejected", rejection_reason=None)
    assert exc.value.code == "validation_error"

    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(_doc(), target_status="rejected", rejection_reason="made_up")
    assert exc.value.code == "validation_error"

    same_id = uuid.uuid4()
    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(
            _doc(id=same_id, status="approved"),
            target_status="superseded",
            superseded_by_document_id=same_id,
        )
    assert exc.value.code == "invalid_kyc_transition"

    with pytest.raises(KycStateError) as exc:
        assert_kyc_review_transition(
            _doc(status="pending"),
            target_status="superseded",
            superseded_by_document_id=uuid.uuid4(),
        )
    assert exc.value.code == "invalid_kyc_transition"

    for terminal in ("rejected", "superseded"):
        with pytest.raises(KycStateError) as exc:
            assert_kyc_review_transition(_doc(status=terminal), target_status="approved")
        assert exc.value.code == "invalid_kyc_transition"
