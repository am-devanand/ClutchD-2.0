from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select

from app.api.deps import SessionDep, require_roles
from app.core.errors import ApiError
from app.models import (
    AuditLog,
    Booking,
    OutboxEvent,
    Payment,
    Provider,
    ProviderKYCDocument,
    RoleAssignment,
    User,
)
from app.schemas import KycReviewIn, ProviderOut, ProviderVerifyIn, RoleChangeIn
from app.services import providers as provider_service
from app.services.payments import (
    TOPIC_MANUAL_SETTLEMENT_CONFLICT,
    TOPIC_RECONCILIATION_REQUIRED,
    TOPIC_REFUND_REQUIRED,
)

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_roles("admin"))])


async def _audit(
    db, *, actor_id, action: str, entity_type: str, entity_id=None, payload=None, ip=None
):
    db.add(
        AuditLog(
            actor_user_id=actor_id,
            action=action,
            entity_type=entity_type,
            entity_id=str(entity_id) if entity_id else None,
            payload=payload,
            ip_address=ip,
        )
    )


@router.get("/stats")
async def stats(db: SessionDep) -> dict:
    async def count(model) -> int:
        result = await db.execute(select(func.count()).select_from(model))
        return int(result.scalar() or 0)

    revenue = await db.execute(
        select(func.coalesce(func.sum(Payment.amount_paise), 0)).where(
            Payment.status == "captured"
        )
    )
    return {
        "users": await count(User),
        "providers": await count(Provider),
        "verified_providers": int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Provider)
                    .where(Provider.verified.is_(True))
                )
            ).scalar()
            or 0
        ),
        "bookings": await count(Booking),
        "open_bookings": int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Booking)
                    .where(
                        Booking.status.in_(
                            [
                                "searching",
                                "assigned",
                                "en_route",
                                "in_progress",
                                "payment_pending",
                            ]
                        )
                    )
                )
            ).scalar()
            or 0
        ),
        "captured_revenue_paise": int(revenue.scalar() or 0),
    }


@router.get("/payments/reconciliation")
async def payment_reconciliation_queue(
    db: SessionDep,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict:
    """Authorized view of payments that need human financial reconciliation.

    Covers retained legacy settlements whose real gateway amount is unknown or
    differs from the invoice, extra gateway charges awaiting refund, and any
    row explicitly flagged for manual review. The outbox entries carry the
    durable instruction payload; this endpoint never performs a refund.
    """
    payment_rows = (
        await db.execute(
            select(Payment)
            .where(
                or_(
                    Payment.manual_reconciliation_required.is_(True),
                    Payment.status.in_(("refund_pending", "refunded")),
                )
            )
            .order_by(Payment.created_at.desc())
            .limit(limit)
        )
    ).scalars()
    outbox_rows = (
        await db.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.topic.in_(
                    (
                        TOPIC_REFUND_REQUIRED,
                        TOPIC_RECONCILIATION_REQUIRED,
                        TOPIC_MANUAL_SETTLEMENT_CONFLICT,
                    )
                )
            )
            .order_by(OutboxEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars()
    return {
        "payments": [
            {
                "id": item.id,
                "booking_id": item.booking_id,
                "method": item.method,
                "status": item.status,
                "amount_paise": item.amount_paise,
                "currency": item.currency,
                "gateway_order_id": item.gateway_order_id,
                "gateway_payment_id": item.gateway_payment_id,
                "gateway_amount_paise": item.gateway_amount_paise,
                "gateway_currency": item.gateway_currency,
                "gateway_captured_at": item.gateway_captured_at,
                "manual_reference": item.manual_reference,
                "manual_reconciliation_required": (
                    item.manual_reconciliation_required
                ),
                "failure_reason": item.failure_reason,
                "captured_at": item.captured_at,
                "refunded_at": item.refunded_at,
                "created_at": item.created_at,
            }
            for item in payment_rows
        ],
        "outbox": [
            {
                "id": item.id,
                "topic": item.topic,
                "dedupe_key": item.dedupe_key,
                "payload": item.payload,
                "created_at": item.created_at,
                "published_at": item.published_at,
            }
            for item in outbox_rows
        ],
    }


@router.get("/payments/qr-pending")
async def qr_pending_settlements(
    db: SessionDep,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict]:
    """QR intents that await an admin-verified settlement.

    Only the server-owned invoice amount is returned. Confirmation requires the
    admin to supply that exact amount plus the UPI/bank reference, and the
    payment service records durable audit evidence. This endpoint never moves
    money.
    """
    rows = (
        await db.execute(
            select(Payment, Booking)
            .join(Booking, Booking.id == Payment.booking_id)
            .where(
                Payment.method == "qr",
                Payment.status.in_(("created", "pending")),
            )
            .order_by(Payment.created_at.asc())
            .limit(limit)
        )
    ).all()
    return [
        {
            "id": payment.id,
            "booking_id": payment.booking_id,
            "status": payment.status,
            "amount_paise": payment.amount_paise,
            "currency": payment.currency,
            "booking_total_paise": booking.total_paise,
            "booking_currency": booking.currency,
            "booking_status": booking.status,
            "created_at": payment.created_at,
        }
        for payment, booking in rows
    ]


@router.get("/providers")
async def list_providers(
    db: SessionDep,
    status: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict]:
    query = select(Provider).order_by(Provider.created_at.desc()).limit(limit)
    if status:
        query = query.where(Provider.status == status)
    result = await db.execute(query)
    return [
        {
            **provider_service.provider_payload(item),
            "pending_kyc": 0,
        }
        for item in result.scalars().unique()
    ]


@router.post("/providers/{provider_id}/verify", response_model=ProviderOut)
async def verify_provider(
    provider_id: UUID,
    payload: ProviderVerifyIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> ProviderOut:
    provider = await db.get(Provider, provider_id)
    if provider is None:
        raise ApiError("not_found", "Provider not found", status_code=404)
    if payload.verified:
        approved = await db.execute(
            select(func.count())
            .select_from(ProviderKYCDocument)
            .where(
                ProviderKYCDocument.provider_id == provider.id,
                ProviderKYCDocument.status == "approved",
            )
        )
        if int(approved.scalar() or 0) == 0:
            raise ApiError(
                "kyc_required",
                "Approve at least one KYC document before verifying the provider",
                status_code=409,
            )
    provider = await provider_service.set_verification(
        db, provider, verified=payload.verified, actor_id=auth.user_id
    )
    await _audit(
        db,
        actor_id=auth.user_id,
        action="provider.verify" if payload.verified else "provider.unverify",
        entity_type="provider",
        entity_id=provider.id,
        payload={"note": payload.note},
    )
    await db.commit()
    return ProviderOut(**provider_service.provider_payload(provider))


@router.get("/kyc")
async def pending_kyc(
    db: SessionDep, status: str = "pending", limit: int = Query(default=50, ge=1, le=200)
) -> list[dict]:
    result = await db.execute(
        select(ProviderKYCDocument)
        .where(ProviderKYCDocument.status == status)
        .order_by(ProviderKYCDocument.created_at.asc())
        .limit(limit)
    )
    return [
        {
            "id": doc.id,
            "provider_id": doc.provider_id,
            "document_type": doc.document_type,
            "identifier_masked": doc.identifier_masked,
            # Legacy rows may still carry a client-supplied key, but it is not
            # evidence of an uploaded document and is never shown as proof.
            "status": doc.status,
            "created_at": doc.created_at,
        }
        for doc in result.scalars()
    ]


@router.post("/kyc/{document_id}/review")
async def review_kyc(
    document_id: UUID,
    payload: KycReviewIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    document = await db.get(ProviderKYCDocument, document_id)
    if document is None:
        raise ApiError("not_found", "Document not found", status_code=404)
    await provider_service.review_kyc(
        db,
        document,
        status=payload.status,
        notes=payload.notes,
        reviewer_id=auth.user_id,
    )
    await _audit(
        db,
        actor_id=auth.user_id,
        action=f"kyc.{payload.status}",
        entity_type="kyc_document",
        entity_id=document.id,
        payload={"notes": payload.notes},
    )
    await db.commit()
    return {"id": document.id, "status": document.status}


@router.get("/bookings")
async def list_bookings(
    db: SessionDep,
    status: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict]:
    query = select(Booking).order_by(Booking.created_at.desc()).limit(limit)
    if status:
        query = query.where(Booking.status == status)
    result = await db.execute(query)
    return [
        {
            "id": item.id,
            "status": item.status,
            "customer_id": item.customer_id,
            "provider_id": item.provider_id,
            "total_paise": item.total_paise,
            "issue_tag": item.issue_tag,
            "created_at": item.created_at,
        }
        for item in result.scalars()
    ]


@router.post("/users/{user_id}/roles")
async def change_role(
    user_id: UUID,
    payload: RoleChangeIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    if str(user_id) == str(auth.user_id) and payload.role == "admin" and not payload.grant:
        raise ApiError("self_lockout", "You cannot revoke your own admin role", status_code=409)
    user = await db.get(User, user_id)
    if user is None:
        raise ApiError("not_found", "User not found", status_code=404)

    current = {assignment.role for assignment in user.roles}
    if payload.grant and payload.role not in current:
        user.roles.append(RoleAssignment(role=payload.role))
    elif not payload.grant and payload.role in current:
        for assignment in list(user.roles):
            if assignment.role == payload.role:
                user.roles.remove(assignment)

    await _audit(
        db,
        actor_id=auth.user_id,
        action="role.grant" if payload.grant else "role.revoke",
        entity_type="user",
        entity_id=user.id,
        payload={"role": payload.role},
        ip=None,
    )
    await db.commit()
    return {"user_id": user.id, "roles": sorted({a.role for a in user.roles})}


@router.get("/audit")
async def audit_log(
    db: SessionDep, limit: int = Query(default=100, ge=1, le=500)
) -> list[dict]:
    result = await db.execute(
        select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit)
    )
    return [
        {
            "id": item.id,
            "actor_user_id": item.actor_user_id,
            "action": item.action,
            "entity_type": item.entity_type,
            "entity_id": item.entity_id,
            "payload": item.payload,
            "created_at": item.created_at,
        }
        for item in result.scalars()
    ]
