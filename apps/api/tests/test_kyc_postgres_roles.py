"""PostgreSQL role-separation & grandfather trigger tests for VG-02 (M2a).

Proves against a real PostgreSQL + PostGIS database that:
1. ``clutchd_kyc_app`` cannot mutate ``kyc_grandfather_snapshot``.
2. ``clutchd_kyc_app`` cannot forge a new row with ``is_legacy = TRUE`` or
   promote an existing non-legacy row into legacy state.
3. Grandfathered pre-0010 rows are immutable.
4. Downgrade from ``0010_kyc_evidence_lifecycle`` fails closed when a
   ``superseded`` or non-legacy ``completed`` row exists.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest

TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"
API_DIR = Path(__file__).resolve().parents[1]

pytestmark = [pytest.mark.postgres]


def _pg_dsn(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


def _replace_db(url: str, db_name: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, f"/{db_name}", parts.query, parts.fragment))


def _replace_creds(url: str, user: str, password: str) -> str:
    parts = urlsplit(url)
    host = parts.hostname or "127.0.0.1"
    port = f":{parts.port}" if parts.port else ""
    netloc = f"{user}:{password}@{host}{port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def _alembic(db_url: str, *args: str) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["DATABASE_URL"] = db_url
    env.pop("SYNC_DATABASE_URL", None)
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=API_DIR,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture(autouse=True)
def require_postgres_server() -> None:
    if TEST_POSTGRES_URL:
        return
    if REQUIRE_POSTGRES:
        pytest.fail("REQUIRE_POSTGRES=1 but TEST_POSTGRES_URL is not set")
    pytest.skip("TEST_POSTGRES_URL not set; skipping PG KYC role tests")


@pytest.mark.asyncio
async def test_kyc_grandfather_trigger_and_role_isolation() -> None:
    assert TEST_POSTGRES_URL
    db_name = f"clutchd_kyc_roles_{uuid.uuid4().hex[:10]}"
    admin_url = _replace_db(TEST_POSTGRES_URL, "postgres")
    db_url = _replace_db(TEST_POSTGRES_URL, db_name)
    app_role = "clutchd_kyc_app"
    app_pass = "kyc_app_test_pw_only"

    admin_conn = await asyncpg.connect(_pg_dsn(admin_url))
    try:
        await admin_conn.execute(f'DROP DATABASE IF EXISTS "{db_name}"')
        await admin_conn.execute(f'CREATE DATABASE "{db_name}"')
        await admin_conn.execute(
            f"""
            DO $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{app_role}') THEN
                    CREATE ROLE {app_role} LOGIN PASSWORD '{app_pass}'
                        NOSUPERUSER NOCREATEDB NOCREATEROLE;
                END IF;
            END $$;
            """
        )
    finally:
        await admin_conn.close()

    try:
        # 1. Upgrade to 0009, seed a legacy provider + KYC row (with no reviewer).
        res = _alembic(db_url, "upgrade", "0009_auth_session_mfa_verified")
        assert res.returncode == 0, res.stderr

        owner_id = uuid.uuid4()
        provider_id = uuid.uuid4()
        legacy_doc_id = uuid.uuid4()

        conn = await asyncpg.connect(_pg_dsn(db_url))
        try:
            await conn.execute(
                """
                INSERT INTO users (
                    id, email, full_name, password_hash, is_active,
                    mfa_enabled, locale, created_at, updated_at
                )
                VALUES ($1, $2, 'Legacy Owner', 'hash', TRUE, FALSE, 'en', now(), now())
                """,
                owner_id,
                f"legacy-{uuid.uuid4().hex[:6]}@example.com",
            )
            await conn.execute(
                """
                INSERT INTO providers (
                    id, owner_user_id, kind, display_name, status, verified, available,
                    penalized, rating, rating_count, base_lat, base_lon, city,
                    created_at, updated_at
                )
                VALUES (
                    $1, $2, 'virtual_garage', 'Legacy VG', 'verified', TRUE, TRUE,
                    FALSE, 0.0, 0, 11.0168, 76.9558, 'Coimbatore', now(), now()
                )
                """,
                provider_id,
                owner_id,
            )
            await conn.execute(
                """
                INSERT INTO provider_kyc_documents (
                    id, provider_id, document_type, identifier_masked,
                    file_key, status, created_at
                )
                VALUES ($1, $2, 'aadhaar', 'XXXX-1234', 'legacy/opaque/key', 'approved', now())
                """,
                legacy_doc_id,
                provider_id,
            )
        finally:
            await conn.close()

        # 2. Upgrade to head (0010).
        res = _alembic(db_url, "upgrade", "head")
        assert res.returncode == 0, res.stderr

        # Grant DML only to clutchd_kyc_app (no write on kyc_grandfather_snapshot).
        conn = await asyncpg.connect(_pg_dsn(db_url))
        try:
            await conn.execute(f"GRANT USAGE ON SCHEMA public TO {app_role}")
            await conn.execute(
                f"GRANT SELECT, INSERT, UPDATE ON provider_kyc_documents TO {app_role}"
            )
            await conn.execute(f"GRANT SELECT ON providers TO {app_role}")
            await conn.execute(f"GRANT SELECT ON kyc_grandfather_snapshot TO {app_role}")

            row = await conn.fetchrow(
                """
                SELECT is_legacy, upload_status, scan_status,
                       historical_reviewer_unavailable, file_key
                  FROM provider_kyc_documents
                 WHERE id = $1
                """,
                legacy_doc_id,
            )
            assert row["is_legacy"] is True
            assert row["upload_status"] == "legacy"
            assert row["scan_status"] == "legacy"
            assert row["historical_reviewer_unavailable"] is True
            assert row["file_key"] == "legacy/opaque/key"
        finally:
            await conn.close()

        # 3. Connect as non-superuser clutchd_kyc_app and verify enforcement.
        app_conn = await asyncpg.connect(_pg_dsn(_replace_creds(db_url, app_role, app_pass)))
        try:
            # Cannot write into kyc_grandfather_snapshot.
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await app_conn.execute(
                    """
                    INSERT INTO kyc_grandfather_snapshot (
                        document_id, provider_id, provider_kind, captured_at
                    )
                    VALUES ($1, $2, 'virtual_garage', now())
                    """,
                    uuid.uuid4(),
                    provider_id,
                )

            # Cannot forge a brand-new row with is_legacy = TRUE.
            with pytest.raises(asyncpg.RaiseError, match="kyc_grandfather_snapshot"):
                await app_conn.execute(
                    """
                    INSERT INTO provider_kyc_documents (
                        id, provider_id, document_type, status, upload_status,
                        scan_status, is_legacy, historical_reviewer_unavailable,
                        scan_attempts, created_at
                    )
                    VALUES (
                        $1, $2, 'aadhaar', 'approved', 'legacy',
                        'legacy', TRUE, TRUE, 0, now()
                    )
                    """,
                    uuid.uuid4(),
                    provider_id,
                )

            # Cannot mutate an existing grandfathered legacy row.
            with pytest.raises(asyncpg.RaiseError, match="immutable"):
                await app_conn.execute(
                    "UPDATE provider_kyc_documents SET status = 'rejected' WHERE id = $1",
                    legacy_doc_id,
                )

            # Cannot clear is_legacy.
            with pytest.raises(asyncpg.RaiseError, match="cannot clear is_legacy"):
                await app_conn.execute(
                    "UPDATE provider_kyc_documents "
                    "SET is_legacy = FALSE, upload_status = 'initiated', scan_status = 'pending' "
                    "WHERE id = $1",
                    legacy_doc_id,
                )

            # Cannot promote a new non-legacy row into legacy state.
            new_doc_id = uuid.uuid4()
            await app_conn.execute(
                """
                INSERT INTO provider_kyc_documents (
                    id, provider_id, document_type, status, upload_status,
                    scan_status, is_legacy, historical_reviewer_unavailable,
                    scan_attempts, created_at
                )
                VALUES (
                    $1, $2, 'aadhaar', 'pending', 'initiated',
                    'pending', FALSE, FALSE, 0, now()
                )
                """,
                new_doc_id,
                provider_id,
            )
            with pytest.raises(asyncpg.RaiseError, match="cannot promote"):
                await app_conn.execute(
                    "UPDATE provider_kyc_documents "
                    "SET is_legacy = TRUE, upload_status = 'legacy', scan_status = 'legacy' "
                    "WHERE id = $1",
                    new_doc_id,
                )
        finally:
            await app_conn.close()

        # 4. Insert a completed evidence-backed row and prove downgrade fails closed.
        conn = await asyncpg.connect(_pg_dsn(db_url))
        try:
            await conn.execute(
                """
                INSERT INTO provider_kyc_documents
                    (id, provider_id, document_type, status, upload_status, scan_status, is_legacy,
                     storage_key, storage_version_id, mime_type, size_bytes, sha256_hex,
                     historical_reviewer_unavailable, scan_attempts, created_at)
                VALUES ($1, $2, 'aadhaar', 'pending', 'completed', 'pending', FALSE,
                        'kyc/test/key', 'v-1', 'application/pdf', 128, $3,
                        FALSE, 0, now())
                """,
                uuid.uuid4(),
                provider_id,
                "a" * 64,
            )
        finally:
            await conn.close()

        down_res = _alembic(db_url, "downgrade", "0009_auth_session_mfa_verified")
        assert down_res.returncode != 0
        assert "Refusing lossy downgrade" in (down_res.stderr + down_res.stdout)
    finally:
        cleanup_conn = await asyncpg.connect(_pg_dsn(admin_url))
        try:
            await cleanup_conn.execute(
                """
                SELECT pg_terminate_backend(pid)
                  FROM pg_stat_activity
                 WHERE datname = $1 AND pid <> pg_backend_pid()
                """,
                db_name,
            )
            await cleanup_conn.execute(f'DROP DATABASE IF EXISTS "{db_name}"')
        finally:
            await cleanup_conn.close()
