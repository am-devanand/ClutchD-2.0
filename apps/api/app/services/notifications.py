"""Adapter-based notification delivery (email, India DLT SMS, push).

External provider credentials are intentionally NOT baked into code. Dev and
tests use explicit recording adapters; production callers fail closed when no
real provider adapter is configured.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import DeviceToken, Notification


@dataclass(frozen=True)
class DeliveryResult:
    delivered: bool
    provider: str
    error: str | None = None


class EmailSender(Protocol):
    async def send_email(
        self, *, to_email: str, subject: str, body: str
    ) -> DeliveryResult: ...


class SmsSender(Protocol):
    async def send_sms(
        self, *, to_phone: str, message: str, template_id: str | None = None
    ) -> DeliveryResult: ...


class PushSender(Protocol):
    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult: ...


@dataclass
class RecordingEmailSender:
    sent: list[dict[str, str]] = field(default_factory=list)

    async def send_email(
        self, *, to_email: str, subject: str, body: str
    ) -> DeliveryResult:
        self.sent.append({"to_email": to_email, "subject": subject, "body": body})
        return DeliveryResult(delivered=True, provider="recording")


@dataclass
class RecordingSmsSender:
    sent: list[dict[str, str | None]] = field(default_factory=list)

    async def send_sms(
        self, *, to_phone: str, message: str, template_id: str | None = None
    ) -> DeliveryResult:
        self.sent.append(
            {
                "to_phone": to_phone,
                "message": message,
                "template_id": template_id,
            }
        )
        return DeliveryResult(delivered=True, provider="recording")


@dataclass
class RecordingPushSender:
    sent: list[dict[str, str]] = field(default_factory=list)
    fail_tokens: set[str] = field(default_factory=set)

    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult:
        if token in self.fail_tokens:
            return DeliveryResult(
                delivered=False, provider="recording", error="token_failed"
            )
        self.sent.append(
            {
                "token": token,
                "platform": platform,
                "title": title,
                "body": body,
            }
        )
        return DeliveryResult(delivered=True, provider="recording")


class UnconfiguredPushSender:
    """Fail-closed default when FCM/Expo push credentials are not configured."""

    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult:
        return DeliveryResult(
            delivered=False, provider="unconfigured", error="push_not_configured"
        )


@dataclass(frozen=True)
class NotificationDispatchSummary:
    notification_id: uuid.UUID
    tokens_attempted: int
    tokens_delivered: int
    tokens_failed: int


async def persist_and_notify_user(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    kind: str,
    title: str,
    body: str,
    booking_id: uuid.UUID | None = None,
    push_sender: PushSender | None = None,
) -> NotificationDispatchSummary:
    """Persist an in-app ``Notification`` and honestly attempt push delivery."""
    note = Notification(
        user_id=user_id,
        type=kind[:32],
        title=title[:120],
        body=body[:500],
        booking_id=booking_id,
    )
    db.add(note)
    await db.flush()

    sender = push_sender or UnconfiguredPushSender()
    tokens = list(
        (
            await db.execute(
                select(DeviceToken).where(
                    DeviceToken.user_id == user_id,
                    DeviceToken.enabled.is_(True),
                )
            )
        ).scalars()
    )
    delivered = 0
    failed = 0
    for device in tokens:
        result = await sender.send_push(
            token=device.token,
            platform=device.platform,
            title=note.title,
            body=note.body,
        )
        if result.delivered:
            delivered += 1
        else:
            failed += 1
    return NotificationDispatchSummary(
        notification_id=note.id,
        tokens_attempted=len(tokens),
        tokens_delivered=delivered,
        tokens_failed=failed,
    )
