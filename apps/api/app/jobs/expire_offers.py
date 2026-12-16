"""Offer/booking expiry sweep, safe for one-shot and recurring execution.

The API never expires offers on a timer inside the web process: a restart or a
second worker would silently multiply or stop it. The sweep instead runs in a
dedicated process:

* ``python -m app.jobs.expire_offers`` is exactly one sweep. It is what the
  systemd timer runs every minute on a VM install.
* ``python -m app.jobs.expire_offers_worker`` runs the same sweep on a fixed
  interval and is what Compose starts.

Both paths take the same lease before touching a booking. On PostgreSQL that is
a session-scoped advisory lock taken on a dedicated connection, and the sweep
itself runs on **that same connection**, so the lock is provably held for the
whole transaction and not merely requested on a second one. The lock is released
explicitly after the sweep commits; if that explicit release fails the connection
is invalidated, and a process that dies mid-sweep drops its connection, which
releases the lock with the session. On SQLite, where there is no advisory lock, a
per-event-loop lock serialises sweeps within the process.

The sweep is also idempotent independently of the lease: every write is
conditional on the state it replaces and each booking row is locked before it is
closed.

Exit code 0 means the sweep committed (or that another worker held the lease).
Any exception exits non-zero so the supervisor records the failure and retries.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Any
from weakref import WeakKeyDictionary

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine, get_engine, get_session_factory
from app.services.bookings import ExpirySweepResult, expire_stale_offers

logger = get_logger("clutchd.jobs.expire_offers")

#: Stable 64-bit key for ``pg_try_advisory_lock``. Changing it would let an old
#: and a new worker sweep at the same time, so it is a compatibility constant.
SWEEP_LOCK_KEY = 0x434C55544348_0001

#: In-process fallback for SQLite tests and ``memory://`` development. Keyed by
#: event loop because a lock bound to a closed loop cannot be reused by the next
#: ``asyncio.run``.
_PROCESS_LOCKS: WeakKeyDictionary[Any, asyncio.Lock] = WeakKeyDictionary()

#: ``(acquired, session factory)``. The factory is bound to the leased
#: connection on PostgreSQL, so the sweep and the lock share one connection.
Lease = tuple[bool, async_sessionmaker[AsyncSession] | None]


def _process_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _PROCESS_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _PROCESS_LOCKS[loop] = lock
    return lock


@asynccontextmanager
async def _sweep_lease(engine: AsyncEngine) -> AsyncIterator[Lease]:
    """Yield whether this process may sweep, releasing on exit.

    On PostgreSQL the yielded session factory is bound to the connection that
    holds the advisory lock. Any exception from the sweep (including
    ``CancelledError``) propagates after the lease is released, and a failure
    to unlock is logged rather than allowed to replace the original exception.
    """
    if engine.dialect.name != "postgresql":
        lock = _process_lock()
        if lock.locked():
            yield False, None
            return
        async with lock:
            yield True, get_session_factory()
        return

    async with engine.connect() as connection:
        acquired = bool(
            await connection.scalar(
                text("SELECT pg_try_advisory_lock(:key)"), {"key": SWEEP_LOCK_KEY}
            )
        )
        if not acquired:
            yield False, None
            return

        # Every failure after acquisition -- including cancellation of the
        # post-acquire commit below -- must enter the cleanup in ``finally``;
        # otherwise the session-scoped lock would be stranded on a connection
        # that returns to the pool still holding it.
        try:
            # Acquiring the lock autobegan a transaction. Close it so the sweep
            # session controls, and commits, its own transaction on this same
            # connection. Session-scoped advisory locks survive a commit.
            await connection.commit()
            factory = async_sessionmaker(
                bind=connection,
                expire_on_commit=False,
                autoflush=False,
            )
            yield True, factory
        finally:
            # A failed or cancelled sweep can leave an aborted transaction;
            # clear it before issuing the unlock statement.
            with suppress(Exception):
                await connection.rollback()
            try:
                await connection.execute(
                    text("SELECT pg_advisory_unlock(:key)"), {"key": SWEEP_LOCK_KEY}
                )
            except Exception:  # noqa: BLE001 - never mask the sweep's own error
                # The lock is session-scoped and survives a rollback, so
                # returning a live connection to the pool would strand it.
                # Invalidate the DBAPI connection: that closes the session and
                # releases the lock with it.
                with suppress(Exception):
                    await connection.invalidate()
                logger.warning(
                    "offer sweep lease release failed; dropped the connection to "
                    "release it",
                    extra={
                        "path": "/jobs/expire_offers",
                        "method": "JOB",
                        "event": "offer_sweep_unlock_failed",
                    },
                )


async def run_once() -> ExpirySweepResult | None:
    """Take the lease, sweep once, commit. ``None`` means another worker won."""
    engine = get_engine()
    async with _sweep_lease(engine) as (acquired, factory):
        if not acquired:
            logger.info(
                "offer sweep skipped",
                extra={
                    "path": "/jobs/expire_offers",
                    "method": "JOB",
                    "event": "offer_sweep_skipped",
                    "reason": "another sweep holds the lease",
                },
            )
            return None

        assert factory is not None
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
        return result


async def _run_once_and_dispose() -> int:
    try:
        await run_once()
        return 0
    finally:
        await dispose_engine()


def main() -> int:
    configure_logging(get_settings().debug)
    return asyncio.run(_run_once_and_dispose())


if __name__ == "__main__":
    raise SystemExit(main())
