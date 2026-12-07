"""Pre-booking estimate and wizard reliability over the ASGI app.

Covers the parts of the customer booking lifecycle introduced with the native
wizard: a server-derived estimate band, service-area enforcement, idempotent
creation, real provider summaries on offers/bookings, and the customer →
provider hand-off including a second provider racing for the same job.
"""

from __future__ import annotations

from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import update

from app.db.base import utcnow
from app.models import BookingOffer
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
async def test_offer_carries_only_the_work_a_provider_is_deciding_on(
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
    offer = offers.json()[0]
    summary = offer["booking"]
    assert summary["id"] == booking["id"]
    assert summary["issue_tag"] == "flat_tire"
    # The distance comes from the offer, not from a leaked coordinate.
    assert isinstance(offer["distance_m"], (int, float))
    # Privacy boundary: a pending offer is seen by every dispatched provider,
    # so it must not carry the customer's exact point, street address or
    # free-text description.
    for leaked in ("location_lat", "location_lon", "address", "description"):
        assert leaked not in summary, leaked
    assert "customer_id" not in summary

    # The winning provider receives the full booking only after accepting.
    accepted = await app_client.post(
        f"/api/v1/offers/{offer['id']}/accept", headers=auth_header(provider["token"])
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["address"] == "RS Puram, Coimbatore"
    assert accepted.json()["description"] == "Front left tyre is flat"
    assert accepted.json()["location_lat"] == COIMBATORE["lat"]


@pytest.mark.asyncio
async def test_pending_provider_cannot_read_the_full_booking(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="pending-read@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="pending-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])
    headers = auth_header(provider["token"])

    # A dispatched but unaccepted provider must not be able to read the exact
    # location or description through any other booking endpoint.
    detail = await app_client.get(f"/api/v1/bookings/{booking['id']}", headers=headers)
    assert detail.status_code == 404, detail.text
    events = await app_client.get(
        f"/api/v1/bookings/{booking['id']}/events", headers=headers
    )
    assert events.status_code == 404, events.text
    listed = await app_client.get("/api/v1/bookings?as_role=provider", headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.json() == []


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


@pytest.mark.asyncio
async def test_cancelling_a_booking_closes_pending_offers(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="cancel-offers@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="cancel-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])
    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert len(offers.json()) == 1
    offer_id = offers.json()[0]["id"]

    cancelled = await app_client.post(
        f"/api/v1/bookings/{booking['id']}/cancel",
        json={"reason": "changed_mind"},
        headers=auth_header(token),
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"

    # The offer is no longer actionable for the provider.
    after = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert after.status_code == 200, after.text
    assert after.json() == []

    accept = await app_client.post(
        f"/api/v1/offers/{offer_id}/accept",
        headers=auth_header(provider["token"]),
    )
    assert accept.status_code == 409, accept.text
    assert accept.json()["error"]["code"] == "offer_closed"


@pytest.mark.asyncio
async def test_expired_offers_are_hidden_and_the_sweep_expires_the_booking(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="expiry@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="expiry-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])

    # Age the offer past its TTL without going through the sweep yet.
    past = utcnow() - timedelta(minutes=1)
    await db_session.execute(
        update(BookingOffer)
        .where(BookingOffer.booking_id == UUID(booking["id"]))
        .values(expires_at=past)
    )
    await db_session.commit()

    # It is not actionable even before the sweep runs.
    listed = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert listed.status_code == 200, listed.text
    assert listed.json() == []

    swept = await app_client.post(
        "/api/v1/admin/offers/sweep",
        headers=auth_header(provider["admin_token"]),
    )
    assert swept.status_code == 200, swept.text
    assert swept.json()["expired_offers"] >= 1
    assert swept.json()["expired_bookings"] >= 1

    detail = await app_client.get(
        f"/api/v1/bookings/{booking['id']}", headers=auth_header(token)
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "expired"

    events = await app_client.get(
        f"/api/v1/bookings/{booking['id']}/events", headers=auth_header(token)
    )
    assert events.status_code == 200, events.text
    assert any(
        event["to_status"] == "expired" and event["actor_role"] == "system"
        for event in events.json()
    )


@pytest.mark.asyncio
async def test_scheduled_at_must_be_timezone_aware_and_in_the_future(
    app_client,
) -> None:
    customer = await register(app_client, email="schedule-validation@example.com")
    headers = auth_header(customer["access_token"])
    base = {"lat": COIMBATORE["lat"], "lon": COIMBATORE["lon"]}

    naive = await app_client.post(
        "/api/v1/bookings/estimate",
        json={**base, "scheduled_at": "2030-01-01T10:00:00"},
        headers=headers,
    )
    assert naive.status_code == 422, naive.text

    past = await app_client.post(
        "/api/v1/bookings/estimate",
        json={**base, "scheduled_at": "2020-01-01T10:00:00+05:30"},
        headers=headers,
    )
    assert past.status_code == 422, past.text

    future = await app_client.post(
        "/api/v1/bookings/estimate",
        json={**base, "scheduled_at": "2030-01-01T10:00:00+05:30"},
        headers=headers,
    )
    assert future.status_code == 200, future.text


@pytest.mark.asyncio
async def test_sweep_leaves_a_booking_with_a_live_offer_alone(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="live-offer@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)
    provider_user = await register(app_client, email="live-provider@example.com")
    provider = await onboard_provider(
        app_client, db_session, provider_user["access_token"]
    )

    booking = await create_booking(app_client, token, vehicle["id"])
    swept = await app_client.post(
        "/api/v1/admin/offers/sweep",
        headers=auth_header(provider["admin_token"]),
    )
    assert swept.status_code == 200, swept.text

    detail = await app_client.get(
        f"/api/v1/bookings/{booking['id']}", headers=auth_header(token)
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "searching"
    offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert len(offers.json()) == 1


@pytest.mark.asyncio
async def test_sweep_expires_one_lapsed_offer_and_keeps_the_booking_live(
    app_client, db_session
) -> None:
    """A booking with one live and one lapsed offer stays open.

    The sweep must run booking-first for every booking it touches, so it also
    has to discover bookings that only need an individual lapsed offer expired
    (the booking itself is still searching because another offer is live). It
    must then be safe to run repeatedly.
    """
    customer = await register(app_client, email="mixed-offers@example.com")
    token = customer["access_token"]
    vehicle = await create_vehicle(app_client, token)

    first_user = await register(app_client, email="mixed-a@example.com")
    first = await onboard_provider(app_client, db_session, first_user["access_token"])
    second = await onboard_extra_provider(
        app_client,
        db_session,
        first["admin_token"],
        email="mixed-b@example.com",
        display_name="Mixed B",
        lat=COIMBATORE["lat"] + 0.01,
        lon=COIMBATORE["lon"] + 0.01,
    )

    booking = await create_booking(app_client, token, vehicle["id"])

    first_offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(first["token"])
    )
    second_offers = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(second["token"])
    )
    assert len(first_offers.json()) == 1
    assert len(second_offers.json()) == 1

    # Only the first provider's offer lapses; the second stays live.
    await db_session.execute(
        update(BookingOffer)
        .where(BookingOffer.id == UUID(first_offers.json()[0]["id"]))
        .values(expires_at=utcnow() - timedelta(minutes=1))
    )
    await db_session.commit()

    swept = await app_client.post(
        "/api/v1/admin/offers/sweep",
        headers=auth_header(first["admin_token"]),
    )
    assert swept.status_code == 200, swept.text
    assert swept.json()["expired_offers"] == 1
    assert swept.json()["expired_bookings"] == 0

    # The booking is still open because the second offer has not expired.
    detail = await app_client.get(
        f"/api/v1/bookings/{booking['id']}", headers=auth_header(token)
    )
    assert detail.json()["status"] == "searching"
    still_listed = await app_client.get(
        "/api/v1/offers/mine", headers=auth_header(second["token"])
    )
    assert len(still_listed.json()) == 1

    # A second run changes nothing: the sweep is idempotent.
    again = await app_client.post(
        "/api/v1/admin/offers/sweep",
        headers=auth_header(first["admin_token"]),
    )
    assert again.status_code == 200, again.text
    assert again.json()["expired_offers"] == 0
    assert again.json()["expired_bookings"] == 0
