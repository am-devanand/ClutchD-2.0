"""Adapter-based notification delivery (email, India DLT SMS, push).

External provider credentials are intentionally NOT baked into code. Dev and
tests use explicit recording adapters; unconfigured backends fail closed
(``delivered=False``) and never fabricate delivery success.
"""

from __future__ import annotations

import asyncio
import smtplib
import uuid
from dataclasses import dataclass, field
from email.message import EmailMessage
from typing import Protocol

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.models import DeviceToken, Notification

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
MSG91_FLOW_URL = "https://control.msg91.com/api/v5/flow/"


@dataclass(frozen=True)
class DeliveryResult:
    delivered: bool
    provider: str
    error: str | None = None
    invalid_token: bool = False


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
    invalid_tokens: set[str] = field(default_factory=set)

    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult:
        if token in self.invalid_tokens:
            return DeliveryResult(
                delivered=False,
                provider="recording",
                error="DeviceNotRegistered",
                invalid_token=True,
            )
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


class UnconfiguredEmailSender:
    """Fail-closed default when SMTP credentials are not configured."""

    async def send_email(
        self, *, to_email: str, subject: str, body: str
    ) -> DeliveryResult:
        return DeliveryResult(
            delivered=False, provider="unconfigured", error="email_not_configured"
        )


class UnconfiguredSmsSender:
    """Fail-closed default when India DLT SMS credentials are not configured."""

    async def send_sms(
        self, *, to_phone: str, message: str, template_id: str | None = None
    ) -> DeliveryResult:
        return DeliveryResult(
            delivered=False, provider="unconfigured", error="sms_not_configured"
        )


class UnconfiguredPushSender:
    """Fail-closed default when Expo/FCM push credentials are not configured."""

    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult:
        return DeliveryResult(
            delivered=False, provider="unconfigured", error="push_not_configured"
        )


class SmtpEmailSender:
    """Transactional email adapter over STARTTLS SMTP."""

    def __init__(
        self,
        *,
        host: str,
        port: int = 587,
        username: str | None = None,
        password: str | None = None,
        from_email: str = "no-reply@clutchd.in",
    ) -> None:
        self._host = host
        self._port = port
        self._username = username
        self._password = password
        self._from_email = from_email

    def _send_sync(self, to_email: str, subject: str, body: str) -> None:
        msg = EmailMessage()
        msg["From"] = self._from_email
        msg["To"] = to_email
        msg["Subject"] = subject
        msg.set_content(body)
        with smtplib.SMTP(self._host, self._port, timeout=10) as client:
            client.starttls()
            if self._username and self._password:
                client.login(self._username, self._password)
            client.send_message(msg)

    async def send_email(
        self, *, to_email: str, subject: str, body: str
    ) -> DeliveryResult:
        try:
            await asyncio.to_thread(self._send_sync, to_email, subject, body)
        except Exception as exc:
            return DeliveryResult(
                delivered=False, provider="smtp", error=type(exc).__name__
            )
        return DeliveryResult(delivered=True, provider="smtp")


class Msg91SmsSender:
    """India DLT-compliant SMS adapter via MSG91 Flow API."""

    def __init__(
        self,
        *,
        auth_key: str,
        sender_id: str,
        default_template_id: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._auth_key = auth_key
        self._sender_id = sender_id
        self._default_template_id = default_template_id
        self._transport = transport

    async def send_sms(
        self, *, to_phone: str, message: str, template_id: str | None = None
    ) -> DeliveryResult:
        tmpl = template_id or self._default_template_id
        if not tmpl:
            return DeliveryResult(
                delivered=False, provider="msg91", error="dlt_template_required"
            )
        payload = {
            "template_id": tmpl,
            "sender": self._sender_id,
            "recipients": [{"mobiles": to_phone.lstrip("+"), "message": message}],
        }
        headers = {"authkey": self._auth_key, "content-type": "application/json"}
        try:
            async with httpx.AsyncClient(
                timeout=10.0, transport=self._transport
            ) as client:
                response = await client.post(
                    MSG91_FLOW_URL, json=payload, headers=headers
                )
        except httpx.HTTPError as exc:
            return DeliveryResult(
                delivered=False, provider="msg91", error=type(exc).__name__
            )
        if response.status_code >= 300:
            return DeliveryResult(
                delivered=False,
                provider="msg91",
                error=f"http_{response.status_code}",
            )
        return DeliveryResult(delivered=True, provider="msg91")


class ExpoPushSender:
    """Concrete Expo Push API adapter for Android/iOS native devices."""

    def __init__(
        self,
        *,
        access_token: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._access_token = access_token
        self._transport = transport

    async def send_push(
        self, *, token: str, platform: str, title: str, body: str
    ) -> DeliveryResult:
        headers = {"content-type": "application/json", "accept": "application/json"}
        if self._access_token:
            headers["authorization"] = f"Bearer {self._access_token}"
        payload = {"to": token, "title": title, "body": body, "sound": "default"}
        try:
            async with httpx.AsyncClient(
                timeout=10.0, transport=self._transport
            ) as client:
                response = await client.post(
                    EXPO_PUSH_URL, json=payload, headers=headers
                )
        except httpx.HTTPError as exc:
            return DeliveryResult(
                delivered=False, provider="expo", error=type(exc).__name__
            )
        if response.status_code >= 300:
            return DeliveryResult(
                delivered=False,
                provider="expo",
                error=f"http_{response.status_code}",
            )
        try:
            data = response.json().get("data", {})
        except ValueError:
            return DeliveryResult(
                delivered=False, provider="expo", error="invalid_json"
            )
        status = data.get("status") if isinstance(data, dict) else None
        if status == "ok":
            return DeliveryResult(delivered=True, provider="expo")
        details = data.get("details", {}) if isinstance(data, dict) else {}
        err_code = details.get("error") if isinstance(details, dict) else None
        return DeliveryResult(
            delivered=False,
            provider="expo",
            error=str(err_code or "ticket_error"),
            invalid_token=(err_code == "DeviceNotRegistered"),
        )


def get_email_sender(settings: Settings | None = None) -> EmailSender:
    cfg = settings or get_settings()
    if cfg.email_backend == "smtp" and cfg.smtp_host:
        return SmtpEmailSender(
            host=cfg.smtp_host,
            port=cfg.smtp_port,
            username=cfg.smtp_username,
            password=cfg.smtp_password,
            from_email=cfg.email_from,
        )
    return UnconfiguredEmailSender()


def get_sms_sender(settings: Settings | None = None) -> SmsSender:
    cfg = settings or get_settings()
    if cfg.sms_backend == "msg91" and cfg.msg91_auth_key and cfg.msg91_sender_id:
        return Msg91SmsSender(
            auth_key=cfg.msg91_auth_key,
            sender_id=cfg.msg91_sender_id,
            default_template_id=cfg.msg91_template_id,
        )
    return UnconfiguredSmsSender()


def get_push_sender(settings: Settings | None = None) -> PushSender:
    cfg = settings or get_settings()
    if cfg.push_backend == "expo":
        return ExpoPushSender(access_token=cfg.expo_access_token)
    return UnconfiguredPushSender()


@dataclass(frozen=True)
class NotificationDispatchSummary:
    notification_id: uuid.UUID
    tokens_attempted: int
    tokens_delivered: int
    tokens_failed: int
    tokens_disabled: int = 0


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
    """Persist an in-app ``Notification`` and honestly attempt push delivery.

    Tokens returning ``invalid_token=True`` (e.g. ``DeviceNotRegistered``) are
    disabled automatically so subsequent notifications do not keep retrying them.
    """
    note = Notification(
        user_id=user_id,
        type=kind[:32],
        title=title[:120],
        body=body[:500],
        booking_id=booking_id,
    )
    db.add(note)
    await db.flush()

    sender = push_sender or get_push_sender()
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
    disabled = 0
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
            if result.invalid_token:
                device.enabled = False
                disabled += 1
    return NotificationDispatchSummary(
        notification_id=note.id,
        tokens_attempted=len(tokens),
        tokens_delivered=delivered,
        tokens_failed=failed,
        tokens_disabled=disabled,
    )
