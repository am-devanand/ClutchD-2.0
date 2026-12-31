"""WebSocket fan-out for booking tracking with optional Redis pub/sub bridge.

In single-worker/local mode (``redis_url == "memory://"``), broadcasts stay
in-process. When Redis pub/sub is enabled, every broadcast publishes onto the
booking channel so all API workers deliver updates to their connected sockets
without duplicate local delivery.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections import defaultdict
from typing import Protocol

from fastapi import WebSocket

logger = logging.getLogger("clutchd.ws.manager")

CHANNEL_PREFIX = "clutchd:booking:"


class PubSubTransport(Protocol):
    async def publish(self, channel: str, message: str) -> None: ...


class ConnectionManager:
    def __init__(self, *, instance_id: str | None = None) -> None:
        self._instance_id = instance_id or uuid.uuid4().hex
        self._rooms: dict[str, set[WebSocket]] = defaultdict(set)
        self._lock = asyncio.Lock()
        self._publisher: PubSubTransport | None = None

    def set_publisher(self, publisher: PubSubTransport | None) -> None:
        """Attach an async pub/sub publisher (Redis client or test double)."""
        self._publisher = publisher

    async def connect(self, booking_id: str, websocket: WebSocket) -> None:
        async with self._lock:
            self._rooms[booking_id].add(websocket)

    async def disconnect(self, booking_id: str, websocket: WebSocket) -> None:
        async with self._lock:
            room = self._rooms.get(booking_id)
            if room is not None:
                room.discard(websocket)
                if not room:
                    self._rooms.pop(booking_id, None)

    async def _broadcast_local(self, booking_id: str, payload: dict) -> int:
        room = list(self._rooms.get(booking_id, ()))
        dead: list[WebSocket] = []
        delivered = 0
        for socket in room:
            try:
                await socket.send_json(payload)
                delivered += 1
            except Exception:
                dead.append(socket)
        for socket in dead:
            await self.disconnect(booking_id, socket)
        return delivered

    async def handle_pubsub_message(self, channel: str, raw_message: str) -> int:
        """Deliver a pub/sub message originating from another API worker."""
        if not channel.startswith(CHANNEL_PREFIX):
            return 0
        try:
            envelope = json.loads(raw_message)
        except (TypeError, ValueError):
            logger.warning("ws_pubsub_invalid_json", extra={"channel": channel})
            return 0
        if not isinstance(envelope, dict):
            return 0
        if envelope.get("origin") == self._instance_id:
            return 0
        payload = envelope.get("payload")
        if not isinstance(payload, dict):
            return 0
        booking_id = channel[len(CHANNEL_PREFIX) :]
        return await self._broadcast_local(booking_id, payload)

    async def broadcast(self, booking_id: str, payload: dict) -> None:
        await self._broadcast_local(booking_id, payload)
        if self._publisher is not None:
            envelope = json.dumps(
                {"origin": self._instance_id, "payload": payload}
            )
            try:
                await self._publisher.publish(
                    f"{CHANNEL_PREFIX}{booking_id}", envelope
                )
            except Exception as exc:
                logger.warning(
                    "ws_pubsub_publish_failed",
                    extra={
                        "booking_id": booking_id,
                        "error_type": type(exc).__name__,
                    },
                )


manager = ConnectionManager()
