from __future__ import annotations

import uuid
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import func, or_, select

from app.api.deps import SessionDep, require_roles
from app.core.errors import ApiError
from app.models import (
    AuditLog,
    Booking,
    BookingEvent,
    BookingOffer,
    OutboxEvent,
    Payment,
    PaymentWebhookEvent,
    Provider,
    ProviderKYCDocument,
    RoleAssignment,
    User,
)
from app.schemas import (
    BookingOverrideIn,
    KycReviewIn,
    PaymentRefundIn,
    ProviderOut,
    ProviderPenaltyIn,
    ProviderVerifyIn,
    RoleChangeIn,
)
from app.services import bookings as booking_service
from app.services import kyc as kyc_service
from app.services import kyc_preview
from app.services import providers as provider_service
from app.services.kyc_storage import get_kyc_object_store
from app.services.payments import (
    TOPIC_MANUAL_REFERENCE_DUPLICATE,
    TOPIC_MANUAL_SETTLEMENT_CONFLICT,
    TOPIC_RECONCILIATION_REQUIRED,
    TOPIC_REFUND_REQUIRED,
    TOPIC_WEBHOOK_UNKNOWN_ORDER,
    TOPIC_WEBHOOK_UNMATCHED,
    daily_payment_summary,
    request_or_record_refund,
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


_INVESTIGATION_CATEGORIES = {
    TOPIC_WEBHOOK_UNMATCHED: "webhook_unmatched",
    TOPIC_WEBHOOK_UNKNOWN_ORDER: "webhook_unknown_order",
    TOPIC_MANUAL_REFERENCE_DUPLICATE: "manual_reference_duplicate",
}


def _safe_text(value, *, limit: int = 120) -> str | None:
    """Render an untrusted payload scalar as bounded display text."""
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned[:limit] or None


def _safe_uuid(value) -> uuid.UUID | None:
    if isinstance(value, uuid.UUID):
        return value
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except (ValueError, AttributeError):
        return None


def _safe_bool(value) -> bool | None:
    return value if isinstance(value, bool) else None


def _safe_int(value) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


def _iso(value) -> str | None:
    return value.isoformat() if hasattr(value, "isoformat") else None


@router.get("/payments/investigations")
async def payment_investigations(
    db: SessionDep,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> dict:
    """Read-only operator review of payment evidence that has no owner yet.

    Only the three durable investigation topics are returned. The raw outbox
    payload is never echoed: every field below is explicitly selected and
    bounded, and only identifiers that can be linked to a payment/booking are
    included. This endpoint never refunds, captures or otherwise changes a
    payment.
    """
    topics = tuple(_INVESTIGATION_CATEGORIES)
    condition = OutboxEvent.topic.in_(topics)
    total = int(
        (
            await db.execute(
                select(func.count()).select_from(OutboxEvent).where(condition)
            )
        ).scalar()
        or 0
    )
    events = list(
        (
            await db.execute(
                select(OutboxEvent)
                .where(condition)
                .order_by(OutboxEvent.created_at.desc(), OutboxEvent.id.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
    )

    payment_ids: set[uuid.UUID] = set()
    booking_ids: set[uuid.UUID] = set()
    order_ids: set[str] = set()
    event_ids: set[str] = set()
    for event in events:
        payload = event.payload if isinstance(event.payload, dict) else {}
        for key in ("payment_id", "kept_payment_id"):
            value = _safe_uuid(payload.get(key))
            if value is not None:
                payment_ids.add(value)
        value = _safe_uuid(payload.get("booking_id"))
        if value is not None:
            booking_ids.add(value)
        order_id = _safe_text(payload.get("gateway_order_id"))
        if order_id:
            order_ids.add(order_id)
        event_id = _safe_text(payload.get("event_id"))
        if event_id:
            event_ids.add(event_id)

    payments: dict[uuid.UUID, Payment] = {}
    if payment_ids:
        for payment in (
            await db.execute(select(Payment).where(Payment.id.in_(payment_ids)))
        ).scalars():
            payments[payment.id] = payment

    order_payments: dict[str, Payment] = {}
    if order_ids:
        for payment in (
            await db.execute(
                select(Payment)
                .where(Payment.gateway_order_id.in_(order_ids))
                .order_by(Payment.created_at.desc())
            )
        ).scalars():
            order_payments.setdefault(payment.gateway_order_id, payment)

    for payment in [*payments.values(), *order_payments.values()]:
        booking_ids.add(payment.booking_id)

    bookings: dict[uuid.UUID, Booking] = {}
    if booking_ids:
        for booking in (
            await db.execute(select(Booking).where(Booking.id.in_(booking_ids)))
        ).scalars():
            bookings[booking.id] = booking

    webhook_by_event: dict[str, PaymentWebhookEvent] = {}
    if event_ids or order_ids:
        filters = []
        if event_ids:
            filters.append(PaymentWebhookEvent.event_id.in_(event_ids))
        if order_ids:
            filters.append(PaymentWebhookEvent.gateway_order_id.in_(order_ids))
        for webhook in (
            await db.execute(
                select(PaymentWebhookEvent)
                .where(or_(*filters))
                .order_by(PaymentWebhookEvent.created_at.desc())
            )
        ).scalars():
            if webhook.event_id in event_ids:
                webhook_by_event.setdefault(webhook.event_id, webhook)
            if webhook.gateway_order_id in order_ids:
                webhook_by_event.setdefault(
                    f"order:{webhook.gateway_order_id}", webhook
                )

    items = []
    for event in events:
        payload = event.payload if isinstance(event.payload, dict) else {}
        category = _INVESTIGATION_CATEGORIES[event.topic]
        event_id = _safe_text(payload.get("event_id"))
        order_id = _safe_text(payload.get("gateway_order_id"))

        payment = None
        direct_payment_id = _safe_uuid(payload.get("payment_id"))
        if direct_payment_id is not None:
            payment = payments.get(direct_payment_id)
        if payment is None and order_id:
            payment = order_payments.get(order_id)

        booking_id = _safe_uuid(payload.get("booking_id"))
        if booking_id is None and payment is not None:
            booking_id = payment.booking_id
        booking = bookings.get(booking_id) if booking_id else None

        webhook = None
        if event_id:
            webhook = webhook_by_event.get(event_id)
        if webhook is None and order_id:
            webhook = webhook_by_event.get(f"order:{order_id}")

        attempts = _safe_int(payload.get("attempts"))
        if attempts is None and webhook is not None:
            attempts = webhook.attempts
        terminal = _safe_bool(payload.get("terminal"))
        if terminal is None and category == "webhook_unknown_order":
            terminal = bool(
                webhook is not None
                and webhook.status == "ignored"
                and webhook.outcome == "unknown_order"
            )
        if category == "manual_reference_duplicate":
            state = "manual_review"
        elif terminal:
            state = "terminal"
        else:
            state = "pending"

        first_seen_at = _safe_text(payload.get("first_seen_at"), limit=64)
        if first_seen_at is None and webhook is not None:
            first_seen_at = _iso(webhook.created_at)
        last_seen_at = _safe_text(payload.get("last_seen_at"), limit=64)
        if last_seen_at is None and webhook is not None:
            last_seen_at = _iso(webhook.last_seen_at)

        items.append(
            {
                "id": event.id,
                "topic": event.topic,
                "category": category,
                "state": state,
                "created_at": event.created_at,
                "published_at": event.published_at,
                "payment_id": (
                    str(direct_payment_id)
                    if direct_payment_id is not None
                    else (str(payment.id) if payment is not None else None)
                ),
                "booking_id": str(booking_id) if booking_id else None,
                "payment_status": payment.status if payment else None,
                "booking_status": booking.status if booking else None,
                "event_type": (
                    _safe_text(payload.get("event_type"), limit=80)
                    or (webhook.event_type if webhook else None)
                ),
                "gateway_order_id": order_id,
                "gateway_payment_id": _safe_text(payload.get("gateway_payment_id")),
                "attempts": attempts,
                "first_seen_at": first_seen_at,
                "last_seen_at": last_seen_at,
                "terminal": terminal,
                "webhook": (
                    {
                        "event_id": webhook.event_id,
                        "event_type": webhook.event_type,
                        "status": webhook.status,
                        "outcome": webhook.outcome,
                        "attempts": webhook.attempts,
                        "processed_at": webhook.processed_at,
                        "last_seen_at": webhook.last_seen_at,
                    }
                    if webhook is not None
                    else None
                ),
                "reason": (
                    _safe_text(payload.get("reason"), limit=255)
                    if category == "manual_reference_duplicate"
                    else _safe_text(payload.get("reason"), limit=80)
                ),
                "manual_reference": (
                    _safe_text(payload.get("manual_reference"))
                    if category == "manual_reference_duplicate"
                    else None
                ),
                "kept_manual_reference": (
                    _safe_text(payload.get("kept_manual_reference"))
                    if category == "manual_reference_duplicate"
                    else None
                ),
                "normalized_reference": (
                    _safe_text(payload.get("normalized_reference"))
                    if category == "manual_reference_duplicate"
                    else None
                ),
                "kept_payment_id": (
                    _safe_text(payload.get("kept_payment_id"), limit=64)
                    if category == "manual_reference_duplicate"
                    else None
                ),
                "manual_reconciliation_required": (
                    _safe_bool(payload.get("manual_reconciliation_required"))
                    if category == "manual_reference_duplicate"
                    else None
                ),
                "refund_executed": (
                    _safe_bool(payload.get("refund_executed"))
                    if category == "manual_reference_duplicate"
                    else None
                ),
            }
        )

    return {
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": offset + len(items) < total,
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
    provider = await kyc_service.verify_provider_with_kyc_gate(
        db,
        provider_id=provider_id,
        verified=payload.verified,
        actor_id=auth.user_id,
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
    db: SessionDep,
    status: str | None = "pending",
    upload_status: str | None = None,
    scan_status: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> list[dict]:
    query = select(ProviderKYCDocument)
    if status:
        query = query.where(ProviderKYCDocument.status == status)
    if upload_status:
        query = query.where(ProviderKYCDocument.upload_status == upload_status)
    if scan_status:
        query = query.where(ProviderKYCDocument.scan_status == scan_status)
    query = query.order_by(ProviderKYCDocument.created_at.asc()).offset(offset).limit(limit)
    result = await db.execute(query)
    return [kyc_service.admin_kyc_payload(doc) for doc in result.scalars()]


@router.get("/kyc/{document_id}/preview")
async def kyc_preview_metadata(
    document_id: UUID,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    document, data = await kyc_service.load_clean_evidence_bytes(
        db, document_id=document_id, object_store=get_kyc_object_store()
    )
    try:
        page_count = await kyc_preview.count_preview_pages(
            data, mime_type=str(document.mime_type)
        )
    except kyc_preview.PreviewUnavailableError as exc:
        raise ApiError("preview_unavailable", str(exc), status_code=422) from exc
    await _audit(
        db,
        actor_id=auth.user_id,
        action="kyc.preview_accessed",
        entity_type="kyc_document",
        entity_id=document.id,
        payload={"page_count": page_count},
    )
    await db.commit()
    return {
        "document_id": document.id,
        "page_count": page_count,
        "mime_type": document.mime_type,
        "size_bytes": document.size_bytes,
        "sha256_hex": document.sha256_hex,
    }


@router.get("/kyc/{document_id}/preview/pages/{page}")
async def kyc_preview_page(
    document_id: UUID,
    page: int,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> Response:
    if page < 1 or page > kyc_preview.MAX_PREVIEW_PAGES:
        raise ApiError("preview_unavailable", "Preview page is out of bounds", status_code=422)
    document, data = await kyc_service.load_clean_evidence_bytes(
        db, document_id=document_id, object_store=get_kyc_object_store()
    )
    try:
        png_bytes = await kyc_preview.render_preview_page(
            data, mime_type=str(document.mime_type), page=page
        )
    except kyc_preview.PreviewUnavailableError as exc:
        raise ApiError("preview_unavailable", str(exc), status_code=422) from exc
    await _audit(
        db,
        actor_id=auth.user_id,
        action="kyc.preview_page_viewed",
        entity_type="kyc_document",
        entity_id=document.id,
        payload={"page": page},
    )
    await db.commit()
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "no-store, private",
            "Content-Disposition": 'inline; filename="page.png"',
        },
    )


@router.post("/kyc/{document_id}/review")
async def review_kyc(
    document_id: UUID,
    payload: KycReviewIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    document = await kyc_service.review_kyc_document(
        db,
        document_id=document_id,
        status=payload.status,
        notes=payload.notes,
        rejection_reason=payload.rejection_reason,
        superseded_by_document_id=payload.superseded_by_document_id,
        reviewer_id=auth.user_id,
        reviewer_email=getattr(auth.user, "email", None),
    )
    await _audit(
        db,
        actor_id=auth.user_id,
        action=f"kyc.{payload.status}",
        entity_type="kyc_document",
        entity_id=document.id,
        payload={
            "notes": payload.notes,
            "rejection_reason": payload.rejection_reason,
            "superseded_by_document_id": (
                str(payload.superseded_by_document_id)
                if payload.superseded_by_document_id
                else None
            ),
        },
    )
    await db.commit()
    return {
        "id": document.id,
        "status": document.status,
        "rejection_reason": document.rejection_reason,
    }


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


@router.get("/bookings/{booking_id}")
async def inspect_booking(booking_id: UUID, db: SessionDep) -> dict:
    """Admin inspection: booking details, full timeline, offers and payments."""
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    events = list(
        (
            await db.execute(
                select(BookingEvent)
                .where(BookingEvent.booking_id == booking.id)
                .order_by(BookingEvent.created_at.asc())
            )
        ).scalars()
    )
    offers = list(
        (
            await db.execute(
                select(BookingOffer)
                .where(BookingOffer.booking_id == booking.id)
                .order_by(BookingOffer.created_at.asc())
            )
        ).scalars()
    )
    payments = list(
        (
            await db.execute(
                select(Payment)
                .where(Payment.booking_id == booking.id)
                .order_by(Payment.created_at.desc())
            )
        ).scalars()
    )
    return {
        "id": booking.id,
        "status": booking.status,
        "customer_id": booking.customer_id,
        "provider_id": booking.provider_id,
        "vehicle_id": booking.vehicle_id,
        "issue_tag": booking.issue_tag,
        "service_id": booking.service_id,
        "total_paise": booking.total_paise,
        "currency": booking.currency,
        "created_at": booking.created_at,
        "events": [
            {
                "id": e.id,
                "actor_user_id": e.actor_user_id,
                "actor_role": e.actor_role,
                "from_status": e.from_status,
                "to_status": e.to_status,
                "note": e.note,
                "created_at": e.created_at,
            }
            for e in events
        ],
        "offers": [
            {
                "id": o.id,
                "provider_id": o.provider_id,
                "status": o.status,
                "expires_at": o.expires_at,
                "responded_at": o.responded_at,
            }
            for o in offers
        ],
        "payments": [
            {
                "id": p.id,
                "method": p.method,
                "status": p.status,
                "amount_paise": p.amount_paise,
                "currency": p.currency,
                "refund_source": p.refund_source,
                "refund_reference": p.refund_reference,
                "captured_at": p.captured_at,
                "refunded_at": p.refunded_at,
            }
            for p in payments
        ],
    }


@router.post("/bookings/{booking_id}/override")
async def override_booking_status(
    booking_id: UUID,
    payload: BookingOverrideIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    """Audited admin state override with mandatory reason."""
    booking = await db.get(Booking, booking_id)
    if booking is None:
        raise ApiError("not_found", "Booking not found", status_code=404)
    previous = booking.status
    await booking_service.transition(
        db,
        booking,
        target=payload.target_status,
        actor="admin",
        user_id=auth.user_id,
        event_actor_role="admin",
        note=payload.reason.strip(),
        reason=payload.reason.strip(),
    )
    await _audit(
        db,
        actor_id=auth.user_id,
        action="booking.admin_override",
        entity_type="booking",
        entity_id=booking.id,
        payload={
            "from_status": previous,
            "to_status": booking.status,
            "reason": payload.reason.strip(),
        },
    )
    await db.commit()
    return {
        "id": booking.id,
        "from_status": previous,
        "status": booking.status,
    }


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


@router.post("/offers/sweep")
async def sweep_expired_offers(
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    """Run the offer/booking expiry sweep on demand.

    The scheduled worker (``python -m app.jobs.expire_offers``) calls the same
    service function, so this endpoint is a manual trigger for operations and
    for tests, not a second implementation.

    This endpoint deliberately runs inside the request's own transaction and
    **does not** take the advisory lease that the worker and one-shot take. It
    is safe without it: the sweep only touches rows it locks with
    ``SELECT ... FOR UPDATE`` and every write is conditional on the state it
    replaces, so an overlapping worker either waits on the same row or observes
    nothing left to do. See ``docs/STAGING-OPERATIONS.md``.
    """
    result = await booking_service.expire_stale_offers(db)
    await _audit(
        db,
        actor_id=auth.user_id,
        action="offers.sweep",
        entity_type="booking_offer",
        payload={
            "expired_offers": result.expired_offers,
            "expired_bookings": result.expired_bookings,
        },
        ip=None,
    )
    await db.commit()
    return {
        "expired_offers": result.expired_offers,
        "expired_bookings": result.expired_bookings,
    }


@router.get("/outbox/dead-letter")
async def list_dead_letter_notifications(
    db: SessionDep,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict]:
    """Operator visibility for dead-lettered notification outbox events."""
    from app.jobs.dispatch_outbox import MAX_ATTEMPTS, NOTIFICATION_TOPICS

    rows = (
        await db.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.topic.in_(NOTIFICATION_TOPICS),
                OutboxEvent.published_at.is_(None),
                OutboxEvent.attempts >= MAX_ATTEMPTS,
            )
            .order_by(OutboxEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars()
    return [
        {
            "id": item.id,
            "topic": item.topic,
            "dedupe_key": item.dedupe_key,
            "attempts": item.attempts,
            "last_error": item.last_error,
            "created_at": item.created_at,
        }
        for item in rows
    ]


@router.get("/payments/daily-summary")
async def payment_daily_summary(
    db: SessionDep,
    date: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
) -> dict:
    """IST daily settlement reconciliation summary in integer paise."""
    return await daily_payment_summary(db, day_iso=date)


@router.post("/payments/{payment_id}/refund")
async def admin_refund_payment(
    payment_id: UUID,
    payload: PaymentRefundIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> dict:
    """Queue a refund instruction or record an audited manual attestation."""
    updated, outcome = await request_or_record_refund(
        db,
        payment_id,
        actor_user_id=auth.user_id,
        reason=payload.reason,
        refund_reference=payload.refund_reference,
        attestation_confirmed=payload.attestation_confirmed,
    )
    await db.commit()
    return {
        "id": updated.id,
        "booking_id": updated.booking_id,
        "status": updated.status,
        "outcome": outcome,
        "amount_paise": updated.amount_paise,
        "currency": updated.currency,
        "refund_reference": updated.refund_reference,
        "refund_source": updated.refund_source,
        "refund_attested_by_user_id": updated.refund_attested_by_user_id,
        "manual_reconciliation_required": updated.manual_reconciliation_required,
        "refunded_at": updated.refunded_at,
    }


@router.post("/providers/{provider_id}/penalty", response_model=ProviderOut)
async def set_provider_penalty(
    provider_id: UUID,
    payload: ProviderPenaltyIn,
    db: SessionDep,
    auth=Depends(require_roles("admin")),
) -> ProviderOut:
    provider = await db.get(Provider, provider_id)
    if provider is None:
        raise ApiError("not_found", "Provider not found", status_code=404)
    await provider_service.set_provider_penalty(
        db,
        provider,
        penalized=payload.penalized,
        suspend=payload.suspend,
        reason=payload.reason,
    )
    await _audit(
        db,
        actor_id=auth.user_id,
        action="provider.penalize" if payload.penalized else "provider.unpenalize",
        entity_type="provider",
        entity_id=provider.id,
        payload={
            "penalized": payload.penalized,
            "suspend": payload.suspend,
            "reason": (payload.reason or "").strip() or None,
            "status": provider.status,
            "available": provider.available,
        },
    )
    await db.commit()
    return ProviderOut(**provider_service.provider_payload(provider))
