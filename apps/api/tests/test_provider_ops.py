"""Tests for M3 provider operations: Physical Garage PATCH, earnings, team, penalties."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.models import AuditLog, Booking, Payment, Provider, RoleAssignment, User, Vehicle
from app.services.auth import issue_session
from tests.conftest import auth_header, register


async def _admin_headers(db_session) -> dict[str, str]:
    admin = User(
        email=f"ops-admin-{uuid.uuid4().hex[:6]}@clutchd.test",
        full_name="Ops Admin",
        password_hash=hash_password("StrongPassword!123"),
        is_active=True,
        mfa_enabled=True,
    )
    admin.roles.append(RoleAssignment(role="admin"))
    db_session.add(admin)
    await db_session.flush()
    access, _refresh, _csrf, _ttl = await issue_session(
        db_session,
        admin,
        user_agent="pytest",
        ip_address="127.0.0.1",
        mfa_verified=True,
    )
    await db_session.commit()
    return auth_header(access)


@pytest.mark.asyncio
async def test_physical_garage_create_patch_and_isolation(app_client) -> None:
    user = await register(app_client, email=f"pg-{uuid.uuid4().hex[:6]}@example.com")
    headers = auth_header(user["access_token"])

    # Create a mechanic with physical_garage fields -> rejected (422).
    bad_mech = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": "Bad Mech",
            "lat": 11.0168,
            "lon": 76.9558,
            "bay_count": 3,
        },
        headers=headers,
    )
    assert bad_mech.status_code == 422

    # Valid mechanic + physical garage + virtual garage on one account.
    mech = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": "Multi Mech",
            "lat": 11.0168,
            "lon": 76.9558,
            "expertise": ["engine"],
        },
        headers=headers,
    )
    assert mech.status_code == 201, mech.text

    vg = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "virtual_garage",
            "display_name": "Multi VG",
            "lat": 11.0168,
            "lon": 76.9558,
            "expertise": ["engine"],
            "storage_capacity": 5,
            "access_hours": "09:00-19:00",
            "pickup_available": True,
        },
        headers=headers,
    )
    assert vg.status_code == 201, vg.text

    pg = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "physical_garage",
            "display_name": "Multi PG",
            "lat": 11.0168,
            "lon": 76.9558,
            "expertise": ["engine"],
            "bay_count": 4,
            "opening_hours": "08:00-20:00",
        },
        headers=headers,
    )
    assert pg.status_code == 201, pg.text
    pg_body = pg.json()
    assert pg_body["physical_garage_details"] == {
        "bay_count": 4,
        "opening_hours": "08:00-20:00",
    }

    # Partial PATCH updates bay_count while preserving opening_hours.
    patched = await app_client.patch(
        f"/api/v1/providers/{pg_body['id']}",
        json={"bay_count": 6},
        headers=headers,
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["physical_garage_details"] == {
        "bay_count": 6,
        "opening_hours": "08:00-20:00",
    }

    # Reject PG fields on mechanic PATCH.
    cross_patch = await app_client.patch(
        f"/api/v1/providers/{mech.json()['id']}",
        json={"bay_count": 2},
        headers=headers,
    )
    assert cross_patch.status_code == 422
    assert cross_patch.json()["error"]["code"] == "physical_garage_only"

    # Reject explicit null bay_count on PG PATCH.
    null_bay = await app_client.patch(
        f"/api/v1/providers/{pg_body['id']}",
        json={"bay_count": None},
        headers=headers,
    )
    assert null_bay.status_code == 422
    assert null_bay.json()["error"]["code"] == "invalid_physical_garage_details"


@pytest.mark.asyncio
async def test_provider_earnings_captures_only_and_team_permissions(
    app_client, db_session
) -> None:
    owner = await register(app_client, email=f"own-{uuid.uuid4().hex[:6]}@example.com")
    member_user = await register(
        app_client, email=f"mem-{uuid.uuid4().hex[:6]}@example.com"
    )
    customer = await register(
        app_client, email=f"cust-{uuid.uuid4().hex[:6]}@example.com"
    )
    owner_headers = auth_header(owner["access_token"])
    member_headers = auth_header(member_user["access_token"])

    pg = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "physical_garage",
            "display_name": "Earnings Garage",
            "lat": 11.0168,
            "lon": 76.9558,
            "expertise": ["engine"],
            "bay_count": 3,
        },
        headers=owner_headers,
    )
    assert pg.status_code == 201, pg.text
    provider_id = uuid.UUID(pg.json()["id"])

    # Create bookings + payments across statuses.
    cust_row = (
        await db_session.execute(
            select(User).where(User.email == customer["user"]["email"])
        )
    ).scalar_one()
    vehicle = Vehicle(
        owner_user_id=cust_row.id,
        make="Maruti",
        model="Swift",
        plate_normalized="TN37AB1234",
    )
    db_session.add(vehicle)
    await db_session.flush()
    b1 = Booking(
        customer_id=cust_row.id,
        vehicle_id=vehicle.id,
        provider_id=provider_id,
        status="completed",
        issue_tag="engine",
        location_lat=11.0168,
        location_lon=76.9558,
        total_paise=125_000,
    )
    b2 = Booking(
        customer_id=cust_row.id,
        vehicle_id=vehicle.id,
        provider_id=provider_id,
        status="completed",
        issue_tag="engine",
        location_lat=11.0168,
        location_lon=76.9558,
        total_paise=75_000,
    )
    b3 = Booking(
        customer_id=cust_row.id,
        vehicle_id=vehicle.id,
        provider_id=provider_id,
        status="payment_pending",
        issue_tag="engine",
        location_lat=11.0168,
        location_lon=76.9558,
        total_paise=50_000,
    )
    db_session.add_all([b1, b2, b3])
    await db_session.flush()

    db_session.add_all(
        [
            Payment(
                booking_id=b1.id,
                method="razorpay",
                status="captured",
                amount_paise=125_000,
                currency="INR",
                idempotency_key=f"earn-1-{uuid.uuid4().hex[:8]}",
            ),
            Payment(
                booking_id=b2.id,
                method="cash",
                status="captured",
                amount_paise=75_000,
                currency="INR",
                idempotency_key=f"earn-2-{uuid.uuid4().hex[:8]}",
            ),
            Payment(
                booking_id=b3.id,
                method="razorpay",
                status="pending",
                amount_paise=50_000,
                currency="INR",
                idempotency_key=f"earn-3-{uuid.uuid4().hex[:8]}",
            ),
            Payment(
                booking_id=b2.id,
                method="qr",
                status="refunded",
                amount_paise=10_000,
                currency="INR",
                idempotency_key=f"earn-4-{uuid.uuid4().hex[:8]}",
            ),
        ]
    )
    await db_session.commit()

    # Owner adds member.
    add_res = await app_client.post(
        f"/api/v1/providers/{provider_id}/members",
        json={"email": member_user["user"]["email"]},
        headers=owner_headers,
    )
    assert add_res.status_code == 201, add_res.text

    # Duplicate add fails with 409.
    dup_res = await app_client.post(
        f"/api/v1/providers/{provider_id}/members",
        json={"email": member_user["user"]["email"]},
        headers=owner_headers,
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["error"]["code"] == "member_exists"

    # Member can view team list, but NOT owner-only financial summary.
    members_res = await app_client.get(
        f"/api/v1/providers/{provider_id}/members", headers=member_headers
    )
    assert members_res.status_code == 200
    assert len(members_res.json()) == 2

    member_summary = await app_client.get(
        f"/api/v1/providers/{provider_id}/payment-summary", headers=member_headers
    )
    assert member_summary.status_code == 404

    summary_res = await app_client.get(
        f"/api/v1/providers/{provider_id}/payment-summary", headers=owner_headers
    )
    assert summary_res.status_code == 200
    summary = summary_res.json()
    assert summary["total_captured_payments_paise"] == 200_000
    assert summary["captured_count"] == 2
    assert summary["by_method"] == {"razorpay": 125_000, "cash": 75_000}
    assert summary["is_net_earnings"] is False
    assert summary["is_withdrawable_balance"] is False
    assert "not implemented" in summary["ledger_note"].lower()

    # Member cannot add/remove team members (owner-only).
    unauth_add = await app_client.post(
        f"/api/v1/providers/{provider_id}/members",
        json={"email": customer["user"]["email"]},
        headers=member_headers,
    )
    assert unauth_add.status_code == 404

    # Owner cannot remove self.
    self_del = await app_client.delete(
        f"/api/v1/providers/{provider_id}/members/{owner['user']['id']}",
        headers=owner_headers,
    )
    assert self_del.status_code == 409
    assert self_del.json()["error"]["code"] == "cannot_remove_owner"

    # Owner removes member cleanly.
    del_res = await app_client.delete(
        f"/api/v1/providers/{provider_id}/members/{member_user['user']['id']}",
        headers=owner_headers,
    )
    assert del_res.status_code == 204


@pytest.mark.asyncio
async def test_admin_penalty_and_suspension_audited(app_client, db_session) -> None:
    admin_headers = await _admin_headers(db_session)
    owner = await register(app_client, email=f"pen-{uuid.uuid4().hex[:6]}@example.com")
    owner_headers = auth_header(owner["access_token"])

    res = await app_client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": "Penalty Mech",
            "lat": 11.0168,
            "lon": 76.9558,
            "expertise": ["engine"],
        },
        headers=owner_headers,
    )
    assert res.status_code == 201, res.text
    provider_id = uuid.UUID(res.json()["id"])

    provider = await db_session.get(Provider, provider_id)
    assert provider is not None
    provider.verified = True
    provider.status = "verified"
    provider.available = True
    await db_session.commit()

    # Missing reason rejected.
    bad = await app_client.post(
        f"/api/v1/admin/providers/{provider_id}/penalty",
        json={"penalized": True, "suspend": True, "reason": "   "},
        headers=admin_headers,
    )
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "penalty_reason_required"

    # Penalize + suspend takes provider offline and audits.
    pen = await app_client.post(
        f"/api/v1/admin/providers/{provider_id}/penalty",
        json={"penalized": True, "suspend": True, "reason": "Repeated no-show"},
        headers=admin_headers,
    )
    assert pen.status_code == 200, pen.text
    assert pen.json()["penalized"] is True
    assert pen.json()["available"] is False
    assert pen.json()["status"] == "suspended"

    # Unpenalize restores verified status.
    unpen = await app_client.post(
        f"/api/v1/admin/providers/{provider_id}/penalty",
        json={"penalized": False, "reason": "Appeal approved"},
        headers=admin_headers,
    )
    assert unpen.status_code == 200, unpen.text
    assert unpen.json()["penalized"] is False
    assert unpen.json()["status"] == "verified"

    audits = list(
        (
            await db_session.execute(
                select(AuditLog).where(
                    AuditLog.entity_type == "provider",
                    AuditLog.entity_id == str(provider_id),
                )
            )
        ).scalars()
    )
    assert {a.action for a in audits} == {"provider.penalize", "provider.unpenalize"}
