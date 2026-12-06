"""Pre-booking estimate and wizard reliability over the ASGI app.

Covers the parts of the customer booking lifecycle introduced with the native
wizard: a server-derived estimate band, service-area enforcement, idempotent
creation, real provider summaries on offers/bookings, and the customer →
provider hand-off including a second provider racing for the same job.
"""

from __future__ import annotations

import pytest

from tests.conftest import auth_header, register
from tests.test_booking_flow import (
    create_booking,
    create_vehicle,
    onboard_provider,
)

COIMBATORE = {"lat": 11.0168, "lon": 76.9558}


async def onboard_extra_provider(
    client,
    db,
    admin_token: str,
    *,
    email: str,
    display_name: str,
    lat: float,
    lon: float,
) -> dict:
    """Onboard a second provider without minting a duplicate admin.

    ``onboard_provider`` creates the admin account, so it can only run once per
    test database. This helper reuses the admin token from that first call.
    """
    user = await register(client, email=email)
    token = user["access_token"]
    headers = auth_header(token)
    created = await client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": display_name,
            "lat": lat,
            "lon": lon,
            "expertise": ["tires", "engine"],
            "services": ["flat_tyre_help", "general_service"],
            "upi_id": None,
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    provider = created.json()

    kyc = await client.post(
        f"/api/v1/providers/{provider['id']}/kyc",
        json={"document_type": "aadhaar", "identifier_masked": "XXXX-9999"},
        headers=headers,
    )
    assert kyc.status_code == 201, kyc.text

    admin_headers = auth_header(admin_token)
    pending = await client.get("/api/v1/admin/kyc", headers=admin_headers)
    assert pending.status_code == 200, pending.text
    document_id = next(
        item["id"]
        for item in pending.json()
        if str(item["provider_id"]) == provider["id"]
    )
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

    available = await client.patch(
        f"/api/v1/providers/{provider['id']}",
        json={"available": True},
        headers=headers,
    )
    assert available.status_code == 200, available.text
    return {**available.json(), "token": token}


async def estimate(client, token: str, **overrides) -> tuple[int, dict]:
    payload = {
        "issue_tag": "flat_tire",
        "lat": COIMBATORE["lat"],
        "lon": COIMBATORE["lon"],
        **overrides,
    }
    response = await client.post(
        "/api/v1/bookings/estimate",
        json=payload,
        headers=auth_header(token),
    )
    return response.status_code, response.json()


@pytest.mark.asyncio
async def test_estimate_uses_the_canonical_issue_band(app_client) -> None:
    customer = await register(app_client, email="estimate@example.com")
    status, body = await estimate(app_client, customer["access_token"])

    assert status == 200, body
    assert body["kind"] == "estimate"
    assert body["currency"] == "INR"
    # flat_tire is 20,000–80,000 paise in the taxonomy.
    assert body["service_paise_min"] == 20_000
    assert body["service_paise_max"] == 80_000
    # Every money field is an integer number of paise.
    for key, value in body.items():
        if key.endswith("_paise") or key.startswith(("gst_", "subtotal_", "total_")):
            assert isinstance(value, int), (key, value)
    assert body["total_paise_min"] <= body["total_paise_max"]
    assert body["distance_fee_paise_min"] <= body["distance_fee_paise_max"]
    assert body["gst_rate_bp"] == 1_800
    # No provider exists yet, so the estimate is honest about that.
    assert body["provider_available"] is False
    assert body["nearest_provider_distance_m"] is None
    assert body["distance_km_min"] == 0.0


@pytest.mark.asyncio
async def test_estimate_for_service_uses_expertise_union(app_client) -> None:
    customer = await register(app_client, email="service-estimate@example.com")
    status, body = await estimate(
        app_client, customer["access_token"], issue_tag=None, service_id="general_service"
    )

    assert status == 200, body
    # general_service maps to the "engine" expertise. Its band is the union of
    # the engine issue tags: 50,000–800,000 paise.
    assert body["service_paise_min"] == 50_000
    assert body["service_paise_max"] == 800_000


@pytest.mark.asyncio
async def test_estimate_reflects_a_nearby_available_provider(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="nearby@example.com")
    provider_user = await register(app_client, email="nearby-provider@example.com")
    await onboard_provider(app_client, db_session, provider_user["access_token"])

    status, body = await estimate(app_client, customer["access_token"])

    assert status == 200, body
    assert body["provider_available"] is True
    assert body["nearest_provider_distance_m"] is not None
    assert 0 < body["nearest_provider_distance_m"] <= body["search_radius_km"] * 1000
    assert body["distance_km_min"] > 0
    assert body["total_paise_min"] <= body["total_paise_max"]


@pytest.mark.asyncio
async def test_estimate_rejects_a_location_outside_the_service_area(app_client) -> None:
    customer = await register(app_client, email="out-of-area@example.com")
    status, body = await estimate(
        app_client, customer["access_token"], lat=13.0827, lon=80.2707  # Chennai
    )

    assert status == 422
    assert body["error"]["code"] == "out_of_area"


@pytest.mark.asyncio
async def test_estimate_rejects_an_unknown_issue_tag(app_client) -> None:
    customer = await register(app_client, email="bad-issue@example.com")
    status, body = await estimate(
        app_client, customer["access_token"], issue_tag="not_a_real_tag"
    )

    assert status == 422
    assert body["error"]["code"] == "unknown_issue"


@pytest.mark.asyncio
async def test_estimate_cannot_probe_another_customers_vehicle(app_client) -> None:
    owner = await register(app_client, email="estimate-owner@example.com")
    stranger = await register(app_client, email="estimate-stranger@example.com")
    vehicle = await create_vehicle(app_client, owner["access_token"])

    status, body = await estimate(
        app_client, stranger["access_token"], vehicle_id=vehicle["id"]
    )

    assert status == 404
    assert body["error"]["code"] == "vehicle_not_found"


@pytest.mark.asyncio
async def test_create_rejects_a_location_outside_the_service_area(app_client) -> None:
    customer = await register(app_client, email="create-out-of-area@example.com")
    vehicle = await create_vehicle(app_client, customer["access_token"])
    response = await app_client.post(
        "/api/v1/bookings",
        json={
            "vehicle_id": vehicle["id"],
            "issue_tag": "flat_tire",
            "lat": 13.0827,
            "lon": 80.2707,
        },
        headers=auth_header(customer["access_token"]),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "out_of_area"


@pytest.mark.asyncio
async def test_duplicate_create_with_the_same_request_id_is_idempotent(
    app_client,
) -> None:
    customer = await register(app_client, email="idempotent@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    payload = {
        "vehicle_id": vehicle["id"],
        "issue_tag": "flat_tire",
        "description": "Front left tyre is flat",
        "lat": COIMBATORE["lat"],
        "lon": COIMBATORE["lon"],
        "client_request_id": "3f1c2a5e-0000-4000-8000-000000000001",
    }
    headers = auth_header(token)

    first = await app_client.post("/api/v1/bookings", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    second = await app_client.post("/api/v1/bookings", json=payload, headers=headers)
    assert second.status_code == 201, second.text

    assert first.json()["id"] == second.json()["id"]
    listed = await app_client.get("/api/v1/bookings", headers=headers)
    assert listed.status_code == 200, listed.text
    assert [item["id"] for item in listed.json()] == [first.json()["id"]]


@pytest.mark.asyncio
async def test_offer_carries_the_booking_a_provider_is_deciding_on(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="offer-summary@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="offer-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])
    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )

    assert offers.status_code == 200, offers.text
    assert len(offers.json()) == 1
    summary = offers.json()[0]["booking"]
    assert summary["id"] == booking["id"]
    assert summary["issue_tag"] == "flat_tire"
    assert summary["location_lat"] == COIMBATORE["lat"]
    # The provider sees the job, never the customer's identity.
    assert "customer_id" not in summary


@pytest.mark.asyncio
async def test_customer_sees_the_assigned_provider_identity(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="assigned@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="assigned-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])
    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    offer_id = offers.json()[0]["id"]
    accepted = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept", headers=auth_header(provider["token"])
    )
    assert accepted.status_code == 200, accepted.text

    detail = await app_client.get(
        f"/api/v1/bookings/{booking['id']}", headers=auth_header(token)
    )
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["status"] == "assigned"
    assert body["provider_id"] == provider["id"]
    assert body["provider_name"] == provider["display_name"]
    assert body["provider_kind"] == provider["kind"]
    assert body["provider_city"] == provider["city"]
    assert body["provider_rating"] == provider["rating"]


@pytest.mark.asyncio
async def test_two_providers_racing_for_one_job_assign_only_one(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="race@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)

    first_user = await register(app_client, email="race-a@example.com")
    first = await onboard_provider(
        app_client, db_session, first_user["access_token"]
    )
    second = await onboard_extra_provider(
        app_client,
        db_session,
        first["admin_token"],
        email="race-b@example.com",
        display_name="Second Mobile Mechanic",
        lat=11.03,
        lon=76.97,
    )

    await create_booking(app_client, token, vehicle["id"])

    first_offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(first["token"])
    )
    second_offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(second["token"])
    )
    assert first_offers.status_code == 200, first_offers.text
    assert second_offers.status_code == 200, second_offers.text
    assert first_offers.json() and second_offers.json()

    first_accept = await app_client.post(
        f"/api/v1/offers/{first_offers.json()[0]['id']}/accept",
        headers=auth_header(first["token"]),
    )
    assert first_accept.status_code == 200, first_accept.text
    booking_id = first_accept.json()["id"]

    # The losing provider's offer was closed when the first accepted.
    second_accept = await app_client.post(
        f"/api/v1/offers/{second_offers.json()[0]['id']}/accept",
        headers=auth_header(second["token"]),
    )
    assert second_accept.status_code == 409
    assert second_accept.json()["error"]["code"] == "offer_closed"

    detail = await app_client.get(
        f"/api/v1/bookings/{booking_id}", headers=auth_header(token)
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()["provider_id"] == first["id"]
