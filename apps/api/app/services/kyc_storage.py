"""Private, versioned object-storage adapter for KYC evidence.

Production targets AWS S3 Mumbai (``ap-south-1``); integration testing uses
MinIO or ``LocalFakeKycObjectStore``. Every object is keyed server-side as
``kyc/{provider_id}/{document_id}/{random_hex}`` and pinned by ``version_id``.
"""

from __future__ import annotations

import asyncio
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from app.core.config import Settings, get_settings
from app.db.base import utcnow
from app.domain.kyc_media import compute_sha256_hex, sha256_hex_to_base64


class KycStorageError(RuntimeError):
    """Base error for KYC object-storage operations."""


class StorageVersioningError(KycStorageError):
    """Raised when the object store fails to return a pinned version ID."""


class StorageObjectNotFoundError(KycStorageError):
    """Raised when the requested object version does not exist."""


class StorageSizeLimitError(KycStorageError):
    """Raised when a read exceeds the caller's hard byte cap."""


@dataclass(frozen=True)
class StoredObject:
    key: str
    version_id: str
    size_bytes: int
    sha256_hex: str
    content_type: str


@dataclass(frozen=True)
class StoredObjectRef:
    key: str
    version_id: str | None
    size_bytes: int
    last_modified: datetime | None = None


class KycObjectStore(Protocol):
    async def put_object(
        self,
        *,
        key: str,
        data: bytes,
        content_type: str,
        sha256_hex: str,
    ) -> StoredObject: ...

    async def get_object_version(
        self,
        *,
        key: str,
        version_id: str,
        max_bytes: int,
    ) -> bytes: ...

    async def delete_object_version(self, *, key: str, version_id: str) -> None: ...

    async def list_keys(
        self, *, prefix: str, limit: int = 1000
    ) -> list[StoredObjectRef]: ...


class LocalFakeKycObjectStore:
    """Deterministic versioned in-memory object store for dev and unit tests.

    Never allowed in production (enforced by ``Settings._check_kyc_storage``).
    """

    def __init__(self, *, require_versioning: bool = True) -> None:
        self._require_versioning = require_versioning
        self._emit_version_id = True
        self._objects: dict[tuple[str, str], tuple[bytes, str]] = {}
        self._timestamps: dict[tuple[str, str], datetime] = {}

    async def put_object(
        self,
        *,
        key: str,
        data: bytes,
        content_type: str,
        sha256_hex: str,
    ) -> StoredObject:
        actual = compute_sha256_hex(data)
        if actual != sha256_hex.lower():
            raise KycStorageError("SHA-256 mismatch on put_object")
        if not self._emit_version_id:
            if self._require_versioning:
                raise StorageVersioningError(
                    "Object store did not return a VersionId (bucket versioning required)"
                )
            version_id = ""
        else:
            version_id = f"v-{secrets.token_hex(12)}"
            self._objects[(key, version_id)] = (bytes(data), content_type)
            self._timestamps[(key, version_id)] = utcnow()
        return StoredObject(
            key=key,
            version_id=version_id,
            size_bytes=len(data),
            sha256_hex=actual,
            content_type=content_type,
        )

    async def get_object_version(
        self, *, key: str, version_id: str, max_bytes: int
    ) -> bytes:
        entry = self._objects.get((key, version_id))
        if entry is None:
            raise StorageObjectNotFoundError(f"Missing object version: {key}@{version_id}")
        data, _ = entry
        if len(data) > max_bytes:
            raise StorageSizeLimitError(
                f"Object exceeds max_bytes ({len(data)} > {max_bytes})"
            )
        return bytes(data)

    async def delete_object_version(self, *, key: str, version_id: str) -> None:
        self._objects.pop((key, version_id), None)
        self._timestamps.pop((key, version_id), None)

    async def list_keys(
        self, *, prefix: str, limit: int = 1000
    ) -> list[StoredObjectRef]:
        results: list[StoredObjectRef] = []
        for (key, version_id), (data, _) in sorted(self._objects.items()):
            if key.startswith(prefix):
                results.append(
                    StoredObjectRef(
                        key=key,
                        version_id=version_id,
                        size_bytes=len(data),
                        last_modified=self._timestamps.get((key, version_id)),
                    )
                )
                if len(results) >= limit:
                    break
        return results

    def count_versions(self, key: str | None = None) -> int:
        if key is None:
            return len(self._objects)
        return sum(1 for (obj_key, _) in self._objects if obj_key == key)

    def clear(self) -> None:
        self._objects.clear()
        self._timestamps.clear()

    def set_object_last_modified_for_test(
        self, key: str, version_id: str, timestamp: datetime
    ) -> None:
        """Test helper backdating an object version for orphan age sweeps."""
        if (key, version_id) not in self._objects:
            raise StorageObjectNotFoundError(f"Missing object version: {key}@{version_id}")
        self._timestamps[(key, version_id)] = timestamp

    def corrupt_version_for_test(self, key: str, version_id: str, new_data: bytes) -> None:
        """Test helper simulating out-of-band storage corruption/tampering."""
        _, content_type = self._objects[(key, version_id)]
        self._objects[(key, version_id)] = (bytes(new_data), content_type)


class S3KycObjectStore:
    """Private S3-compatible object store (AWS S3 ap-south-1 or local MinIO)."""

    def __init__(self, settings: Settings) -> None:
        import boto3
        from botocore.config import Config

        self._bucket = (settings.kyc_storage_bucket or "").strip()
        self._require_versioning = settings.kyc_require_versioning
        self._endpoint_url = (settings.kyc_storage_endpoint_url or "").strip() or None
        kwargs: dict = {
            "service_name": "s3",
            "region_name": settings.kyc_storage_region,
            "config": Config(
                signature_version="s3v4",
                connect_timeout=5,
                read_timeout=15,
                retries={"max_attempts": 2, "mode": "standard"},
            ),
        }
        if self._endpoint_url:
            kwargs["endpoint_url"] = self._endpoint_url
        if settings.kyc_storage_access_key_id and settings.kyc_storage_secret_access_key:
            kwargs["aws_access_key_id"] = settings.kyc_storage_access_key_id
            kwargs["aws_secret_access_key"] = settings.kyc_storage_secret_access_key
        self._client = boto3.client(**kwargs)

    async def put_object(
        self,
        *,
        key: str,
        data: bytes,
        content_type: str,
        sha256_hex: str,
    ) -> StoredObject:
        put_kwargs: dict = {
            "Bucket": self._bucket,
            "Key": key,
            "Body": data,
            "ContentType": content_type,
            "ContentLength": len(data),
            "ChecksumSHA256": sha256_hex_to_base64(sha256_hex),
        }
        if not self._endpoint_url:
            put_kwargs["ServerSideEncryption"] = "AES256"

        response = await asyncio.to_thread(self._client.put_object, **put_kwargs)
        version_id = str(response.get("VersionId") or "").strip()
        if not version_id and self._require_versioning:
            # Fail closed: never keep an unversioned object when versioning is required.
            await asyncio.to_thread(
                self._client.delete_object, Bucket=self._bucket, Key=key
            )
            raise StorageVersioningError(
                "S3 put_object returned no VersionId; enable bucket versioning"
            )
        return StoredObject(
            key=key,
            version_id=version_id,
            size_bytes=len(data),
            sha256_hex=sha256_hex.lower(),
            content_type=content_type,
        )

    async def get_object_version(
        self, *, key: str, version_id: str, max_bytes: int
    ) -> bytes:
        from botocore.exceptions import ClientError

        def _read() -> bytes:
            try:
                response = self._client.get_object(
                    Bucket=self._bucket, Key=key, VersionId=version_id
                )
            except ClientError as exc:
                code = exc.response.get("Error", {}).get("Code", "")
                if code in {"NoSuchKey", "NoSuchVersion", "404"}:
                    raise StorageObjectNotFoundError(
                        f"Missing object version: {key}@{version_id}"
                    ) from exc
                raise KycStorageError(f"S3 get_object failed: {code}") from exc
            body = response["Body"]
            try:
                data = body.read(max_bytes + 1)
            finally:
                body.close()
            if len(data) > max_bytes:
                raise StorageSizeLimitError(
                    f"Object exceeds max_bytes ({len(data)} > {max_bytes})"
                )
            return data

        return await asyncio.to_thread(_read)

    async def delete_object_version(self, *, key: str, version_id: str) -> None:
        kwargs = {"Bucket": self._bucket, "Key": key}
        if version_id:
            kwargs["VersionId"] = version_id
        await asyncio.to_thread(self._client.delete_object, **kwargs)

    async def list_keys(
        self, *, prefix: str, limit: int = 1000
    ) -> list[StoredObjectRef]:
        def _list() -> list[StoredObjectRef]:
            items: list[StoredObjectRef] = []
            key_marker: str | None = None
            version_id_marker: str | None = None
            while len(items) < limit:
                remaining = limit - len(items)
                kwargs: dict = {
                    "Bucket": self._bucket,
                    "Prefix": prefix,
                    "MaxKeys": min(remaining, 1000),
                }
                if key_marker:
                    kwargs["KeyMarker"] = key_marker
                if version_id_marker:
                    kwargs["VersionIdMarker"] = version_id_marker
                response = self._client.list_object_versions(**kwargs)
                for entry in response.get("Versions", []):
                    items.append(
                        StoredObjectRef(
                            key=str(entry["Key"]),
                            version_id=entry.get("VersionId"),
                            size_bytes=int(entry.get("Size") or 0),
                            last_modified=entry.get("LastModified"),
                        )
                    )
                    if len(items) >= limit:
                        break
                if not response.get("IsTruncated"):
                    break
                key_marker = response.get("NextKeyMarker")
                version_id_marker = response.get("NextVersionIdMarker")
                if not key_marker:
                    break
            return items

        return await asyncio.to_thread(_list)


_store_override: KycObjectStore | None = None
_default_local_store = LocalFakeKycObjectStore()


def set_kyc_object_store_override(store: KycObjectStore | None) -> None:
    global _store_override
    _store_override = store


def get_kyc_object_store() -> KycObjectStore:
    if _store_override is not None:
        return _store_override
    settings = get_settings()
    if settings.kyc_storage_backend == "s3":
        return S3KycObjectStore(settings)
    return _default_local_store
