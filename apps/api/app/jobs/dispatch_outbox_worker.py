"""Recurring notification outbox worker with graceful shutdown and backoff."""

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
from app.jobs.dispatch_outbox import run_once

logger = get_logger("clutchd.jobs.dispatch_outbox_worker")

DispatchFn = Callable[[], Awaitable[Any]]


async def run_forever(
    *,
    stop: asyncio.Event,
    interval_seconds: int,
    retry_seconds: int,
    dispatch: DispatchFn = run_once,
) -> None:
    """Poll and dispatch notification outbox events until ``stop`` is set."""
    logger.info(
        "outbox dispatch worker started",
        extra={
            "path": "/jobs/dispatch_outbox_worker",
            "method": "JOB",
            "event": "outbox_dispatch_worker_started",
            "reason": f"interval_seconds={interval_seconds}",
        },
    )
    failures = 0
    while not stop.is_set():
        started = time.monotonic()
        try:
            await dispatch()
            failures = 0
            delay = interval_seconds - (time.monotonic() - started)
        except Exception as exc:  # noqa: BLE001 - logged and retried below
            failures += 1
            delay = min(interval_seconds, retry_seconds * 2 ** min(failures - 1, 5))
            logger.exception(
                "outbox dispatch sweep failed",
                extra={
                    "path": "/jobs/dispatch_outbox_worker",
                    "method": "JOB",
                    "event": "outbox_dispatch_sweep_failed",
                    "reason": f"{type(exc).__name__}: retry_in={delay}s",
                },
            )

        if delay > 0 and not stop.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=delay)

    logger.info(
        "outbox dispatch worker stopped",
        extra={
            "path": "/jobs/dispatch_outbox_worker",
            "method": "JOB",
            "event": "outbox_dispatch_worker_stopped",
        },
    )


async def _serve(settings: Settings) -> int:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for handled in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(handled, stop.set)
        except NotImplementedError:  # pragma: no cover
            signal.signal(handled, lambda *_: stop.set())

    try:
        await run_forever(
            stop=stop,
            interval_seconds=settings.outbox_dispatch_interval_seconds,
            retry_seconds=settings.outbox_dispatch_retry_seconds,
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
