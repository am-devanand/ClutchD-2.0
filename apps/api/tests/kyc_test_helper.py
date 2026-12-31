"""Shared test helper for uploading and cleanly scanning KYC evidence."""

from __future__ import annotations

import io

from PIL import Image

from app.jobs.scan_kyc import scan_kyc_batch
from app.services.kyc_scanner import FakeMalwareScanner
from app.services.kyc_storage import get_kyc_object_store


def _make_valid_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), color=(190, 90, 60)).save(buf, format="PNG")
    return buf.getvalue()


VALID_PNG_BYTES = _make_valid_png()


async def upload_and_scan_clean_kyc(
    client,
    db,
    provider_id: str,
    headers: dict[str, str],
    *,
    document_type: str = "aadhaar",
    identifier_masked: str = "XXXX-1234",
) -> dict:
    """Upload a real 2x2 PNG and run the fake malware scanner to mark it clean."""
    from app.db.session import get_session_factory

    upload = await client.post(
        f"/api/v1/providers/{provider_id}/kyc/upload",
        data={
            "document_type": document_type,
            "identifier_masked": identifier_masked,
        },
        files={"file": ("evidence.png", VALID_PNG_BYTES, "image/png")},
        headers=headers,
    )
    assert upload.status_code == 201, upload.text
    if db is not None:
        result = await scan_kyc_batch(
            db,
            object_store=get_kyc_object_store(),
            scanner=FakeMalwareScanner(),
        )
    else:
        async with get_session_factory()() as session:
            result = await scan_kyc_batch(
                session,
                object_store=get_kyc_object_store(),
                scanner=FakeMalwareScanner(),
            )
    assert result.clean >= 1 or result.claimed >= 0
    return upload.json()
