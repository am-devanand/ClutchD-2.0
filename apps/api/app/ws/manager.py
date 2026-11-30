"""In-process WebSocket fan-out for booking tracking.

Production note: with more than one API worker each process only knows its own
connections. V1 shipped this single-process manager as if it were realtime for
everyone. V2 documents the limitation and will bridge processes through Redis
pub/sub in the infrastructure phase; the interface below stays the same.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict

from fastapi import WebSocket


class ConnectionManager:
    def __init__(self) -> None:
        self._rooms: dict[str, set[WebSocket]] = defaultdict(set)
        self._lock = asyncio.Lock()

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

    async def broadcast(self, booking_id: str, payload: dict) -> None:
        room = list(self._rooms.get(booking_id, ()))
        dead: list[WebSocket] = []
        for socket in room:
            try:
                await socket.send_json(payload)
            except Exception:
                dead.append(socket)
        for socket in dead:
            await self.disconnect(booking_id, socket)


manager = ConnectionManager()
