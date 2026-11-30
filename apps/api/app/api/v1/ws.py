from __future__ import annotations

import uuid
from uuid import UUID

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from app.core.config import get_settings
from app.core.security import decode_access_token
from app.db.session import get_session_factory
from app.models import Booking, Provider, ProviderMember
from app.services.auth import active_session
from app.ws.manager import manager

router = APIRouter()


def _token_from_ws(websocket: WebSocket) -> str | None:
    protocols = [
        item.strip()
        for item in websocket.headers.get("sec-websocket-protocol", "").split(",")
        if item.strip()
    ]
    # Preferred: subprotocol list ["bearer", "<jwt>"] so the token never
    # appears in URL/access logs like V1's query-string tokens.
    if len(protocols) >= 2 and protocols[0] == "bearer":
        return protocols[1]
    return websocket.cookies.get(get_settings().access_cookie_name)


async def _may_watch(db, booking: Booking, user_id) -> bool:
    if str(booking.customer_id) == str(user_id):
        return True
    if booking.provider_id is None:
        return False
    provider = await db.get(Provider, booking.provider_id)
    if provider is not None and str(provider.owner_user_id) == str(user_id):
        return True
    member = await db.execute(
        select(ProviderMember).where(
            ProviderMember.provider_id == booking.provider_id,
            ProviderMember.user_id == user_id,
        )
    )
    return member.scalar_one_or_none() is not None


@router.websocket("/ws/bookings/{booking_id}")
async def booking_tracking(websocket: WebSocket, booking_id: UUID) -> None:
    token = _token_from_ws(websocket)
    payload = decode_access_token(token) if token else None
    if payload is None:
        await websocket.close(code=4401)
        return

    async with get_session_factory()() as db:
        try:
            session_id = uuid.UUID(str(payload.get("sid")))
            user_id = uuid.UUID(str(payload.get("sub")))
        except (TypeError, ValueError):
            await websocket.close(code=4401)
            return
        if await active_session(db, session_id) is None:
            await websocket.close(code=4401)
            return
        booking = await db.get(Booking, booking_id)
        if booking is None or not await _may_watch(db, booking, user_id):
            await websocket.close(code=4403)
            return
        snapshot = {
            "status": booking.status,
            "provider_id": str(booking.provider_id) if booking.provider_id else None,
        }

    await websocket.accept(subprotocol="bearer")
    await manager.connect(str(booking_id), websocket)
    await websocket.send_json({"type": "booking.snapshot", "payload": snapshot})
    try:
        while True:
            # Clients send a heartbeat every 25s; anything else is ignored.
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        await manager.disconnect(str(booking_id), websocket)
