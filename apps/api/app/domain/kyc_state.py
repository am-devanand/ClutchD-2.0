"""Pure KYC review state machine and evidence-eligibility rules.

Imports neither FastAPI nor SQLAlchemy so every transition rule can be
unit-tested independently.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.domain.taxonomy import kyc_rejection_reason_ids


class KycStateError(ValueError):
    """Raised when a KYC state transition or eligibility check fails."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class KycDocumentSnapshot:
    id: Any
    status: str
    upload_status: str
    scan_status: str
    is_legacy: bool
    storage_version_id: str | None
    sha256_hex: str | None
    deleted_at: Any | None


def is_evidence_eligible(doc: KycDocumentSnapshot) -> bool:
    """Return True iff the document is clean, pinned, non-legacy evidence."""
    return (
        not doc.is_legacy
        and doc.upload_status == "completed"
        and doc.scan_status == "clean"
        and bool(doc.storage_version_id)
        and bool(doc.sha256_hex)
        and doc.deleted_at is None
    )


def assert_kyc_review_transition(
    doc: KycDocumentSnapshot,
    *,
    target_status: str,
    rejection_reason: str | None = None,
    superseded_by_document_id: Any | None = None,
) -> None:
    """Validate a review state transition, raising ``KycStateError`` on violation."""
    if doc.is_legacy:
        raise KycStateError(
            "invalid_kyc_transition",
            "Legacy identifier-only KYC records are immutable historical records",
        )

    if doc.status in {"rejected", "superseded"}:
        raise KycStateError(
            "invalid_kyc_transition",
            f"KYC document in terminal status '{doc.status}' cannot transition",
        )

    if target_status == "approved":
        if doc.status != "pending":
            raise KycStateError(
                "invalid_kyc_transition",
                f"Cannot approve document from status '{doc.status}'",
            )
        if not is_evidence_eligible(doc):
            raise KycStateError(
                "kyc_evidence_not_eligible",
                "Only completed, malware-clean, version-pinned evidence can be approved",
            )
        return

    if target_status == "rejected":
        if doc.status != "pending":
            raise KycStateError(
                "invalid_kyc_transition",
                f"Cannot reject document from status '{doc.status}'",
            )
        if not rejection_reason or rejection_reason not in kyc_rejection_reason_ids():
            raise KycStateError(
                "validation_error",
                "A canonical rejection_reason is required when rejecting a KYC document",
            )
        return

    if target_status == "superseded":
        if doc.status != "approved":
            raise KycStateError(
                "invalid_kyc_transition",
                "Only approved evidence-backed documents can be superseded",
            )
        if superseded_by_document_id is None:
            raise KycStateError(
                "invalid_kyc_transition",
                "superseded_by_document_id is required when superseding a document",
            )
        if str(superseded_by_document_id) == str(doc.id):
            raise KycStateError(
                "invalid_kyc_transition",
                "A KYC document cannot supersede itself",
            )
        return

    raise KycStateError(
        "invalid_kyc_transition",
        f"Unsupported target KYC status: '{target_status}'",
    )
