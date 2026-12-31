"""Bounded server-side rasterized preview renderer for clean KYC evidence.

Security invariant: original PDFs and untrusted raw image bytes are NEVER
served inline inside the application origin. Every preview page is rendered
into a fresh, EXIF-stripped PNG with strict pixel, dimension, page-count, and
timeout caps. Any conversion failure fails closed with
``PreviewUnavailableError``.
"""

from __future__ import annotations

import asyncio
import io
import re
import shutil
import tempfile
from pathlib import Path

from PIL import Image

MAX_PREVIEW_PAGES = 10
MAX_PREVIEW_DIMENSION = 2000
MAX_IMAGE_PIXELS = 25_000_000
_PAGES_RE = re.compile(r"^Pages:\s*(\d+)\s*$", re.MULTILINE)


class PreviewUnavailableError(RuntimeError):
    """Raised when a document cannot be safely rasterized for preview."""


def _sanitize_image_to_png(image_bytes: bytes) -> bytes:
    """Decode with strict pixel caps, strip metadata/EXIF, and re-encode PNG."""
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            img.load()
            mode = "RGBA" if img.mode in {"RGBA", "LA", "PA"} else "RGB"
            converted = img.convert(mode)
            width, height = converted.size
            if max(width, height) > MAX_PREVIEW_DIMENSION:
                converted.thumbnail(
                    (MAX_PREVIEW_DIMENSION, MAX_PREVIEW_DIMENSION),
                    Image.Resampling.LANCZOS,
                )
            fresh = Image.new(mode, converted.size)
            fresh.paste(converted)
            out = io.BytesIO()
            fresh.save(out, format="PNG", optimize=True)
            return out.getvalue()
    except Exception as exc:
        raise PreviewUnavailableError(
            f"Image preview conversion failed: {type(exc).__name__}"
        ) from exc


async def _run_pdfinfo(pdf_path: Path, timeout_seconds: float) -> int:
    pdfinfo = shutil.which("pdfinfo")
    if pdfinfo is None:
        raise PreviewUnavailableError("PDF rasterizer (pdfinfo) is not installed")
    try:
        proc = await asyncio.create_subprocess_exec(
            pdfinfo,
            str(pdf_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
    except (TimeoutError, OSError) as exc:
        raise PreviewUnavailableError("PDF page-count inspection timed out or failed") from exc
    if proc.returncode != 0:
        raise PreviewUnavailableError("PDF page-count inspection failed")
    match = _PAGES_RE.search(stdout.decode("utf-8", errors="replace"))
    if not match:
        raise PreviewUnavailableError("Unable to determine PDF page count")
    count = int(match.group(1))
    if count <= 0:
        raise PreviewUnavailableError("PDF has no pages")
    return min(count, MAX_PREVIEW_PAGES)


async def _run_pdftoppm(pdf_path: Path, out_dir: Path, page: int, timeout_seconds: float) -> Path:
    pdftoppm = shutil.which("pdftoppm")
    if pdftoppm is None:
        raise PreviewUnavailableError("PDF rasterizer (pdftoppm) is not installed")
    prefix = out_dir / "page"
    try:
        proc = await asyncio.create_subprocess_exec(
            pdftoppm,
            "-png",
            "-r",
            "150",
            "-f",
            str(page),
            "-l",
            str(page),
            "-scale-to",
            str(MAX_PREVIEW_DIMENSION),
            str(pdf_path),
            str(prefix),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
        await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
    except (TimeoutError, OSError) as exc:
        raise PreviewUnavailableError("PDF rasterization timed out or failed") from exc
    if proc.returncode != 0:
        raise PreviewUnavailableError("PDF rasterization failed")
    rendered = await asyncio.to_thread(lambda: sorted(out_dir.glob("page-*.png")))
    if len(rendered) != 1:
        raise PreviewUnavailableError("PDF rasterization produced unexpected output")
    return rendered[0]


async def count_preview_pages(
    data: bytes, *, mime_type: str, timeout_seconds: float = 10.0
) -> int:
    """Return bounded page count (1..10) for a clean KYC document."""
    if mime_type in {"image/jpeg", "image/png"}:
        # Validate image can actually be decoded within MAX_IMAGE_PIXELS.
        await asyncio.to_thread(_sanitize_image_to_png, data)
        return 1
    if mime_type == "application/pdf":
        with tempfile.TemporaryDirectory(prefix="clutchd-kyc-pdf-") as tmp:
            pdf_path = Path(tmp) / "doc.pdf"
            pdf_path.write_bytes(data)
            return await _run_pdfinfo(pdf_path, timeout_seconds)
    raise PreviewUnavailableError(f"Unsupported preview MIME type: {mime_type}")


async def render_preview_page(
    data: bytes, *, mime_type: str, page: int, timeout_seconds: float = 10.0
) -> bytes:
    """Render one page of a clean KYC document as sanitized PNG bytes."""
    if page < 1 or page > MAX_PREVIEW_PAGES:
        raise PreviewUnavailableError("Requested preview page is out of bounds")
    if mime_type in {"image/jpeg", "image/png"}:
        if page != 1:
            raise PreviewUnavailableError("Image documents only have page 1")
        return await asyncio.to_thread(_sanitize_image_to_png, data)
    if mime_type == "application/pdf":
        with tempfile.TemporaryDirectory(prefix="clutchd-kyc-pdf-") as tmp:
            out_dir = Path(tmp)
            pdf_path = out_dir / "doc.pdf"
            pdf_path.write_bytes(data)
            rendered = await _run_pdftoppm(pdf_path, out_dir, page, timeout_seconds)
            raw_png = rendered.read_bytes()
            return await asyncio.to_thread(_sanitize_image_to_png, raw_png)
    raise PreviewUnavailableError(f"Unsupported preview MIME type: {mime_type}")
