from __future__ import annotations

import pytest

from tests.conftest import auth_header, register


@pytest.mark.asyncio
async def test_register_login_refresh_and_me(app_client) -> None:
    payload = await register(app_client, email="rider@example.com")
    assert payload["user"]["roles"] == ["customer"]
    token = payload["access_token"]
    assert payload["refresh_token"]

    me = await app_client.get("/api/v1/me", headers=auth_header(token))
    assert me.status_code == 200, me.text
    assert me.json()["email"] == "rider@example.com"

    login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "rider@example.com", "password": "StrongPass1"},
        headers={"X-Client-Type": "mobile"},
    )
    assert login.status_code == 200, login.text
    refresh_token = login.json()["refresh_token"]

    rotated = await app_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": refresh_token},
        headers={"X-Client-Type": "mobile"},
    )
    assert rotated.status_code == 200, rotated.text
    assert rotated.json()["access_token"]

    # Replaying the old refresh token must revoke the whole family.
    replay = await app_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": refresh_token},
        headers={"X-Client-Type": "mobile"},
    )
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "refresh_reused"

    # The newly issued access token belonged to the revoked family.
    check = await app_client.get(
        "/api/v1/me", headers=auth_header(rotated.json()["access_token"])
    )
    assert check.status_code == 401


@pytest.mark.asyncio
async def test_login_failures_are_generic(app_client) -> None:
    await register(app_client, email="ghost@example.com")
    response = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "ghost@example.com", "password": "WrongPass1"},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_credentials"

    unknown = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "nobody@example.com", "password": "WrongPass1"},
    )
    assert unknown.status_code == 401
    assert unknown.json()["error"]["code"] == "invalid_credentials"


@pytest.mark.asyncio
async def test_weak_password_and_duplicate_email(app_client) -> None:
    weak = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "weak@example.com", "password": "short", "full_name": "Weak"},
    )
    assert weak.status_code == 422

    await register(app_client, email="dupe@example.com")
    duplicate = await app_client.post(
        "/api/v1/auth/register",
        json={
            "email": "DUPE@example.com",
            "password": "StrongPass1",
            "full_name": "Dupe",
        },
    )
    assert duplicate.status_code == 409


@pytest.mark.asyncio
async def test_password_reset_flow(app_client) -> None:
    await register(app_client, email="reset@example.com")
    forgot = await app_client.post(
        "/api/v1/auth/password/forgot", json={"email": "reset@example.com"}
    )
    assert forgot.status_code == 200
    code = forgot.json()["debug_code"]

    reset = await app_client.post(
        "/api/v1/auth/password/reset",
        json={
            "email": "reset@example.com",
            "code": code,
            "new_password": "NewStrongPass2",
        },
    )
    assert reset.status_code == 204

    login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "reset@example.com", "password": "NewStrongPass2"},
        headers={"X-Client-Type": "mobile"},
    )
    assert login.status_code == 200

    # Unknown emails get the same generic response and no code.
    unknown = await app_client.post(
        "/api/v1/auth/password/forgot", json={"email": "nobody@example.com"}
    )
    assert unknown.status_code == 200
    assert "debug_code" not in unknown.json()


@pytest.mark.asyncio
async def test_vehicles_crud_and_plate_validation(app_client) -> None:
    token = (await register(app_client, email="garage@example.com"))["access_token"]
    headers = auth_header(token)

    bad = await app_client.post(
        "/api/v1/vehicles",
        json={"make": "Maruti", "model": "Swift", "plate": "nonsense"},
        headers=headers,
    )
    assert bad.status_code == 422

    created = await app_client.post(
        "/api/v1/vehicles",
        json={
            "make": "Maruti",
            "model": "Swift",
            "year": 2021,
            "plate": "tn 38 ab 1234",
            "fuel_type": "petrol",
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    vehicle = created.json()
    assert vehicle["plate"] == "TN38AB1234"

    listed = await app_client.get("/api/v1/vehicles", headers=headers)
    assert len(listed.json()) == 1

    duplicate = await app_client.post(
        "/api/v1/vehicles",
        json={"make": "Maruti", "model": "Swift", "plate": "TN-38-AB-1234"},
        headers=headers,
    )
    assert duplicate.status_code == 409

    updated = await app_client.patch(
        f"/api/v1/vehicles/{vehicle['id']}",
        json={"nickname": "Daily"},
        headers=headers,
    )
    assert updated.json()["nickname"] == "Daily"

    deleted = await app_client.delete(
        f"/api/v1/vehicles/{vehicle['id']}", headers=headers
    )
    assert deleted.status_code == 204
