"""Password hashing, JWT access tokens, opaque refresh tokens and TOTP storage.

Design notes
------------
* Access tokens are short-lived JWTs (15 min default) carrying ``sub``, ``sid``,
  ``roles`` and an ``mfa`` flag.
* Refresh tokens are opaque random strings. Only a SHA-256 hash is stored, so a
  database leak cannot be replayed. Rotation reuses a ``family_id`` so a stolen
  token that is replayed after rotation revokes the whole family.
* TOTP secrets are encrypted at rest with AES-GCM using a key derived from the
  application secret. Rotating ``JWT_SECRET`` invalidates MFA enrolments, which
  is intentional and documented in docs/V2-ARCHITECTURE.md.
"""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pwdlib import PasswordHash

from app.core.config import get_settings

_password_hash = PasswordHash.recommended()  # Argon2id


def hash_password(password: str) -> str:
    return _password_hash.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return _password_hash.verify(password, password_hash)
    except Exception:
        return False


def _signing_key() -> bytes:
    return get_settings().jwt_secret.encode("utf-8")


def create_access_token(
    *,
    user_id: uuid.UUID | str,
    session_id: uuid.UUID | str,
    roles: list[str],
    mfa: bool,
    now: datetime | None = None,
) -> str:
    settings = get_settings()
    issued_at = now or datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "sid": str(session_id),
        "roles": roles,
        "mfa": mfa,
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "iat": int(issued_at.timestamp()),
        "exp": int((issued_at + timedelta(minutes=settings.access_token_ttl_minutes)).timestamp()),
        "jti": uuid.uuid4().hex,
        "type": "access",
    }
    return jwt.encode(payload, _signing_key(), algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict[str, Any] | None:
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            _signing_key(),
            algorithms=[settings.jwt_algorithm],
            issuer=settings.jwt_issuer,
            audience=settings.jwt_audience,
            options={"require": ["exp", "sub", "sid", "iat"]},
        )
    except jwt.PyJWTError:
        return None
    if payload.get("type") != "access":
        return None
    return payload


def new_refresh_token() -> tuple[str, str]:
    """Return ``(plaintext, sha256_hex)``. Store only the hash."""
    raw = secrets.token_urlsafe(48)
    return raw, hash_refresh_token(raw)


def hash_refresh_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def new_csrf_token() -> str:
    return secrets.token_urlsafe(32)


def _mfa_key() -> bytes:
    # Domain-separated derivation; 32 bytes for AES-256.
    return hashlib.sha256(b"clutchd-mfa-v1:" + _signing_key()).digest()


def encrypt_secret(plaintext: str) -> str:
    nonce = os.urandom(12)
    ciphertext = AESGCM(_mfa_key()).encrypt(nonce, plaintext.encode("utf-8"), b"clutchd-mfa")
    return base64.urlsafe_b64encode(nonce + ciphertext).decode("ascii")


def decrypt_secret(value: str) -> str:
    blob = base64.urlsafe_b64decode(value.encode("ascii"))
    nonce, ciphertext = blob[:12], blob[12:]
    return AESGCM(_mfa_key()).decrypt(nonce, ciphertext, b"clutchd-mfa").decode("utf-8")


def utcnow() -> datetime:
    return datetime.now(UTC)


def password_policy_errors(password: str) -> list[str]:
    """Server-side policy, mirrored by the web form. Never trust the client."""
    errors: list[str] = []
    if len(password) < 10:
        errors.append("Password must be at least 10 characters")
    if len(password) > 128:
        errors.append("Password must be at most 128 characters")
    if not any(c.islower() for c in password):
        errors.append("Password must include a lowercase letter")
    if not any(c.isupper() for c in password):
        errors.append("Password must include an uppercase letter")
    if not any(c.isdigit() for c in password):
        errors.append("Password must include a digit")
    return errors
