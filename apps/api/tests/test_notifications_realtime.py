"""Tests for M5 notifications, concrete adapters, worker, producers & Redis WS fan-out."""

from __future__ import annotations

import asyncio
import os
import uuid

import httpx
import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.jobs.dispatch_outbox import dispatch_notification_outbox
from app.jobs.dispatch_outbox_worker import run_forever
from app.models import DeviceToken, Notification, OutboxEvent, User
from app.services.notifications import (
    ExpoPushSender,
    Msg91SmsSender,
    RecordingPushSender,
    UnconfiguredEmailSender,
    UnconfiguredPushSender,
    UnconfiguredSmsSender,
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

    assert await worker_a.handle_pubsub_message(channel, raw) == 0
    assert len(sock_a.messages) == 1

    assert await worker_b.handle_pubsub_message(channel, raw) == 1
    assert sock_b.messages == [payload]


@pytest.mark.asyncio
async def test_redis_ws_pubsub_two_managers() -> None:
    redis_url = (os.environ.get("REDIS_URL") or "").strip()
    if not redis_url or redis_url.startswith("memory://"):
        pytest.skip("REDIS_URL not set; skipping live Redis pub/sub test")

    worker_a = ConnectionManager(instance_id=f"a-{uuid.uuid4().hex[:6]}")
    worker_b = ConnectionManager(instance_id=f"b-{uuid.uuid4().hex[:6]}")
    assert await worker_a.start_redis_pubsub(redis_url) is True
    assert await worker_b.start_redis_pubsub(redis_url) is True
    try:
        await asyncio.sleep(0.15)
        sock_a = _FakeSocket()
        sock_b = _FakeSocket()
        booking_id = f"bk-{uuid.uuid4().hex[:8]}"
        await worker_a.connect(booking_id, sock_a)  # type: ignore[arg-type]
        await worker_b.connect(booking_id, sock_b)  # type: ignore[arg-type]

        payload = {"type": "booking.status", "payload": {"status": "in_progress"}}
        await worker_a.broadcast(booking_id, payload)
        await asyncio.sleep(0.25)

        assert sock_a.messages == [payload]
        assert sock_b.messages == [payload]
    finally:
        await worker_a.stop_redis_pubsub()
        await worker_b.stop_redis_pubsub()


@pytest.mark.asyncio
async def test_concrete_adapters_and_fail_closed_defaults() -> None:
    email_res = await UnconfiguredEmailSender().send_email(
        to_email="a@b.test", subject="Hi", body="Body"
    )
    sms_res = await UnconfiguredSmsSender().send_sms(
        to_phone="+919999999999", message="OTP 123456"
    )
    push_res = await UnconfiguredPushSender().send_push(
        token="ExponentPushToken[abc]", platform="android", title="T", body="B"
    )
    assert email_res.delivered is False
    assert sms_res.delivered is False
    assert push_res.delivered is False

    # ExpoPushSender ok + DeviceNotRegistered.
    def _expo_handler(request: httpx.Request) -> httpx.Response:
        if "dead" in request.content.decode():
            return httpx.Response(
                200,
                json={
                    "data": {
                        "status": "error",
                        "details": {"error": "DeviceNotRegistered"},
                    }
                },
            )
        return httpx.Response(200, json={"data": {"status": "ok"}})

    expo = ExpoPushSender(transport=httpx.MockTransport(_expo_handler))
    ok = await expo.send_push(
        token="ExponentPushToken[ok]", platform="android", title="Hi", body="Go"
    )
    bad = await expo.send_push(
        token="ExponentPushToken[dead]", platform="ios", title="Hi", body="Go"
    )
    assert ok.delivered is True
    assert bad.delivered is False
    assert bad.invalid_token is True

    # MSG91 DLT template enforcement.
    msg91 = Msg91SmsSender(
        auth_key="test-key",
        sender_id="CLUTCD",
        default_template_id=None,
        transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"type": "success"})),
    )
    missing_tmpl = await msg91.send_sms(to_phone="+919999999999", message="Test")
    assert missing_tmpl.delivered is False
    assert missing_tmpl.error == "dlt_template_required"
    sent_sms = await msg91.send_sms(
        to_phone="+919999999999", message="Test", template_id="DLT123"
    )
    assert sent_sms.delivered is True


@pytest.mark.asyncio
async def test_outbox_worker_runs_and_stops_gracefully() -> None:
    stop = asyncio.Event()
    calls = 0

    async def _dispatch() -> None:
        nonlocal calls
        calls += 1
        stop.set()

    await run_forever(stop=stop, interval_seconds=5, retry_seconds=1, dispatch=_dispatch)
    assert calls == 1


@pytest.mark.asyncio
async def test_outbox_dispatcher_disables_invalid_tokens_and_ignores_financial_topics(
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
    dead_dev = DeviceToken(
        user_id=user.id,
        token="tok-dead-3",
        platform="android",
        enabled=True,
    )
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
            dead_dev,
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

    push = RecordingPushSender(
        fail_tokens={"tok-fail-2"}, invalid_tokens={"tok-dead-3"}
    )
    result = await dispatch_notification_outbox(db_session, push_sender=push)
    assert result.claimed == 2
    assert result.published == 1
    assert result.retried == 1
    assert result.dead_lettered == 0

    await db_session.refresh(notif_event)
    await db_session.refresh(financial_event)
    await db_session.refresh(bad_event)
    await db_session.refresh(dead_dev)
    assert notif_event.published_at is not None
    assert financial_event.published_at is None
    assert financial_event.attempts == 0
    assert bad_event.published_at is None
    assert bad_event.last_error == "invalid_notification_payload"
    assert dead_dev.enabled is False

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
    assert summary.tokens_attempted == 2  # dead_dev was disabled
    assert summary.tokens_delivered == 0
    assert summary.tokens_failed == 2
