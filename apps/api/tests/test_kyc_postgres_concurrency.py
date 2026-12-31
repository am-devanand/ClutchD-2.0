"""PostgreSQL concurrency test: KYC reject vs provider verify serialization (M2c)."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.errors import ApiError
from app.db.base import utcnow
from app.models import Provider, ProviderKYCDocument, User
from app.services.kyc import review_kyc_document, verify_provider_with_kyc_gate

TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL")
REQUIRE_POSTGRES = os.environ.get("REQUIRE_POSTGRES") == "1"
API_DIR = Path(__file__).resolve().parents[1]

pytestmark = [pytest.mark.postgres]


def _pg_dsn(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


def _replace_db(url: str, db_name: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, f"/{db_name}", parts.query, parts.fragment))


@pytest.fixture(autouse=True)
def require_postgres_server() -> None:
    if TEST_POSTGRES_URL:
        return
    if REQUIRE_POSTGRES:
        pytest.fail("REQUIRE_POSTGRES=1 but TEST_POSTGRES_URL is not set")
    pytest.skip("TEST_POSTGRES_URL not set; skipping PG KYC concurrency test")


@pytest.mark.asyncio
async def test_concurrent_reject_and_verify_serialize_on_provider_row() -> None:
    assert TEST_POSTGRES_URL
    db_name = f"clutchd_kyc_cc_{uuid.uuid4().hex[:10]}"
    admin_url = _replace_db(TEST_POSTGRES_URL, "postgres")
    db_url = _replace_db(TEST_POSTGRES_URL, db_name)

    admin_conn = await asyncpg.connect(_pg_dsn(admin_url))
    try:
        await admin_conn.execute(f'DROP DATABASE IF EXISTS "{db_name}"')
        await admin_conn.execute(f'CREATE DATABASE "{db_name}"')
    finally:
        await admin_conn.close()

    engine = None
    try:
        env = os.environ.copy()
        env["DATABASE_URL"] = db_url
        env.pop("SYNC_DATABASE_URL", None)
        res = await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=API_DIR,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert res.returncode == 0, res.stderr

        engine = create_async_engine(db_url, pool_size=4)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async with factory() as seed:
            owner = User(
                email=f"cc-{uuid.uuid4().hex[:6]}@example.com",
                full_name="CC Owner",
                password_hash="hash",
                is_active=True,
                mfa_enabled=False,
                locale="en",
            )
            admin = User(
                email=f"cc-admin-{uuid.uuid4().hex[:6]}@example.com",
                full_name="CC Admin",
                password_hash="hash",
                is_active=True,
                mfa_enabled=True,
                locale="en",
            )
            seed.add_all([owner, admin])
            await seed.flush()
            provider = Provider(
                owner_user_id=owner.id,
                kind="virtual_garage",
                display_name="CC VG",
                status="pending_verification",
                verified=False,
                available=False,
                base_lat=11.0168,
                base_lon=76.9558,
                city="Coimbatore",
            )
            seed.add(provider)
            await seed.flush()
            doc = ProviderKYCDocument(
                provider_id=provider.id,
                document_type="aadhaar",
                status="pending",
                upload_status="completed",
                scan_status="clean",
                is_legacy=False,
                storage_key=f"kyc/{provider.id}/test",
                storage_version_id="v-1",
                mime_type="image/png",
                size_bytes=64,
                sha256_hex="a" * 64,
                uploaded_at=utcnow(),
            )
            seed.add(doc)
            await seed.commit()
            provider_id, doc_id, admin_id, admin_email = (
                provider.id,
                doc.id,
                admin.id,
                admin.email,
            )

        async def do_reject() -> str:
            async with factory() as session:
                await review_kyc_document(
                    session,
                    document_id=doc_id,
                    status="rejected",
                    notes="blurry",
                    rejection_reason="unreadable_document",
                    superseded_by_document_id=None,
                    reviewer_id=admin_id,
                    reviewer_email=admin_email,
                )
                await session.commit()
                return "rejected"

        async def do_verify() -> str:
            async with factory() as session:
                try:
                    await verify_provider_with_kyc_gate(
                        session,
                        provider_id=provider_id,
                        verified=True,
                        actor_id=admin_id,
                    )
                    await session.commit()
                    return "verified"
                except ApiError as exc:
                    await session.rollback()
                    return exc.code

        outcomes = await asyncio.gather(do_reject(), do_verify())
        assert "rejected" in outcomes
        assert "kyc_required" in outcomes

        async with factory() as check:
            final_provider = await check.get(Provider, provider_id)
            assert final_provider is not None
            assert final_provider.verified is False
    finally:
        if engine is not None:
            await engine.dispose()
        cleanup = await asyncpg.connect(_pg_dsn(admin_url))
        try:
            await cleanup.execute(
                """
                SELECT pg_terminate_backend(pid)
                  FROM pg_stat_activity
                 WHERE datname = $1 AND pid <> pg_backend_pid()
                """,
                db_name,
            )
            await cleanup.execute(f'DROP DATABASE IF EXISTS "{db_name}"')
        finally:
            await cleanup.close()
