"""WebSocket fan-out for booking tracking with optional Redis pub/sub bridge.

In single-worker/local mode (``redis_url == "memory://"``), broadcasts stay
in-process. When Redis pub/sub is enabled, every API worker connects both a
publisher and a pattern-subscribed listener task so booking updates published
by worker A reach sockets connected to worker B without echoing back to A.
"""

from __future__ import annotations

import asyncio
import contextlib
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
        self._redis = None
        self._pubsub = None
        self._listener_task: asyncio.Task | None = None

    def set_publisher(self, publisher: PubSubTransport | None) -> None:
        """Attach an async pub/sub publisher (Redis client or test double)."""
        self._publisher = publisher

    async def start_redis_pubsub(self, redis_url: str) -> bool:
        """Connect Redis publisher + background subscriber when configured."""
        url = (redis_url or "").strip()
        if not url or url.startswith("memory://"):
            return False
        if self._listener_task is not None and not self._listener_task.done():
            return True
        import redis.asyncio as aioredis

        client = aioredis.from_url(url, decode_responses=True)
        pubsub = client.pubsub()
        await pubsub.psubscribe(f"{CHANNEL_PREFIX}*")
        self._redis = client
        self._pubsub = pubsub
        self._publisher = client
        self._listener_task = asyncio.create_task(
            self._listen_loop(pubsub), name=f"ws-pubsub-{self._instance_id[:8]}"
        )
        logger.info("ws_pubsub_started", extra={"instance_id": self._instance_id})
        return True

    async def _listen_loop(self, pubsub) -> None:
        try:
            async for message in pubsub.listen():
                if message.get("type") != "pmessage":
                    continue
                channel = str(message.get("channel") or "")
                data = str(message.get("data") or "")
                await self.handle_pubsub_message(channel, data)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "ws_pubsub_listener_stopped",
                extra={"error_type": type(exc).__name__},
            )

    async def stop_redis_pubsub(self) -> None:
        """Cancel the listener task and close Redis pub/sub cleanly."""
        task = self._listener_task
        self._listener_task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if self._pubsub is not None:
            with contextlib.suppress(Exception):
                await self._pubsub.punsubscribe(f"{CHANNEL_PREFIX}*")
                await self._pubsub.aclose()
            self._pubsub = None
        if self._redis is not None:
            with contextlib.suppress(Exception):
                await self._redis.aclose()
            self._redis = None
        self._publisher = None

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
