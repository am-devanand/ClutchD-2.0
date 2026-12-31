"""Tests for M5 notifications, outbox dispatcher, and Redis WS pub/sub fan-out."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.jobs.dispatch_outbox import dispatch_notification_outbox
from app.models import DeviceToken, Notification, OutboxEvent, User
from app.services.notifications import (
    RecordingPushSender,
    UnconfiguredPushSender,
    persist_and_notify_user,
)
from app.ws.manager import CHANNEL_PREFIX, ConnectionManager


class _FakeSocket:
    def __init__(self, *, fail: bool = False) -> None:
        self.messages: list[dict] = []
        self.fail = fail

    async def send_json(self, payload: dict) -> None:
        if self.fail:
            raise RuntimeError("socket closed")
        self.messages.append(payload)


class _FakePublisher:
    def __init__(self) -> None:
        self.published: list[tuple[str, str]] = []

    async def publish(self, channel: str, message: str) -> None:
        self.published.append((channel, message))


@pytest.mark.asyncio
async def test_ws_manager_multi_worker_pubsub_fanout_and_dedupe() -> None:
    worker_a = ConnectionManager(instance_id="worker-a")
    worker_b = ConnectionManager(instance_id="worker-b")
    pub = _FakePublisher()
    worker_a.set_publisher(pub)

    sock_a = _FakeSocket()
    dead_a = _FakeSocket(fail=True)
    sock_b = _FakeSocket()

    await worker_a.connect("b-1", sock_a)  # type: ignore[arg-type]
    await worker_a.connect("b-1", dead_a)  # type: ignore[arg-type]
    await worker_b.connect("b-1", sock_b)  # type: ignore[arg-type]

    payload = {"type": "booking.status", "payload": {"status": "en_route"}}
    await worker_a.broadcast("b-1", payload)

    assert sock_a.messages == [payload]
    assert len(pub.published) == 1
    channel, raw = pub.published[0]
    assert channel == f"{CHANNEL_PREFIX}b-1"

    # Worker A ignores its own echoed pub/sub message (no duplicate delivery).
    assert await worker_a.handle_pubsub_message(channel, raw) == 0
    assert len(sock_a.messages) == 1

    # Worker B delivers the message to its connected socket.
    assert await worker_b.handle_pubsub_message(channel, raw) == 1
    assert sock_b.messages == [payload]


@pytest.mark.asyncio
async def test_outbox_dispatcher_processes_notifications_and_ignores_financial_topics(
    db_session,
) -> None:
    user = User(
        email=f"notif-{uuid.uuid4().hex[:6]}@clutchd.test",
        full_name="Notif User",
        password_hash=hash_password("StrongPassword!123"),
        is_active=True,
    )
    db_session.add(user)
    await db_session.flush()
    db_session.add_all(
        [
            DeviceToken(
                user_id=user.id,
                token="tok-ok-1",
                platform="android",
                enabled=True,
            ),
            DeviceToken(
                user_id=user.id,
                token="tok-fail-2",
                platform="ios",
                enabled=True,
            ),
        ]
    )

    notif_event = OutboxEvent(
        topic="notification.offer_expired",
        dedupe_key=f"notif-{uuid.uuid4().hex[:8]}",
        payload={
            "user_id": str(user.id),
            "title": "Offer expired",
            "body": "No mechanic accepted in time.",
        },
    )
    financial_event = OutboxEvent(
        topic="payment.refund_required",
        dedupe_key=f"fin-{uuid.uuid4().hex[:8]}",
        payload={"payment_id": str(uuid.uuid4())},
    )
    bad_event = OutboxEvent(
        topic="notification.booking_status",
        dedupe_key=f"bad-{uuid.uuid4().hex[:8]}",
        payload={"title": "Missing user_id"},
    )
    db_session.add_all([notif_event, financial_event, bad_event])
    await db_session.commit()

    push = RecordingPushSender(fail_tokens={"tok-fail-2"})
    result = await dispatch_notification_outbox(db_session, push_sender=push)
    assert result.claimed == 2
    assert result.published == 1
    assert result.retried == 1
    assert result.dead_lettered == 0

    await db_session.refresh(notif_event)
    await db_session.refresh(financial_event)
    await db_session.refresh(bad_event)
    assert notif_event.published_at is not None
    # Financial topic MUST remain untouched!
    assert financial_event.published_at is None
    assert financial_event.attempts == 0
    # Malformed payload backed off for retry.
    assert bad_event.published_at is None
    assert bad_event.last_error == "invalid_notification_payload"

    notes = list(
        (
            await db_session.execute(
                select(Notification).where(Notification.user_id == user.id)
            )
        ).scalars()
    )
    assert len(notes) == 1
    assert notes[0].title == "Offer expired"
    assert len(push.sent) == 1

    # Unconfigured push sender fails honestly (never pretends delivery succeeded).
    summary = await persist_and_notify_user(
        db_session,
        user_id=user.id,
        kind="booking_status",
        title="Test",
        body="Body",
        push_sender=UnconfiguredPushSender(),
    )
    assert summary.tokens_attempted == 2
    assert summary.tokens_delivered == 0
    assert summary.tokens_failed == 2
