"""A booking may only await payment with a finalized, positive invoice.

The provider mobile app used to call ``POST /bookings/{id}/status`` with
``payment_pending``. That bypassed ``/finalize``, leaving ``total_paise = 0``;
the payment service then rejected every intent and the booking had no normal
route back. These tests pin the server-side invariant that closes that hole.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace

import pytest

from app.domain.pricing import Quote
from app.models import Booking
from app.services.bookings import has_payable_invoice
from tests.conftest import auth_header, register
from tests.test_booking_flow import create_booking, create_vehicle, onboard_provider


async def _booking_in_progress(app_client, db_session) -> dict:
    """Drive a fresh booking to ``in_progress`` with zero money written."""
    customer = await register(app_client, email="invoice-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    provider_user = await register(app_client, email="invoice-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )
    provider_headers = auth_header(provider["token"])

    await create_booking(app_client, customer_token, vehicle["id"])
    offers = await app_client.get("/api/v1/offers/mine", headers=provider_headers)
    assert offers.status_code == 200, offers.text
    offer_id = offers.json()[0]["id"]
    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept", headers=provider_headers
    )
    assert accepted.status_code == 200, accepted.text
    booking_id = accepted.json()["id"]

    for status in ("en_route", "in_progress"):
        moved = await app_client.post(
            f"/api/v1/bookings/{booking_id}/status",
            json={"status": status},
            headers=provider_headers,
        )
        assert moved.status_code == 200, moved.text

    return {
        "booking_id": booking_id,
        "customer_headers": auth_header(customer_token),
        "provider_headers": provider_headers,
    }


@pytest.mark.asyncio
async def test_direct_payment_pending_without_invoice_is_rejected(
    app_client, db_session
) -> None:
    ctx = await _booking_in_progress(app_client, db_session)
    booking_id = ctx["booking_id"]

    before = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=ctx["provider_headers"]
    )
    assert before.status_code == 200, before.text
    assert before.json()["status"] == "in_progress"
    assert before.json()["total_paise"] == 0

    rejected = await app_client.post(
        f"/api/v1/bookings/{booking_id}/status",
        json={"status": "payment_pending"},
        headers=ctx["provider_headers"],
    )
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "invalid_status"
    assert "invoice" in rejected.json()["error"]["message"].lower()

    after = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=ctx["provider_headers"]
    )
    assert after.status_code == 200, after.text
    body = after.json()
    assert body["status"] == "in_progress"
    for field in (
        "total_paise",
        "subtotal_paise",
        "service_paise",
        "gst_paise",
    ):
        assert body[field] == 0, field


@pytest.mark.asyncio
async def test_finalize_creates_invoice_and_allows_payment_intent(
    app_client, db_session
) -> None:
    ctx = await _booking_in_progress(app_client, db_session)
    booking_id = ctx["booking_id"]

    quote = await app_client.post(
        f"/api/v1/bookings/{booking_id}/finalize",
        json={"service_paise": 100_000},
        headers=ctx["provider_headers"],
    )
    assert quote.status_code == 200, quote.text
    invoice = quote.json()
    assert invoice["total_paise"] > 0
    assert invoice["subtotal_paise"] == (
        invoice["service_paise"]
        + invoice["distance_fee_paise"]
        + invoice["convenience_fee_paise"]
        + invoice["cancellation_fee_paise"]
    )
    assert invoice["total_paise"] == invoice["subtotal_paise"] + invoice["gst_paise"]

    moved = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=ctx["provider_headers"]
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["status"] == "payment_pending"
    assert moved.json()["total_paise"] == invoice["total_paise"]

    intent = await app_client.post(
        f"/api/v1/payments/bookings/{booking_id}",
        json={"method": "razorpay"},
        headers=ctx["customer_headers"],
    )
    assert intent.status_code == 201, intent.text
    assert intent.json()["amount_paise"] == invoice["total_paise"]


@pytest.mark.asyncio
async def test_inconsistent_invoice_cannot_enter_payment_pending(
    app_client, db_session
) -> None:
    ctx = await _booking_in_progress(app_client, db_session)
    booking_id = ctx["booking_id"]

    # A non-zero total whose subtotal does not match its components is not an
    # invoice the pricing engine could have produced. The guard must reject it
    # just as it rejects the all-zero default.
    booking = await db_session.get(Booking, uuid.UUID(booking_id))
    assert booking is not None
    booking.service_paise = 1_000
    booking.distance_fee_paise = 0
    booking.convenience_fee_paise = 0
    booking.cancellation_fee_paise = 0
    booking.subtotal_paise = 999
    booking.gst_paise = 0
    booking.total_paise = 5_000
    await db_session.commit()

    rejected = await app_client.post(
        f"/api/v1/bookings/{booking_id}/status",
        json={"status": "payment_pending"},
        headers=ctx["provider_headers"],
    )
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "invalid_status"

    after = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=ctx["provider_headers"]
    )
    assert after.status_code == 200, after.text
    assert after.json()["status"] == "in_progress"
    assert after.json()["total_paise"] == 5_000


@pytest.mark.asyncio
async def test_zero_total_finalize_is_rejected(
    app_client, db_session, monkeypatch
) -> None:
    ctx = await _booking_in_progress(app_client, db_session)
    booking_id = ctx["booking_id"]

    zero = Quote(
        currency="INR",
        service_paise=0,
        distance_m=0.0,
        distance_km=0.0,
        distance_rate_paise_per_km=0,
        distance_fee_paise=0,
        convenience_fee_paise=0,
        cancellation_fee_paise=0,
        subtotal_paise=0,
        gst_rate_bp=0,
        gst_paise=0,
        total_paise=0,
        is_night=False,
        cancellation_fee_applied=False,
    )
    monkeypatch.setattr(
        "app.services.bookings.build_quote", lambda **_kwargs: zero
    )

    rejected = await app_client.post(
        f"/api/v1/bookings/{booking_id}/finalize",
        json={"service_paise": 0},
        headers=ctx["provider_headers"],
    )
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "invalid_status"

    after = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=ctx["provider_headers"]
    )
    assert after.status_code == 200, after.text
    assert after.json()["status"] == "in_progress"
    assert after.json()["total_paise"] == 0


def _invoice(**overrides):
    values = {
        "service_paise": 1_000,
        "distance_fee_paise": 100,
        "convenience_fee_paise": 4_000,
        "cancellation_fee_paise": 0,
        "subtotal_paise": 5_100,
        "gst_paise": 918,
        "total_paise": 6_018,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_payable_invoice_requires_consistent_positive_totals() -> None:
    assert has_payable_invoice(_invoice()) is True
    assert has_payable_invoice(_invoice(total_paise=0)) is False
    assert has_payable_invoice(_invoice(subtotal_paise=0, total_paise=918)) is False
    assert has_payable_invoice(_invoice(gst_paise=0)) is False
    assert has_payable_invoice(_invoice(service_paise=-1)) is False
