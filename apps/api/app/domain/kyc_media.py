"""Pure KYC media inspection, digest verification and idempotency helpers."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import re

MAX_KYC_UPLOAD_BYTES = 8 * 1024 * 1024  # 8 MiB
ALLOWED_KYC_MIME_TYPES = frozenset({"application/pdf", "image/jpeg", "image/png"})

_PDF_MAGIC = b"%PDF-"
_JPEG_MAGIC = b"\xff\xd8\xff"
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_HEX_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_IDEMPOTENCY_KEY_RE = re.compile(r"^[\x21-\x7e]{1,80}$")


def sniff_kyc_mime(data: bytes) -> str | None:
    """Detect allowed KYC document MIME types strictly from magic bytes.

    Never trusts client Content-Type headers, file extensions, or filenames.
    SVG, HTML, XML, scripts, archives, and executables return ``None``.
    """
    if not data:
        return None
    if data.startswith(_PDF_MAGIC):
        return "application/pdf"
    if data.startswith(_JPEG_MAGIC):
        return "image/jpeg"
    if data.startswith(_PNG_MAGIC):
        return "image/png"
    return None


def compute_sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_hex_to_base64(digest_hex: str) -> str:
    return base64.b64encode(bytes.fromhex(digest_hex)).decode("ascii")


def verify_client_sha256(expected_hex: str, client_header: str) -> bool:
    """Verify a client-supplied SHA-256 (64-char hex or base64) in constant time."""
    raw = client_header.strip()
    if not raw:
        return False
    expected_norm = expected_hex.lower()
    if _HEX_SHA256_RE.match(raw):
        return hmac.compare_digest(expected_norm, raw.lower())
    try:
        decoded = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        return False
    if len(decoded) != 32:
        return False
    return hmac.compare_digest(expected_norm, decoded.hex())


def validate_idempotency_key(raw: str | None) -> str | None:
    """Validate an optional 1–80 char printable-ASCII Idempotency-Key.

    Raises ``ValueError`` when supplied but invalid (empty after stripping,
    non-ASCII, whitespace, or >80 chars).
    """
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned or not _IDEMPOTENCY_KEY_RE.match(cleaned):
        raise ValueError("Idempotency-Key must be 1–80 printable ASCII characters")
    return cleaned
