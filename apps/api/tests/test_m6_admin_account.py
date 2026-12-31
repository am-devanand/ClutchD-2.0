"""Tests for M6 admin booking inspection/override and account export/deletion."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.models import AuditLog, AuthSession, Booking, RoleAssignment, User, Vehicle
from app.services.auth import issue_session
from tests.conftest import auth_header, register


async def _admin_headers(db_session) -> dict[str, str]:
    admin = User(
        email=f"m6-admin-{uuid.uuid4().hex[:6]}@clutchd.test",
        full_name="M6 Admin",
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
async def test_admin_inspect_and_override_booking_audited(app_client, db_session) -> None:
    admin_headers = await _admin_headers(db_session)
    customer = await register(app_client, email=f"m6c-{uuid.uuid4().hex[:6]}@example.com")
    cust_row = (
        await db_session.execute(
            select(User).where(User.email == customer["user"]["email"])
        )
    ).scalar_one()
    vehicle = Vehicle(
        owner_user_id=cust_row.id,
        make="Tata",
        model="Nexon",
        plate_normalized=f"TN37BB{uuid.uuid4().int % 9000 + 1000}",
    )
    db_session.add(vehicle)
    await db_session.flush()
    booking = Booking(
        customer_id=cust_row.id,
        vehicle_id=vehicle.id,
        status="searching",
        issue_tag="engine",
        location_lat=11.0168,
        location_lon=76.9558,
        total_paise=0,
    )
    db_session.add(booking)
    await db_session.commit()

    inspected = await app_client.get(
        f"/api/v1/admin/bookings/{booking.id}", headers=admin_headers
    )
    assert inspected.status_code == 200, inspected.text
    assert inspected.json()["id"] == str(booking.id)
    assert "events" in inspected.json()
    assert "offers" in inspected.json()
    assert "payments" in inspected.json()

    overridden = await app_client.post(
        f"/api/v1/admin/bookings/{booking.id}/override",
        json={"target_status": "cancelled", "reason": "Customer called support"},
        headers=admin_headers,
    )
    assert overridden.status_code == 200, overridden.text
    assert overridden.json()["from_status"] == "searching"
    assert overridden.json()["status"] == "cancelled"

    audits = list(
        (
            await db_session.execute(
                select(AuditLog).where(
                    AuditLog.action == "booking.admin_override",
                    AuditLog.entity_id == str(booking.id),
                )
            )
        ).scalars()
    )
    assert len(audits) == 1


@pytest.mark.asyncio
async def test_account_export_and_deletion_request(app_client, db_session) -> None:
    user = await register(app_client, email=f"dpdp-{uuid.uuid4().hex[:6]}@example.com")
    headers = auth_header(user["access_token"])
    user_id = uuid.UUID(user["user"]["id"])

    exported = await app_client.get("/api/v1/me/export", headers=headers)
    assert exported.status_code == 200, exported.text
    body = exported.json()
    assert body["profile"]["email"] == user["user"]["email"]
    assert "password_hash" not in str(body)
    assert "mfa_secret" not in str(body)
    assert "retention_note" in body

    unconfirmed = await app_client.post(
        "/api/v1/me/delete-request", json={"confirm": False}, headers=headers
    )
    assert unconfirmed.status_code == 422
    assert unconfirmed.json()["error"]["code"] == "delete_confirmation_required"

    deleted = await app_client.post(
        "/api/v1/me/delete-request",
        json={"confirm": True, "reason": "No longer need account"},
        headers=headers,
    )
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["status"] == "deactivated"
    assert deleted.json()["sessions_revoked"] is True

    active_sessions = list(
        (
            await db_session.execute(
                select(AuthSession).where(
                    AuthSession.user_id == user_id,
                    AuthSession.revoked_at.is_(None),
                )
            )
        ).scalars()
    )
    assert active_sessions == []

    # Subsequent authenticated request is rejected because sessions are revoked.
    after = await app_client.get("/api/v1/me", headers=headers)
    assert after.status_code in (401, 403)
