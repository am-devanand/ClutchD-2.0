"""Malware scanner adapter for VG-02 KYC evidence.

Production requires ClamAV (``clamd`` TCP protocol) with fresh virus
signatures. Dev/tests use ``FakeMalwareScanner`` which detects the standard
EICAR test string and supports fault injection.
"""

from __future__ import annotations

import asyncio
import re
import struct
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol

from app.core.config import Settings, get_settings

EICAR_SIGNATURE = (
    b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
)
_CLAMAV_VERSION_RE = re.compile(
    r"^(?P<engine>ClamAV\s+[^/\s]+/\d+)/(?P<date>.+)$"
)
_CHUNK_SIZE = 64 * 1024
_MAX_SIG_LEN = 120


class TransientScannerError(RuntimeError):
    """Raised when the malware scanner cannot return a definitive verdict."""


@dataclass(frozen=True)
class ScanVerdict:
    status: Literal["clean", "infected"]
    engine_version: str
    signature: str | None = None


@dataclass(frozen=True)
class SignatureHealth:
    healthy: bool
    engine_version: str
    signature_timestamp: datetime | None
    reason: str | None = None


class MalwareScanner(Protocol):
    async def check_signature_health(self) -> SignatureHealth: ...

    async def scan_bytes(self, data: bytes) -> ScanVerdict: ...


def parse_clamav_version(raw: str) -> tuple[str, datetime | None]:
    """Parse ``ClamAV <ver>/<db>/<Day Mon DD HH:MM:SS YYYY>`` response."""
    cleaned = raw.replace("\x00", "").strip()
    match = _CLAMAV_VERSION_RE.match(cleaned)
    if not match:
        return cleaned[:128], None
    date_part = match.group("date").strip()
    parsed: datetime | None = None
    for fmt in ("%a %b %d %H:%M:%S %Y", "%a %b  %d %H:%M:%S %Y"):
        try:
            parsed = datetime.strptime(date_part, fmt).replace(tzinfo=UTC)
            break
        except ValueError:
            continue
    return cleaned[:128], parsed


class ClamAvScanner:
    """Async TCP client for ``clamd`` ``zVERSION`` and ``zINSTREAM``."""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        timeout_seconds: float = 15.0,
        max_signature_age_hours: int = 48,
    ) -> None:
        self._host = host
        self._port = port
        self._timeout = timeout_seconds
        self._max_age = timedelta(hours=max_signature_age_hours)
        self._last_version = "clamav"

    async def _send_version(self) -> str:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(self._host, self._port),
            timeout=self._timeout,
        )
        try:
            writer.write(b"zVERSION\x00")
            await asyncio.wait_for(writer.drain(), timeout=self._timeout)
            raw = await asyncio.wait_for(reader.read(512), timeout=self._timeout)
            return raw.decode("utf-8", errors="replace")
        finally:
            writer.close()
            await writer.wait_closed()

    async def check_signature_health(self) -> SignatureHealth:
        try:
            raw = await self._send_version()
        except Exception as exc:
            return SignatureHealth(
                healthy=False,
                engine_version=self._last_version,
                signature_timestamp=None,
                reason=f"unreachable:{type(exc).__name__}",
            )
        engine_version, sig_time = parse_clamav_version(raw)
        self._last_version = engine_version or "clamav"
        if sig_time is None:
            return SignatureHealth(
                healthy=False,
                engine_version=self._last_version,
                signature_timestamp=None,
                reason="unparseable_version",
            )
        age = datetime.now(UTC) - sig_time
        if age > self._max_age:
            return SignatureHealth(
                healthy=False,
                engine_version=self._last_version,
                signature_timestamp=sig_time,
                reason="signatures_stale",
            )
        return SignatureHealth(
            healthy=True,
            engine_version=self._last_version,
            signature_timestamp=sig_time,
        )

    async def scan_bytes(self, data: bytes) -> ScanVerdict:
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(self._host, self._port),
                timeout=self._timeout,
            )
        except Exception as exc:
            raise TransientScannerError(f"ClamAV connect failed: {type(exc).__name__}") from exc

        try:
            writer.write(b"zINSTREAM\x00")
            for offset in range(0, len(data), _CHUNK_SIZE):
                chunk = data[offset : offset + _CHUNK_SIZE]
                writer.write(struct.pack("!I", len(chunk)))
                writer.write(chunk)
            writer.write(b"\x00\x00\x00\x00")
            await asyncio.wait_for(writer.drain(), timeout=self._timeout)
            raw = await asyncio.wait_for(reader.read(1024), timeout=self._timeout)
        except Exception as exc:
            raise TransientScannerError(f"ClamAV scan I/O failed: {type(exc).__name__}") from exc
        finally:
            writer.close()
            await writer.wait_closed()

        reply = raw.decode("utf-8", errors="replace").replace("\x00", "").strip()
        if reply.endswith("OK"):
            return ScanVerdict(status="clean", engine_version=self._last_version)
        if "FOUND" in reply:
            # Typical format: "stream: Eicar-Test-Signature FOUND"
            body = reply.removeprefix("stream:").strip()
            sig_name = body.removesuffix("FOUND").strip() or "unknown_threat"
            sanitized = re.sub(r"[^A-Za-z0-9._:/ -]", "", sig_name)[:_MAX_SIG_LEN]
            return ScanVerdict(
                status="infected",
                engine_version=self._last_version,
                signature=sanitized or "unknown_threat",
            )
        raise TransientScannerError(f"Unexpected ClamAV reply: {reply[:120]}")


class FakeMalwareScanner:
    """Dev/test malware scanner (refused in production by Settings validator)."""

    def __init__(
        self,
        *,
        healthy: bool = True,
        stale_signatures: bool = False,
        raise_transient: bool = False,
        engine_version: str = "FakeClamAV 1.0/99999",
    ) -> None:
        self.healthy = healthy
        self.stale_signatures = stale_signatures
        self.raise_transient = raise_transient
        self.engine_version = engine_version

    async def check_signature_health(self) -> SignatureHealth:
        if not self.healthy:
            return SignatureHealth(
                healthy=False,
                engine_version=self.engine_version,
                signature_timestamp=None,
                reason="scanner_unavailable",
            )
        if self.stale_signatures:
            return SignatureHealth(
                healthy=False,
                engine_version=self.engine_version,
                signature_timestamp=datetime.now(UTC) - timedelta(days=7),
                reason="signatures_stale",
            )
        return SignatureHealth(
            healthy=True,
            engine_version=self.engine_version,
            signature_timestamp=datetime.now(UTC),
        )

    async def scan_bytes(self, data: bytes) -> ScanVerdict:
        if self.raise_transient:
            raise TransientScannerError("Simulated transient scanner failure")
        if EICAR_SIGNATURE in data:
            return ScanVerdict(
                status="infected",
                engine_version=self.engine_version,
                signature="Eicar-Test-Signature",
            )
        return ScanVerdict(status="clean", engine_version=self.engine_version)


_scanner_override: MalwareScanner | None = None
_default_fake_scanner = FakeMalwareScanner()


def set_kyc_scanner_override(scanner: MalwareScanner | None) -> None:
    global _scanner_override
    _scanner_override = scanner


def build_scanner(settings: Settings) -> MalwareScanner:
    if settings.kyc_scanner_backend == "clamav":
        return ClamAvScanner(
            host=settings.kyc_clamav_host,
            port=settings.kyc_clamav_port,
            timeout_seconds=settings.kyc_clamav_timeout_seconds,
            max_signature_age_hours=settings.kyc_scan_max_signature_age_hours,
        )
    return _default_fake_scanner


def get_kyc_scanner() -> MalwareScanner:
    if _scanner_override is not None:
        return _scanner_override
    return build_scanner(get_settings())
