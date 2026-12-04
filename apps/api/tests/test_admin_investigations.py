"""Admin investigation queue for durable payment evidence (Freebuff F-1).

The queue is deliberately narrow: only the three operational review topics may
appear, only explicitly selected scalar fields are returned, and every response
is paginated. These tests also prove that unrelated outbox rows and arbitrary
payload keys never leak.
"""

from __future__ import annotations

import json
import uuid

import pytest

from app.models import OutboxEvent, Payment, PaymentWebhookEvent
from app.services.payments import (
    TOPIC_MANUAL_REFERENCE_DUPLICATE,
    TOPIC_REFUND_REQUIRED,
    TOPIC_WEBHOOK_UNKNOWN_ORDER,
    TOPIC_WEBHOOK_UNMATCHED,
)
from tests.conftest import auth_header
from tests.test_payment_integrity import payment_ready_booking


async def _create_razorpay_intent(app_client, ctx) -> tuple[uuid.UUID, str]:
    response = await app_client.post(
        f"/api/v1/payments/bookings/{ctx['booking_id']}",
        json={"method": "razorpay"},
        headers=auth_header(ctx["customer_token"]),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return uuid.UUID(body["payment_id"]), body["gateway_order_id"]


@pytest.mark.asyncio
async def test_investigation_queue_is_admin_only_narrow_and_paginated(
    app_client, db_session
) -> None:
    ctx = await payment_ready_booking(app_client, db_session, "investigation")
    payment_id, order_id = await _create_razorpay_intent(app_client, ctx)
    kept_payment_id = uuid.uuid4()

    await db_session.rollback()
    db_session.add_all(
        [
            OutboxEvent(
                topic=TOPIC_WEBHOOK_UNMATCHED,
                payload={
                    "event_id": "evt_unmatched",
                    "event_type": "payment.captured",
                    "gateway_order_id": order_id,
                    # Not an approved field; must never be echoed back.
                    "customer_email": "secret@example.com",
                },
                dedupe_key="unmatched:investigation",
            ),
            OutboxEvent(
                topic=TOPIC_WEBHOOK_UNKNOWN_ORDER,
                payload={
                    "event_id": "evt_unknown",
                    "event_type": "order.paid",
                    "gateway_order_id": order_id,
                    "gateway_payment_id": "pay_unknown",
                    "attempts": 8,
                    "first_seen_at": "2026-12-04T10:00:00+00:00",
                    "last_seen_at": "2026-12-04T10:15:00+00:00",
                    "terminal": True,
                    "reason": "retry_exhausted",
                },
                dedupe_key="unknown:investigation",
            ),
            OutboxEvent(
                topic=TOPIC_MANUAL_REFERENCE_DUPLICATE,
                payload={
                    "payment_id": str(payment_id),
                    "booking_id": ctx["booking_id"],
                    "kept_payment_id": str(kept_payment_id),
                    "manual_reference": "UPI ABC123",
                    "kept_manual_reference": "upi abc123",
                    "normalized_reference": "upi abc123",
                    "reason": "duplicate_manual_reference",
                    "manual_reconciliation_required": True,
                    "refund_executed": False,
                    "internal_note": "must not leak",
                },
                dedupe_key=f"duplicate:{payment_id}",
            ),
            OutboxEvent(
                topic=TOPIC_REFUND_REQUIRED,
                payload={
                    "payment_id": str(payment_id),
                    "bank_account": "must-not-appear",
                },
                dedupe_key="refund:investigation",
            ),
        ]
    )
    db_session.add_all(
        [
            PaymentWebhookEvent(
                event_id="evt_unmatched",
                event_type="payment.captured",
                gateway_order_id=order_id,
                status="pending",
                outcome="unmatched",
                attempts=1,
            ),
            PaymentWebhookEvent(
                event_id="evt_unknown",
                event_type="order.paid",
                gateway_order_id=order_id,
                gateway_payment_id="pay_unknown",
                status="ignored",
                outcome="unknown_order",
                attempts=8,
            ),
        ]
    )
    await db_session.commit()

    forbidden = await app_client.get(
        "/api/v1/admin/payments/investigations",
        headers=auth_header(ctx["customer_token"]),
    )
    assert forbidden.status_code == 403, forbidden.text

    response = await app_client.get(
        "/api/v1/admin/payments/investigations",
        headers=auth_header(ctx["admin_token"]),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    serialized = json.dumps(body)
    assert "secret@example.com" not in serialized
    assert "must not leak" not in serialized
    assert "bank_account" not in serialized
    assert "must-not-appear" not in serialized

    assert body["total"] == 3, body
    assert body["limit"] == 25
    assert body["offset"] == 0
    assert body["has_more"] is False
    assert {item["topic"] for item in body["items"]} == {
        TOPIC_WEBHOOK_UNMATCHED,
        TOPIC_WEBHOOK_UNKNOWN_ORDER,
        TOPIC_MANUAL_REFERENCE_DUPLICATE,
    }

    by_category = {item["category"]: item for item in body["items"]}

    unmatched = by_category["webhook_unmatched"]
    assert unmatched["state"] == "pending"
    assert unmatched["payment_id"] == str(payment_id)
    assert unmatched["booking_id"] == ctx["booking_id"]
    assert unmatched["gateway_order_id"] == order_id
    assert unmatched["event_type"] == "payment.captured"
    assert unmatched["attempts"] == 1
    assert unmatched["webhook"]["status"] == "pending"
    assert unmatched["manual_reference"] is None

    unknown = by_category["webhook_unknown_order"]
    assert unknown["state"] == "terminal"
    assert unknown["terminal"] is True
    assert unknown["attempts"] == 8
    assert unknown["gateway_payment_id"] == "pay_unknown"
    assert unknown["first_seen_at"] == "2026-12-04T10:00:00+00:00"
    assert unknown["last_seen_at"] == "2026-12-04T10:15:00+00:00"
    assert unknown["webhook"]["outcome"] == "unknown_order"

    duplicate = by_category["manual_reference_duplicate"]
    assert duplicate["state"] == "manual_review"
    assert duplicate["payment_id"] == str(payment_id)
    assert duplicate["booking_id"] == ctx["booking_id"]
    assert duplicate["manual_reference"] == "UPI ABC123"
    assert duplicate["kept_manual_reference"] == "upi abc123"
    assert duplicate["normalized_reference"] == "upi abc123"
    assert duplicate["kept_payment_id"] == str(kept_payment_id)
    assert duplicate["reason"] == "duplicate_manual_reference"
    assert duplicate["manual_reconciliation_required"] is True
    assert duplicate["refund_executed"] is False

    first_page = await app_client.get(
        "/api/v1/admin/payments/investigations?limit=1&offset=0",
        headers=auth_header(ctx["admin_token"]),
    )
    first = first_page.json()
    assert first["total"] == 3
    assert len(first["items"]) == 1
    assert first["has_more"] is True

    last_page = await app_client.get(
        "/api/v1/admin/payments/investigations?limit=1&offset=2",
        headers=auth_header(ctx["admin_token"]),
    )
    last = last_page.json()
    assert len(last["items"]) == 1
    assert last["has_more"] is False
    assert last["offset"] == 2


@pytest.mark.asyncio
async def test_migration_repaired_duplicate_exposes_its_persistent_reason(
    app_client, db_session
) -> None:
    """The 0005 backfill makes the duplicate reason visible without raw payloads."""
    ctx = await payment_ready_booking(app_client, db_session, "investigationreason")
    payment_id, _order_id = await _create_razorpay_intent(app_client, ctx)

    await db_session.rollback()
    payment = await db_session.get(Payment, payment_id)
    assert payment is not None
    payment.manual_reconciliation_required = True
    payment.failure_reason = "duplicate_manual_reference"
    db_session.add(
        OutboxEvent(
            topic=TOPIC_MANUAL_REFERENCE_DUPLICATE,
            payload={
                "payment_id": str(payment_id),
                "booking_id": ctx["booking_id"],
                "kept_payment_id": str(uuid.uuid4()),
                "manual_reference": "UPI-DUP-1",
                "kept_manual_reference": "upi-dup-1",
                "normalized_reference": "upi-dup-1",
                "reason": "duplicate_manual_reference",
                "manual_reconciliation_required": True,
                "refund_executed": False,
            },
            dedupe_key=f"0005:{payment_id}",
        )
    )
    await db_session.commit()

    response = await app_client.get(
        "/api/v1/admin/payments/investigations",
        headers=auth_header(ctx["admin_token"]),
    )
    assert response.status_code == 200, response.text
    items = [
        item
        for item in response.json()["items"]
        if item["category"] == "manual_reference_duplicate"
    ]
    assert len(items) == 1
    assert items[0]["payment_id"] == str(payment_id)
    assert items[0]["reason"] == "duplicate_manual_reference"
    assert items[0]["payment_status"] == "created"
