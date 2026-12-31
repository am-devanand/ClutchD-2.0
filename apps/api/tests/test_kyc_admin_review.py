"""Integration tests for VG-02 admin review, verification gate & safe preview (M2c)."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select, text

from app.core.security import hash_password
from app.jobs.scan_kyc import scan_kyc_batch
from app.models import AuditLog, ProviderKYCDocument, RoleAssignment, User
from app.services.auth import issue_session
from app.services.kyc_scanner import EICAR_SIGNATURE, FakeMalwareScanner
from app.services.kyc_storage import (
    LocalFakeKycObjectStore,
    set_kyc_object_store_override,
)
from tests.conftest import auth_header, register
from tests.kyc_test_helper import VALID_PNG_BYTES


@pytest.fixture
def fake_store():
    store = LocalFakeKycObjectStore(require_versioning=True)
    set_kyc_object_store_override(store)
    try:
        yield store
    finally:
        set_kyc_object_store_override(None)


async def _make_mfa_admin(client, db_session, email: str | None = None) -> tuple[str, User]:
    email = email or f"admin-{uuid.uuid4().hex[:6]}@example.com"
    user = User(
        email=email,
        full_name="KYC Admin",
        password_hash=hash_password("StrongPass1"),
        is_active=True,
        mfa_enabled=True,
        locale="en",
    )
    user.roles.append(RoleAssignment(role="admin"))
    db_session.add(user)
    await db_session.flush()
    access, _refresh, _csrf, _ttl = await issue_session(
        db_session,
        user,
        user_agent="pytest",
        ip_address="127.0.0.1",
        mfa_verified=True,
    )
    await db_session.commit()
    return access, user


async def _create_provider(client, headers: dict[str, str]) -> dict:
    res = await client.post(
        "/api/v1/providers",
        json={
            "kind": "virtual_garage",
            "display_name": "Review VG",
            "lat": 11.0168,
            "lon": 76.9558,
            "city": "Coimbatore",
            "expertise": ["engine"],
            "storage_capacity": 5,
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    return res.json()


@pytest.mark.asyncio
async def test_full_admin_review_preview_and_verify_lifecycle(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    owner = await register(app_client, email="m2c-owner@example.com")
    owner_headers = auth_header(owner["access_token"])
    provider = await _create_provider(app_client, owner_headers)
    admin_token, admin_user = await _make_mfa_admin(app_client, db_session)
    admin_headers = auth_header(admin_token)

    upload = await app_client.post(
        f"/api/v1/providers/{provider['id']}/kyc/upload",
        data={"document_type": "aadhaar", "identifier_masked": "XXXX-7788"},
        files={"file": ("doc.png", VALID_PNG_BYTES, "image/png")},
        headers=owner_headers,
    )
    assert upload.status_code == 201, upload.text
    doc_id = upload.json()["id"]

    # Unscanned document cannot be approved or previewed.
    unscanned_approve = await app_client.post(
        f"/api/v1/admin/kyc/{doc_id}/review",
        json={"status": "approved"},
        headers=admin_headers,
    )
    assert unscanned_approve.status_code == 409
    assert unscanned_approve.json()["error"]["code"] == "kyc_evidence_not_eligible"

    unscanned_preview = await app_client.get(
        f"/api/v1/admin/kyc/{doc_id}/preview",
        headers=admin_headers,
    )
    assert unscanned_preview.status_code == 409

    # Scan clean.
    scan_res = await scan_kyc_batch(
        db_session, object_store=fake_store, scanner=FakeMalwareScanner()
    )
    assert scan_res.clean == 1

    # Admin queue exposes eligibility without leaking storage_key / file_key.
    queue = await app_client.get(
        "/api/v1/admin/kyc?status=pending&scan_status=clean",
        headers=admin_headers,
    )
    assert queue.status_code == 200
    item = queue.json()[0]
    assert item["evidence_eligible"] is True
    assert item["preview_available"] is True
    assert "storage_key" not in item
    assert "file_key" not in item

    # Preview metadata + page bytes carry strict sandboxing headers and audit logs.
    meta = await app_client.get(
        f"/api/v1/admin/kyc/{doc_id}/preview", headers=admin_headers
    )
    assert meta.status_code == 200, meta.text
    assert meta.json()["page_count"] == 1

    page = await app_client.get(
        f"/api/v1/admin/kyc/{doc_id}/preview/pages/1", headers=admin_headers
    )
    assert page.status_code == 200, page.text
    assert page.headers["content-type"] == "image/png"
    assert page.headers["x-content-type-options"] == "nosniff"
    assert page.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert page.headers["cache-control"] == "no-store, private"
    assert page.content.startswith(b"\x89PNG\r\n\x1a\n")

    # Approve and verify provider succeeds.
    approve = await app_client.post(
        f"/api/v1/admin/kyc/{doc_id}/review",
        json={"status": "approved", "notes": "Clear document"},
        headers=admin_headers,
    )
    assert approve.status_code == 200, approve.text

    verify = await app_client.post(
        f"/api/v1/admin/providers/{provider['id']}/verify",
        json={"verified": True},
        headers=admin_headers,
    )
    assert verify.status_code == 200, verify.text
    assert verify.json()["verified"] is True

    # Reviewer snapshot survives reviewer user deletion.
    doc_row = await db_session.get(ProviderKYCDocument, uuid.UUID(doc_id))
    assert doc_row is not None
    admin_id = admin_user.id
    admin_email = admin_user.email
    assert doc_row.reviewer_user_id_snapshot == admin_id
    assert doc_row.reviewer_email_snapshot == admin_email
    await db_session.execute(text("PRAGMA foreign_keys=ON"))
    await db_session.delete(admin_user)
    await db_session.commit()
    await db_session.refresh(doc_row)
    assert doc_row.reviewed_by_user_id is None
    assert doc_row.reviewer_user_id_snapshot == admin_id
    assert doc_row.reviewer_email_snapshot == admin_email

    audit_actions = {
        row.action
        for row in (await db_session.execute(select(AuditLog))).scalars()
    }
    assert "kyc.preview_accessed" in audit_actions
    assert "kyc.preview_page_viewed" in audit_actions
    assert "kyc.approved" in audit_actions
    assert "provider.verify" in audit_actions


@pytest.mark.asyncio
async def test_reject_infected_supersede_and_auth_rules(
    app_client, db_session, fake_store: LocalFakeKycObjectStore
) -> None:
    owner = await register(app_client, email="m2c-rules@example.com")
    owner_headers = auth_header(owner["access_token"])
    provider = await _create_provider(app_client, owner_headers)
    admin_token, _ = await _make_mfa_admin(app_client, db_session)
    admin_headers = auth_header(admin_token)

    # Non-admin gets 403.
    denied = await app_client.get("/api/v1/admin/kyc", headers=owner_headers)
    assert denied.status_code == 403

    # Reject without reason fails 422; with reason succeeds.
    u1 = await app_client.post(
        f"/api/v1/providers/{provider['id']}/kyc/upload",
        data={"document_type": "aadhaar"},
        files={"file": ("a.png", VALID_PNG_BYTES, "image/png")},
        headers=owner_headers,
    )
    doc1_id = u1.json()["id"]
    bad_reject = await app_client.post(
        f"/api/v1/admin/kyc/{doc1_id}/review",
        json={"status": "rejected"},
        headers=admin_headers,
    )
    assert bad_reject.status_code == 422
    ok_reject = await app_client.post(
        f"/api/v1/admin/kyc/{doc1_id}/review",
        json={"status": "rejected", "rejection_reason": "unreadable_document"},
        headers=admin_headers,
    )
    assert ok_reject.status_code == 200
    assert ok_reject.json()["rejection_reason"] == "unreadable_document"

    # Infected PDF cannot be approved or previewed.
    u_inf = await app_client.post(
        f"/api/v1/providers/{provider['id']}/kyc/upload",
        data={"document_type": "gst"},
        files={"file": ("bad.pdf", b"%PDF-1.7\n" + EICAR_SIGNATURE, "application/pdf")},
        headers=owner_headers,
    )
    inf_id = u_inf.json()["id"]
    await scan_kyc_batch(db_session, object_store=fake_store, scanner=FakeMalwareScanner())
    inf_approve = await app_client.post(
        f"/api/v1/admin/kyc/{inf_id}/review",
        json={"status": "approved"},
        headers=admin_headers,
    )
    assert inf_approve.status_code == 409
    inf_preview = await app_client.get(
        f"/api/v1/admin/kyc/{inf_id}/preview", headers=admin_headers
    )
    assert inf_preview.status_code == 409

    # Provider cannot be verified without any eligible approved doc.
    v_fail = await app_client.post(
        f"/api/v1/admin/providers/{provider['id']}/verify",
        json={"verified": True},
        headers=admin_headers,
    )
    assert v_fail.status_code == 409
    assert v_fail.json()["error"]["code"] == "kyc_required"

    # Superseding approved doc with a second clean approved doc works.
    d_a = (
        await app_client.post(
            f"/api/v1/providers/{provider['id']}/kyc/upload",
            data={"document_type": "driving_licence"},
            files={"file": ("dl1.png", VALID_PNG_BYTES, "image/png")},
            headers=owner_headers,
        )
    ).json()["id"]
    d_b = (
        await app_client.post(
            f"/api/v1/providers/{provider['id']}/kyc/upload",
            data={"document_type": "driving_licence"},
            files={"file": ("dl2.png", VALID_PNG_BYTES, "image/png")},
            headers=owner_headers,
        )
    ).json()["id"]
    await scan_kyc_batch(db_session, object_store=fake_store, scanner=FakeMalwareScanner())
    for did in (d_a, d_b):
        r = await app_client.post(
            f"/api/v1/admin/kyc/{did}/review",
            json={"status": "approved"},
            headers=admin_headers,
        )
        assert r.status_code == 200, r.text

    self_sup = await app_client.post(
        f"/api/v1/admin/kyc/{d_a}/review",
        json={"status": "superseded", "superseded_by_document_id": d_a},
        headers=admin_headers,
    )
    assert self_sup.status_code == 409

    ok_sup = await app_client.post(
        f"/api/v1/admin/kyc/{d_a}/review",
        json={"status": "superseded", "superseded_by_document_id": d_b},
        headers=admin_headers,
    )
    assert ok_sup.status_code == 200, ok_sup.text
    assert ok_sup.json()["status"] == "superseded"
