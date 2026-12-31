"""End-to-end booking flow over the ASGI app with SQLite."""

from __future__ import annotations

import pytest

from app.core.security import hash_password
from app.models import RoleAssignment, User
from app.services.auth import issue_session
from tests.conftest import auth_header, register


async def make_admin(db) -> str:
    user = User(
        email="admin@example.com",
        full_name="Admin",
        password_hash=hash_password("AdminPass123"),
        mfa_enabled=True,
        phone=None,
    )
    user.roles.append(RoleAssignment(role="admin"))
    db.add(user)
    await db.flush()
    # Fixture shortcut for an admin who completed MFA login: the session and
    # its access-token claim must both carry verified assurance.
    access, _refresh, _csrf, _ttl = await issue_session(
        db, user, user_agent="test", ip_address="127.0.0.1", mfa_verified=True
    )
    await db.commit()
    return access


async def onboard_provider(client, db, token: str) -> dict:
    headers = auth_header(token)
    created = await client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": "Kumar Mobile Mechanic",
            "lat": 11.02,
            "lon": 76.96,
            "expertise": ["tires", "engine"],
            "services": ["flat_tyre_help", "general_service"],
            "upi_id": "kumar@upi",
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    provider = created.json()

    from tests.kyc_test_helper import upload_and_scan_clean_kyc

    kyc_doc = await upload_and_scan_clean_kyc(
        client,
        db,
        provider["id"],
        headers,
        document_type="aadhaar",
        identifier_masked="XXXX-1234",
    )

    admin_token = await make_admin(db)
    admin_headers = auth_header(admin_token)
    pending = await client.get("/api/v1/admin/kyc", headers=admin_headers)
    assert pending.status_code == 200, pending.text
    document_id = kyc_doc["id"]
    reviewed = await client.post(
        f"/api/v1/admin/kyc/{document_id}/review",
        json={"status": "approved"},
        headers=admin_headers,
    )
    assert reviewed.status_code == 200, reviewed.text

    verified = await client.post(
        f"/api/v1/admin/providers/{provider['id']}/verify",
        json={"verified": True},
        headers=admin_headers,
    )
    assert verified.status_code == 200, verified.text
    assert verified.json()["verified"] is True

    # A verified provider still has to opt into availability.
    available = await client.patch(
        f"/api/v1/providers/{provider['id']}",
        json={"available": True},
        headers=headers,
    )
    assert available.status_code == 200, available.text
    return {**available.json(), "token": token, "admin_token": admin_token}


async def create_vehicle(client, token: str) -> dict:
    response = await client.post(
        "/api/v1/vehicles",
        json={
            "make": "Hyundai",
            "model": "i20",
            "year": 2022,
            "plate": "TN38CD5678",
        },
        headers=auth_header(token),
    )
    assert response.status_code == 201, response.text
    return response.json()


async def create_booking(client, token: str, vehicle_id: str) -> dict:
    response = await client.post(
        "/api/v1/bookings",
        json={
            "vehicle_id": vehicle_id,
            "issue_tag": "flat_tire",
            "description": "Front left tyre is flat",
            "lat": 11.0168,
            "lon": 76.9558,
            "address": "RS Puram, Coimbatore",
        },
        headers=auth_header(token),
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio
async def test_complete_booking_lifecycle(app_client, db_session) -> None:
    customer = await register(app_client, email="customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    provider_user = await register(app_client, email="mechanic@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )
    provider_headers = auth_header(provider["token"])

    # Discovery finds the provider for a flat tyre.
    search = await app_client.get(
        "/api/v1/providers/search",
        params={"lat": 11.0168, "lon": 76.9558, "issue_tag": "flat_tire"},
        headers=auth_header(customer_token),
    )
    assert search.status_code == 200, search.text
    assert [item["id"] for item in search.json()] == [provider["id"]]

    booking = await create_booking(app_client, customer_token, vehicle["id"])
    assert booking["status"] == "searching"

    offers = await app_client.get("/api/v1/offers/mine", headers=provider_headers)
    assert offers.status_code == 200, offers.text
    assert len(offers.json()) == 1
    offer_id = offers.json()[0]["id"]

    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept", headers=provider_headers
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "assigned"
    booking_id = accepted.json()["id"]

    # Customers cannot mark work complete themselves.
    forbidden = await app_client.post(
        f"/api/v1/bookings/{booking_id}/status",
        json={"status": "completed"},
        headers=auth_header(customer_token),
    )
    assert forbidden.status_code == 403

    for status in ("en_route", "in_progress"):
        moved = await app_client.post(
            f"/api/v1/bookings/{booking_id}/status",
            json={"status": status},
            headers=provider_headers,
        )
        assert moved.status_code == 200, moved.text

    quote = await app_client.post(
        f"/api/v1/bookings/{booking_id}/finalize",
        json={"service_paise": 100_000},
        headers=provider_headers,
    )
    assert quote.status_code == 200, quote.text
    quote_body = quote.json()
    assert quote_body["service_paise"] == 100_000
    assert quote_body["total_paise"] > quote_body["service_paise"]
    assert quote_body["cancellation_fee_paise"] == 0

    intent = await app_client.post(
        f"/api/v1/payments/bookings/{booking_id}",
        json={"method": "razorpay"},
        headers=auth_header(customer_token),
    )
    assert intent.status_code == 201, intent.text
    payment_id = intent.json()["payment_id"]
    assert intent.json()["amount_paise"] == quote_body["total_paise"]

    listed = await app_client.get(
        f"/api/v1/payments/bookings/{booking_id}",
        headers=auth_header(customer_token),
    )
    assert listed.status_code == 200, listed.text
    assert [item["id"] for item in listed.json()] == [payment_id]
    provider_listed = await app_client.get(
        f"/api/v1/payments/bookings/{booking_id}", headers=provider_headers
    )
    assert provider_listed.status_code == 200, provider_listed.text

    captured = await app_client.post(
        f"/api/v1/payments/{payment_id}/capture",
        headers=auth_header(customer_token),
    )
    assert captured.status_code == 200, captured.text
    assert captured.json()["status"] == "captured"

    final = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=auth_header(customer_token)
    )
    assert final.json()["status"] == "completed"

    review = await app_client.post(
        f"/api/v1/bookings/{booking_id}/review",
        json={"rating": 5, "comment": "Fast and polite"},
        headers=auth_header(customer_token),
    )
    assert review.status_code == 201, review.text
    again = await app_client.post(
        f"/api/v1/bookings/{booking_id}/review",
        json={"rating": 4},
        headers=auth_header(customer_token),
    )
    assert again.status_code == 409


@pytest.mark.asyncio
async def test_cash_can_only_be_confirmed_by_the_assigned_provider(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="cash-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    provider_user = await register(app_client, email="cash-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )
    provider_headers = auth_header(provider["token"])

    await create_booking(app_client, customer_token, vehicle["id"])
    offers = await app_client.get("/api/v1/offers/mine", headers=provider_headers)
    offer_id = offers.json()[0]["id"]
    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept", headers=provider_headers
    )
    booking_id = accepted.json()["id"]

    for status in ("en_route", "in_progress"):
        moved = await app_client.post(
            f"/api/v1/bookings/{booking_id}/status",
            json={"status": status},
            headers=provider_headers,
        )
        assert moved.status_code == 200, moved.text

    finalized = await app_client.post(
        f"/api/v1/bookings/{booking_id}/finalize",
        json={"service_paise": 50_000},
        headers=provider_headers,
    )
    assert finalized.status_code == 200, finalized.text

    intent = await app_client.post(
        f"/api/v1/payments/bookings/{booking_id}",
        json={"method": "cash"},
        headers=auth_header(customer_token),
    )
    assert intent.status_code == 201, intent.text
    payment_id = intent.json()["payment_id"]

    # The customer cannot declare cash received.
    denied = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=auth_header(customer_token),
    )
    assert denied.status_code == 403

    confirmed = await app_client.post(
        f"/api/v1/payments/{payment_id}/cash",
        json={"collected": True},
        headers=provider_headers,
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "captured"

    completed = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=auth_header(customer_token)
    )
    assert completed.json()["status"] == "completed"


@pytest.mark.asyncio
async def test_customer_cancellation_after_assignment_charges_fee(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="cancel@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="mechanic2@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    await create_booking(app_client, token, vehicle["id"])
    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    offer_id = offers.json()[0]["id"]
    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept",
        headers=auth_header(provider["token"]),
    )
    booking_id = accepted.json()["id"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{booking_id}/cancel",
        json={"reason": "changed_mind"},
        headers=auth_header(token),
    )
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["status"] == "cancelled"
    assert body["cancelled_by"] == "customer"
    assert body["cancellation_fee_paise"] == 3_000
    # 3,000 + 18% GST; no convenience or distance fee on a cancellation.
    assert body["total_paise"] == 3_540


@pytest.mark.asyncio
async def test_duplicate_provider_kind_is_rejected(app_client) -> None:
    user = await register(app_client, email="twice@example.com")
    headers = auth_header(user["access_token"])
    payload = {
        "kind": "virtual_garage",
        "display_name": "My Virtual Garage",
        "lat": 11.02,
        "lon": 76.96,
        "storage_capacity": 3,
    }
    first = await app_client.post("/api/v1/providers", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    second = await app_client.post("/api/v1/providers", json=payload, headers=headers)
    assert second.status_code == 409


@pytest.mark.asyncio
async def test_unknown_booking_is_hidden_from_strangers(app_client) -> None:
    owner = await register(app_client, email="owner@example.com")
    stranger = await register(app_client, email="stranger@example.com")
    vehicle = await create_vehicle(app_client, owner["access_token"])
    booking = await create_booking(app_client, owner["access_token"], vehicle["id"])
    response = await app_client.get(
        f"/api/v1/bookings/{booking['id']}",
        headers=auth_header(stranger["access_token"]),
    )
    assert response.status_code == 404
