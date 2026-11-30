from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep
from app.core.errors import ApiError
from app.models import AuthSession, DeviceToken, Notification
from app.schemas import DeviceTokenIn, MeUpdate, UserOut
from app.services.auth import user_payload

router = APIRouter(prefix="/me", tags=["me"])


@router.get("", response_model=UserOut)
async def me(auth: AuthDep) -> UserOut:
    return UserOut(**user_payload(auth.user))


@router.patch("", response_model=UserOut)
async def update_me(payload: MeUpdate, auth: AuthDep, db: SessionDep) -> UserOut:
    user = auth.user
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    await db.commit()
    return UserOut(**user_payload(user))


@router.get("/notifications")
async def notifications(
    auth: AuthDep, db: SessionDep, limit: int = 50
) -> list[dict]:
    result = await db.execute(
        select(Notification)
        .where(Notification.user_id == auth.user_id)
        .order_by(Notification.created_at.desc())
        .limit(min(max(limit, 1), 100))
    )
    return [
        {
            "id": item.id,
            "type": item.type,
            "title": item.title,
            "body": item.body,
            "booking_id": item.booking_id,
            "read": item.read_at is not None,
            "created_at": item.created_at,
        }
        for item in result.scalars()
    ]


@router.post("/notifications/{notification_id}/read", status_code=204)
async def mark_read(
    notification_id: UUID, auth: AuthDep, db: SessionDep
) -> None:
    from app.db.base import utcnow

    notification = await db.get(Notification, notification_id)
    if notification is None or str(notification.user_id) != str(auth.user_id):
        raise ApiError("not_found", "Notification not found", status_code=404)
    if notification.read_at is None:
        notification.read_at = utcnow()
        await db.commit()


@router.post("/notifications/read-all", status_code=204)
async def mark_all_read(auth: AuthDep, db: SessionDep) -> None:
    from sqlalchemy import update

    from app.db.base import utcnow

    await db.execute(
        update(Notification)
        .where(Notification.user_id == auth.user_id, Notification.read_at.is_(None))
        .values(read_at=utcnow())
    )
    await db.commit()


@router.post("/device-tokens", status_code=201)
async def register_device(
    payload: DeviceTokenIn, auth: AuthDep, db: SessionDep
) -> dict:
    existing = await db.execute(
        select(DeviceToken).where(DeviceToken.token == payload.token)
    )
    token = existing.scalar_one_or_none()
    if token is None:
        token = DeviceToken(
            user_id=auth.user_id, token=payload.token, platform=payload.platform
        )
        db.add(token)
    else:
        token.user_id = auth.user_id
        token.platform = payload.platform
        token.enabled = True
    await db.commit()
    return {"id": token.id}


@router.delete("/device-tokens/{token_id}", status_code=204)
async def delete_device(
    token_id: UUID, auth: AuthDep, db: SessionDep
) -> None:
    token = await db.get(DeviceToken, token_id)
    if token is None or str(token.user_id) != str(auth.user_id):
        raise ApiError("not_found", "Device token not found", status_code=404)
    await db.delete(token)
    await db.commit()


@router.get("/sessions")
async def sessions(auth: AuthDep, db: SessionDep) -> list[dict]:
    result = await db.execute(
        select(AuthSession)
        .where(
            AuthSession.user_id == auth.user_id,
            AuthSession.revoked_at.is_(None),
        )
        .order_by(AuthSession.created_at.desc())
    )
    return [
        {
            "id": item.id,
            "current": str(item.id) == auth.session_id,
            "user_agent": item.user_agent,
            "ip_address": item.ip_address,
            "created_at": item.created_at,
            "expires_at": item.expires_at,
        }
        for item in result.scalars()
    ]


@router.delete("/sessions/{session_id}", status_code=204)
async def revoke_session(
    session_id: UUID, auth: AuthDep, db: SessionDep
) -> None:
    session = await db.get(AuthSession, session_id)
    if session is None or str(session.user_id) != str(auth.user_id):
        raise ApiError("not_found", "Session not found", status_code=404)
    from app.db.base import utcnow

    session.revoked_at = utcnow()
    session.revoked_reason = "user_revoked"
    await db.commit()
