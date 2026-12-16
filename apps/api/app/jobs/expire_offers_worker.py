"""Recurring offer-expiry worker used by the Compose deployment.

A single process runs :func:`app.jobs.expire_offers.run_once` every
``OFFER_EXPIRY_INTERVAL_SECONDS`` (default 60). The sweep itself takes a
PostgreSQL advisory lease, so starting a second worker, leaving the systemd
timer enabled, or a slow sweep overlapping the next tick cannot run two sweeps
concurrently.

Shutdown is graceful: ``SIGTERM``/``SIGINT`` stop the loop after the in-flight
sweep commits, so Compose can replace the container without killing a
transaction. A failed sweep is logged with ``offer_sweep_failed`` and retried
after ``OFFER_EXPIRY_RETRY_SECONDS`` (doubling up to one interval); a later
success resets the backoff.
"""

from __future__ import annotations

import asyncio
import contextlib
import signal
import time
from collections.abc import Awaitable, Callable
from typing import Any

from app.core.config import Settings, get_settings
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine
from app.jobs.expire_offers import run_once

logger = get_logger("clutchd.jobs.expire_offers_worker")

SweepFn = Callable[[], Awaitable[Any]]


async def run_forever(
    *,
    stop: asyncio.Event,
    interval_seconds: int,
    retry_seconds: int,
    sweep: SweepFn = run_once,
) -> None:
    """Sweep until ``stop`` is set, retrying failures with a capped backoff."""
    logger.info(
        "offer expiry worker started",
        extra={
            "path": "/jobs/expire_offers_worker",
            "method": "JOB",
            "event": "offer_worker_started",
            "reason": f"interval_seconds={interval_seconds}",
        },
    )
    failures = 0
    while not stop.is_set():
        started = time.monotonic()
        try:
            await sweep()
            failures = 0
            delay = interval_seconds - (time.monotonic() - started)
        except Exception as exc:  # noqa: BLE001 - logged, then retried below
            failures += 1
            # 10s, 20s, 40s, ... capped at the normal interval.
            delay = min(interval_seconds, retry_seconds * 2 ** min(failures - 1, 5))
            logger.exception(
                "offer sweep failed",
                extra={
                    "path": "/jobs/expire_offers_worker",
                    "method": "JOB",
                    "event": "offer_sweep_failed",
                    "reason": f"{type(exc).__name__}: retry_in={delay}s",
                },
            )

        if delay > 0 and not stop.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=delay)

    logger.info(
        "offer expiry worker stopped",
        extra={
            "path": "/jobs/expire_offers_worker",
            "method": "JOB",
            "event": "offer_worker_stopped",
        },
    )


async def _serve(settings: Settings) -> int:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for handled in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(handled, stop.set)
        except NotImplementedError:  # pragma: no cover - non-POSIX platforms
            signal.signal(handled, lambda *_: stop.set())

    try:
        await run_forever(
            stop=stop,
            interval_seconds=settings.offer_expiry_interval_seconds,
            retry_seconds=settings.offer_expiry_retry_seconds,
        )
    finally:
        await dispose_engine()
    return 0


def main() -> int:
    settings = get_settings()
    configure_logging(settings.debug)
    return asyncio.run(_serve(settings))


if __name__ == "__main__":
    raise SystemExit(main())
