"""Durable outbox worker for booking/offer notification topics only.

Operator/financial topics (``payment.refund_required``,
``payment.reconciliation_required``, etc.) are intentionally excluded so this
worker never consumes or hides reconciliation evidence.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.models import OutboxEvent
from app.services.notifications import PushSender, persist_and_notify_user

logger = logging.getLogger("clutchd.jobs.dispatch_outbox")

NOTIFICATION_TOPICS = (
    "notification.booking_status",
    "notification.offer_created",
    "notification.offer_expired",
    "notification.offer_accepted",
    "notification.offer_declined",
)

MAX_ATTEMPTS = 5


@dataclass(frozen=True)
class OutboxDispatchResult:
    claimed: int = 0
    published: int = 0
    retried: int = 0
    dead_lettered: int = 0


def _parse_uuid(value: object) -> uuid.UUID | None:
    if isinstance(value, uuid.UUID):
        return value
    if isinstance(value, str):
        try:
            return uuid.UUID(value)
        except ValueError:
            return None
    return None


async def dispatch_notification_outbox(
    db: AsyncSession,
    *,
    push_sender: PushSender | None = None,
    batch_size: int = 50,
    max_attempts: int = MAX_ATTEMPTS,
) -> OutboxDispatchResult:
    """Process one batch of pending notification outbox events safely."""
    now = utcnow()
    query = (
        select(OutboxEvent)
        .where(
            OutboxEvent.topic.in_(NOTIFICATION_TOPICS),
            OutboxEvent.published_at.is_(None),
            OutboxEvent.attempts < max_attempts,
            OutboxEvent.available_at <= now,
        )
        .order_by(OutboxEvent.created_at.asc())
        .limit(batch_size)
    )
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)

    events = list((await db.execute(query)).scalars())
    if not events:
        return OutboxDispatchResult()

    published = retried = dead_lettered = 0
    for event in events:
        event.attempts = int(event.attempts or 0) + 1
        payload = event.payload if isinstance(event.payload, dict) else {}
        user_id = _parse_uuid(payload.get("user_id"))
        title = str(payload.get("title") or "").strip()
        body = str(payload.get("body") or "").strip()
        booking_id = _parse_uuid(payload.get("booking_id"))

        if user_id is None or not title or not body:
            event.last_error = "invalid_notification_payload"
            if event.attempts >= max_attempts:
                dead_lettered += 1
            else:
                delay_seconds = min(300, 15 * (2 ** (event.attempts - 1)))
                event.available_at = now + timedelta(seconds=delay_seconds)
                retried += 1
            continue

        try:
            await persist_and_notify_user(
                db,
                user_id=user_id,
                kind=event.topic.removeprefix("notification."),
                title=title,
                body=body,
                booking_id=booking_id,
                push_sender=push_sender,
            )
        except Exception as exc:
            event.last_error = f"{type(exc).__name__}"[:255]
            if event.attempts >= max_attempts:
                dead_lettered += 1
            else:
                delay_seconds = min(300, 15 * (2 ** (event.attempts - 1)))
                event.available_at = now + timedelta(seconds=delay_seconds)
                retried += 1
            continue

        event.published_at = utcnow()
        event.last_error = None
        published += 1

    await db.commit()
    return OutboxDispatchResult(
        claimed=len(events),
        published=published,
        retried=retried,
        dead_lettered=dead_lettered,
    )


async def run_once() -> OutboxDispatchResult:
    """Process one batch using the configured database session and push adapter."""
    from app.db.session import get_session_factory

    async with get_session_factory()() as db:
        return await dispatch_notification_outbox(db)


def main() -> int:
    import asyncio

    result = asyncio.run(run_once())
    logger.info(
        "outbox_dispatch_once",
        extra={
            "claimed": result.claimed,
            "published": result.published,
            "retried": result.retried,
            "dead_lettered": result.dead_lettered,
        },
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
