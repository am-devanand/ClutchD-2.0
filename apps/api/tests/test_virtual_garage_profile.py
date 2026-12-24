"""Virtual Garage profile management (VG-01).

Creation/retrieval/partial-update of VirtualGarageDetails through the public
provider API, kind gating, validation, and ownership — while mechanic and
physical-garage flows keep working unchanged.
"""

from __future__ import annotations

import pytest

import app.models  # noqa: F401  # registers all tables for prepared_db when run standalone
from tests.conftest import auth_header, register

VG_PAYLOAD = {
    "kind": "virtual_garage",
    "display_name": "SafePark Storage",
    "lat": 11.0168,
    "lon": 76.9558,
    "city": "Coimbatore",
    "phone": "9843000000",
    "address_line": "12 Mill Road",
    "description": "Secure monitored vehicle storage",
    "services": ["general_service"],
    "storage_capacity": 14,
    "access_hours": "06:00-22:00, all days",
    "pickup_available": True,
}


def _vg_payload(**overrides) -> dict:
    return {**VG_PAYLOAD, **overrides}


async def _create(app_client, email: str, payload: dict) -> dict:
    account = await register(app_client, email=email)
    response = await app_client.post(
        "/api/v1/providers",
        json=payload,
        headers=auth_header(account["access_token"]),
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio
async def test_create_virtual_garage_with_all_details(app_client) -> None:
    created = await _create(app_client, "vg-owner@example.com", _vg_payload())

    assert created["kind"] == "virtual_garage"
    assert created["virtual_garage_details"] == {
        "storage_capacity": 14,
        "access_hours": "06:00-22:00, all days",
        "pickup_available": True,
    }
    # Server-owned fields are never client-settable.
    assert created["verified"] is False
    assert created["available"] is False


@pytest.mark.asyncio
async def test_retrieve_saved_virtual_garage_details(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(),
        headers=auth_header(account["access_token"]),
    )
    assert created.status_code == 201, created.text

    mine = await app_client.get(
        "/api/v1/providers/me", headers=auth_header(account["access_token"])
    )
    assert mine.status_code == 200, mine.text
    (stored,) = mine.json()
    assert stored["virtual_garage_details"]["storage_capacity"] == 14
    assert stored["virtual_garage_details"]["access_hours"] == "06:00-22:00, all days"
    assert stored["virtual_garage_details"]["pickup_available"] is True


@pytest.mark.asyncio
async def test_partial_update_preserves_unspecified_values(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(),
        headers=auth_header(account["access_token"]),
    )
    provider_id = created.json()["id"]
    headers = auth_header(account["access_token"])

    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"access_hours": "05:00-23:00"},
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["virtual_garage_details"] == {
        "storage_capacity": 14,
        "access_hours": "05:00-23:00",
        "pickup_available": True,
    }
    # Untouched business fields survive too.
    assert body["display_name"] == "SafePark Storage"
    assert body["city"] == "Coimbatore"
    assert body["phone"] == "9843000000"
    assert body["base_lat"] == 11.0168

    # And a VG-only field update leaves the rest of the profile intact.
    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"storage_capacity": 20, "pickup_available": False},
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    details = updated.json()["virtual_garage_details"]
    assert details["storage_capacity"] == 20
    assert details["access_hours"] == "05:00-23:00"
    assert details["pickup_available"] is False


@pytest.mark.asyncio
async def test_update_business_fields_and_location(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(),
        headers=auth_header(account["access_token"]),
    )
    provider_id = created.json()["id"]

    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={
            "display_name": "SafePark 24x7",
            "city": "Madurai",
            "address_line": "1 Temple Street",
            "phone": "9843111111",
            "description": "Updated description",
            "lat": 9.9252,
            "lon": 78.1198,
        },
        headers=auth_header(account["access_token"]),
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["display_name"] == "SafePark 24x7"
    assert body["city"] == "Madurai"
    assert body["address_line"] == "1 Temple Street"
    assert body["phone"] == "9843111111"
    assert body["description"] == "Updated description"
    assert body["base_lat"] == 9.9252
    assert body["base_lon"] == 78.1198
    # VG details untouched by a business-only update.
    assert body["virtual_garage_details"]["storage_capacity"] == 14


@pytest.mark.asyncio
async def test_invalid_capacity_rejected(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    headers = auth_header(account["access_token"])

    create = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(storage_capacity=-1),
        headers=headers,
    )
    assert create.status_code == 422, create.text

    created = await app_client.post(
        "/api/v1/providers", json=_vg_payload(), headers=headers
    )
    assert created.status_code == 201, created.text
    update = await app_client.patch(
        f"/api/v1/providers/{created.json()['id']}",
        json={"storage_capacity": -5},
        headers=headers,
    )
    assert update.status_code == 422, update.text


@pytest.mark.asyncio
async def test_invalid_access_hours_rejected(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    headers = auth_header(account["access_token"])
    too_long = "x" * 81

    create = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(access_hours=too_long),
        headers=headers,
    )
    assert create.status_code == 422, create.text

    created = await app_client.post(
        "/api/v1/providers", json=_vg_payload(), headers=headers
    )
    assert created.status_code == 201, created.text
    update = await app_client.patch(
        f"/api/v1/providers/{created.json()['id']}",
        json={"access_hours": too_long},
        headers=headers,
    )
    assert update.status_code == 422, update.text


@pytest.mark.asyncio
async def test_non_vg_provider_cannot_receive_vg_details(app_client) -> None:
    account = await register(app_client, email="mech@example.com")
    headers = auth_header(account["access_token"])

    # Creation: VG fields on a mechanic are rejected, not silently dropped.
    create = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(kind="mechanic"),
        headers=headers,
    )
    assert create.status_code == 422, create.text

    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(
            kind="mechanic",
            storage_capacity=None,
            access_hours=None,
            pickup_available=None,
        ),
        headers=headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["virtual_garage_details"] is None

    update = await app_client.patch(
        f"/api/v1/providers/{created.json()['id']}",
        json={"storage_capacity": 3},
        headers=headers,
    )
    assert update.status_code == 422, update.text
    assert update.json()["error"]["code"] == "virtual_garage_only"


@pytest.mark.asyncio
async def test_unauthorized_user_cannot_edit_another_provider(app_client) -> None:
    owner = await register(app_client, email="owner@example.com")
    intruder = await register(app_client, email="intruder@example.com")

    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(),
        headers=auth_header(owner["access_token"]),
    )
    assert created.status_code == 201, created.text

    response = await app_client.patch(
        f"/api/v1/providers/{created.json()['id']}",
        json={"storage_capacity": 99, "display_name": "Hijacked"},
        headers=auth_header(intruder["access_token"]),
    )
    assert response.status_code == 404, response.text


@pytest.mark.asyncio
async def test_mechanic_and_physical_garage_flows_remain_valid(app_client) -> None:
    mechanic = await _create(
        app_client,
        "mech@example.com",
        {
            "kind": "mechanic",
            "display_name": "City Mechanic",
            "lat": 11.0,
            "lon": 76.95,
            "services": ["brake_repair"],
        },
    )
    assert mechanic["virtual_garage_details"] is None
    assert mechanic["services"] == ["brake_repair"]
    assert mechanic["expertise"] == ["brakes"]

    garage = await _create(
        app_client,
        "garage@example.com",
        {
            "kind": "physical_garage",
            "display_name": "Main Road Garage",
            "lat": 11.0,
            "lon": 76.95,
            "services": ["general_service"],
            "bay_count": 4,
            "opening_hours": "09:00-19:00",
        },
    )
    assert garage["virtual_garage_details"] is None
    assert garage["kind"] == "physical_garage"


@pytest.mark.asyncio
async def test_unknown_service_still_rejected_for_vg(app_client) -> None:
    account = await register(app_client, email="vg-owner@example.com")
    response = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(services=["not_a_service"]),
        headers=auth_header(account["access_token"]),
    )
    assert response.status_code == 422, response.text


# ── Capacity bounds (signed 32-bit column) ─────────────────────────────────


@pytest.mark.asyncio
async def test_capacity_boundaries_on_create(app_client) -> None:
    # Zero and the exact int32 max are accepted (one provider per owner/kind,
    # so each accepted capacity uses its own account).
    for index, capacity in enumerate((0, 2_147_483_647)):
        account = await register(
            app_client, email=f"cap-{index}@example.com"
        )
        headers = auth_header(account["access_token"])
        response = await app_client.post(
            "/api/v1/providers",
            json=_vg_payload(
                display_name=f"Cap {index}", storage_capacity=capacity
            ),
            headers=headers,
        )
        assert response.status_code == 201, response.text
        assert (
            response.json()["virtual_garage_details"]["storage_capacity"]
            == capacity
        )

    # One past the max and an astronomical value are 422 (SQLite would
    # otherwise accept them silently; the schema must not).
    account = await register(app_client, email="cap-too-big@example.com")
    headers = auth_header(account["access_token"])
    for capacity in (2_147_483_648, 10**30):
        rejected = await app_client.post(
            "/api/v1/providers",
            json=_vg_payload(display_name="Too Big", storage_capacity=capacity),
            headers=headers,
        )
        assert rejected.status_code == 422, rejected.text


@pytest.mark.asyncio
async def test_capacity_boundaries_on_update_preserve_saved(app_client) -> None:
    account = await register(app_client, email="cap-upd@example.com")
    headers = auth_header(account["access_token"])
    created = await app_client.post(
        "/api/v1/providers", json=_vg_payload(), headers=headers
    )
    assert created.status_code == 201, created.text
    provider_id = created.json()["id"]

    for capacity in (0, 2_147_483_647):
        ok = await app_client.patch(
            f"/api/v1/providers/{provider_id}",
            json={"storage_capacity": capacity},
            headers=headers,
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["virtual_garage_details"]["storage_capacity"] == capacity

    for capacity in (2_147_483_648, 10**30):
        rejected = await app_client.patch(
            f"/api/v1/providers/{provider_id}",
            json={"storage_capacity": capacity},
            headers=headers,
        )
        assert rejected.status_code == 422, rejected.text

    mine = await app_client.get(
        "/api/v1/providers/me", headers=headers
    )
    assert mine.status_code == 200, mine.text
    (stored,) = mine.json()
    assert stored["virtual_garage_details"]["storage_capacity"] == 2_147_483_647


# ── display_name normalization (strip before length validation) ────────────


@pytest.mark.asyncio
async def test_display_name_whitespace_normalization(app_client) -> None:
    account = await register(app_client, email="names@example.com")
    headers = auth_header(account["access_token"])

    for bad in ("  ", "   ", " a "):
        rejected = await app_client.post(
            "/api/v1/providers",
            json=_vg_payload(display_name=bad),
            headers=headers,
        )
        assert rejected.status_code == 422, (bad, rejected.text)

    created = await app_client.post(
        "/api/v1/providers",
        json=_vg_payload(display_name=" SafePark "),
        headers=headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["display_name"] == "SafePark"
    provider_id = created.json()["id"]

    # Update path follows the identical rule, and failures leave data intact.
    for bad in ("  ", " b "):
        rejected = await app_client.patch(
            f"/api/v1/providers/{provider_id}",
            json={"display_name": bad},
            headers=headers,
        )
        assert rejected.status_code == 422, (bad, rejected.text)

    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"display_name": " SafePark 24x7 "},
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["display_name"] == "SafePark 24x7"

    mine = await app_client.get("/api/v1/providers/me", headers=headers)
    (stored,) = mine.json()
    assert stored["display_name"] == "SafePark 24x7"


@pytest.mark.asyncio
async def test_explicit_null_display_name_rejected_and_preserved(
    app_client,
) -> None:
    """PATCH with display_name=null must be 422 (never 500), while omitting
    the field keeps preserving the saved name."""
    account = await register(app_client, email="null-name@example.com")
    headers = auth_header(account["access_token"])
    created = await app_client.post(
        "/api/v1/providers", json=_vg_payload(), headers=headers
    )
    assert created.status_code == 201, created.text
    provider_id = created.json()["id"]
    assert created.json()["display_name"] == "SafePark Storage"

    rejected = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"display_name": None},
        headers=headers,
    )
    assert rejected.status_code == 422, rejected.text

    mine = await app_client.get("/api/v1/providers/me", headers=headers)
    assert mine.status_code == 200, mine.text
    (stored,) = mine.json()
    assert stored["display_name"] == "SafePark Storage"

    # Omitting the field still preserves it.
    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"storage_capacity": 7},
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["display_name"] == "SafePark Storage"
