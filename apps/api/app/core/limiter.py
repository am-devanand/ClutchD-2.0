"""Rate limiting.

Uses slowapi. With ``REDIS_URL=memory://`` the storage is per-process, which is
fine for local development and single-worker deployments; production should
point at Redis so limits are shared. Limits are keyed by client IP; deployments
behind a reverse proxy must set ``FORWARDED_ALLOW_IPS`` on uvicorn (not blindly
trust X-Forwarded-For) so the IP is not client-controlled.
"""

from __future__ import annotations

from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.config import get_settings

limiter = Limiter(
    key_func=get_remote_address,
    storage_uri=get_settings().redis_url,
    headers_enabled=True,
)
