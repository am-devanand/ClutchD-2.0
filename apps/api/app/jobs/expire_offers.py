"""One-shot offer/booking expiry sweep.

The API never expires offers on a timer inside the web process: a restart, a
second worker or a paused container would silently stop it. Instead this module
opens its own session, runs exactly one sweep and exits. It is scheduled by
``infra/systemd/clutchd-expire-offers.timer`` in production and by the
``expire-offers`` compose one-shot service locally.

    python -m app.jobs.expire_offers

Exit code 0 means the sweep committed. Any exception exits non-zero so the
supervisor records the failure and retries on the next tick. The sweep is
idempotent, so overlapping or repeated runs are safe.
"""

from __future__ import annotations

import asyncio

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine, get_session_factory
from app.services.bookings import expire_stale_offers

logger = get_logger("clutchd.jobs.expire_offers")


async def run_once() -> int:
    """Open a session, sweep expired offers/bookings, commit, return a count."""
    factory = get_session_factory()
    try:
        async with factory() as session:
            result = await expire_stale_offers(session)
            await session.commit()
        logger.info(
            "offer sweep complete",
            extra={
                "path": "/jobs/expire_offers",
                "method": "JOB",
                "event": "offer_sweep",
                "reason": (
                    f"expired_offers={result.expired_offers} "
                    f"expired_bookings={result.expired_bookings}"
                ),
            },
        )
        return 0
    finally:
        await dispose_engine()


def main() -> int:
    configure_logging(get_settings().debug)
    return asyncio.run(run_once())


if __name__ == "__main__":
    raise SystemExit(main())
