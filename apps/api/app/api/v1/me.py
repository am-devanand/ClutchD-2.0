from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep
from app.core.errors import ApiError
from app.models import AuditLog, AuthSession, Booking, DeviceToken, Notification, Vehicle
from app.schemas import AccountDeleteIn, DeviceTokenIn, MeUpdate, UserOut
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


@router.get("/export")
async def export_my_data(auth: AuthDep, db: SessionDep) -> dict:
    """Return a DPDP-friendly JSON export of the caller's own account data.

    Never exposes password hashes, refresh token hashes, MFA secrets or other
    users' records.
    """
    vehicles = list(
        (
            await db.execute(
                select(Vehicle).where(Vehicle.owner_user_id == auth.user_id)
            )
        ).scalars()
    )
    bookings = list(
        (
            await db.execute(
                select(Booking)
                .where(Booking.customer_id == auth.user_id)
                .order_by(Booking.created_at.desc())
            )
        ).scalars()
    )
    notes = list(
        (
            await db.execute(
                select(Notification)
                .where(Notification.user_id == auth.user_id)
                .order_by(Notification.created_at.desc())
                .limit(200)
            )
        ).scalars()
    )
    return {
        "profile": user_payload(auth.user),
        "vehicles": [
            {
                "id": str(v.id),
                "make": v.make,
                "model": v.model,
                "year": v.year,
                "plate": v.plate_normalized,
                "fuel_type": v.fuel_type,
                "transmission": v.transmission,
            }
            for v in vehicles
        ],
        "bookings": [
            {
                "id": str(b.id),
                "status": b.status,
                "issue_tag": b.issue_tag,
                "service_id": b.service_id,
                "total_paise": b.total_paise,
                "currency": b.currency,
                "created_at": b.created_at.isoformat() if b.created_at else None,
            }
            for b in bookings
        ],
        "notifications": [
            {
                "id": str(n.id),
                "type": n.type,
                "title": n.title,
                "body": n.body,
                "created_at": n.created_at.isoformat() if n.created_at else None,
            }
            for n in notes
        ],
        "retention_note": (
            "Booking and payment records required for tax/audit compliance are "
            "retained in accordance with approved data-retention policy."
        ),
    }


@router.post("/delete-request")
async def request_account_deletion(
    payload: AccountDeleteIn, auth: AuthDep, db: SessionDep
) -> dict:
    """Deactivate the caller's account and revoke all active sessions.

    Legally required booking/payment ledger rows are retained for audit and
    tax compliance. Requires explicit ``confirm: true``.
    """
    from sqlalchemy import update

    from app.db.base import utcnow

    if not payload.confirm:
        raise ApiError(
            "delete_confirmation_required",
            "Explicit confirmation is required to deactivate your account",
            status_code=422,
        )
    now = utcnow()
    auth.user.is_active = False
    await db.execute(
        update(AuthSession)
        .where(AuthSession.user_id == auth.user_id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason="account_deletion_requested")
    )
    db.add(
        AuditLog(
            actor_user_id=auth.user_id,
            action="account.deletion_requested",
            entity_type="user",
            entity_id=str(auth.user_id),
            payload={"reason": (payload.reason or "").strip()[:500] or None},
        )
    )
    await db.commit()
    return {
        "status": "deactivated",
        "sessions_revoked": True,
        "ledger_retained_for_compliance": True,
    }
