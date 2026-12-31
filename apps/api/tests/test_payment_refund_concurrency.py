"""PostgreSQL concurrency tests for M4 refund requests & manual refund attestation."""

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
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.errors import ApiError
from app.models import AuditLog, Booking, OutboxEvent, Payment, User, Vehicle
from app.services.payments import TOPIC_REFUND_REQUIRED, request_or_record_refund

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
    pytest.skip("TEST_POSTGRES_URL not set; skipping PG refund concurrency test")


@pytest.mark.asyncio
async def test_concurrent_refund_requests_and_manual_attestations() -> None:
    assert TEST_POSTGRES_URL
    db_name = f"clutchd_ref_cc_{uuid.uuid4().hex[:10]}"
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
        proc = await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=str(API_DIR),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr or proc.stdout

        engine = create_async_engine(db_url, pool_size=6, max_overflow=0)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async with factory() as seed:
            admin = User(
                email=f"ref-admin-{uuid.uuid4().hex[:6]}@clutchd.test",
                full_name="Ref Admin",
                password_hash="not-used",
                is_active=True,
                mfa_enabled=True,
            )
            cust = User(
                email=f"ref-cust-{uuid.uuid4().hex[:6]}@clutchd.test",
                full_name="Ref Cust",
                password_hash="not-used",
                is_active=True,
            )
            seed.add_all([admin, cust])
            await seed.flush()
            v1 = Vehicle(
                owner_user_id=cust.id,
                make="Hyundai",
                model="i20",
                plate_normalized="TN37AB1001",
            )
            v2 = Vehicle(
                owner_user_id=cust.id,
                make="Maruti",
                model="Swift",
                plate_normalized="TN37AB1002",
            )
            seed.add_all([v1, v2])
            await seed.flush()
            b1 = Booking(
                customer_id=cust.id,
                vehicle_id=v1.id,
                status="completed",
                issue_tag="engine",
                location_lat=11.0168,
                location_lon=76.9558,
                total_paise=100_000,
            )
            b2 = Booking(
                customer_id=cust.id,
                vehicle_id=v2.id,
                status="completed",
                issue_tag="engine",
                location_lat=11.0168,
                location_lon=76.9558,
                total_paise=100_000,
            )
            seed.add_all([b1, b2])
            await seed.flush()
            p1 = Payment(
                booking_id=b1.id,
                method="razorpay",
                status="captured",
                amount_paise=100_000,
                currency="INR",
                idempotency_key=f"cc-1-{uuid.uuid4().hex[:8]}",
            )
            p2 = Payment(
                booking_id=b2.id,
                method="razorpay",
                status="captured",
                amount_paise=100_000,
                currency="INR",
                idempotency_key=f"cc-2-{uuid.uuid4().hex[:8]}",
            )
            seed.add_all([p1, p2])
            await seed.commit()
            admin_id, p1_id, p2_id = admin.id, p1.id, p2.id

        # 1. Simultaneous refund_pending requests -> exactly 1 outbox + 1 audit.
        async def _req_pending() -> str:
            async with factory() as s:
                _, outcome = await request_or_record_refund(
                    s, p1_id, actor_user_id=admin_id, reason="Duplicate charge"
                )
                await s.commit()
                return outcome

        outcomes = await asyncio.gather(_req_pending(), _req_pending())
        assert sorted(outcomes) == ["already_refund_pending", "refund_pending"]

        async with factory() as check:
            outbox = list(
                (
                    await check.execute(
                        select(OutboxEvent).where(
                            OutboxEvent.topic == TOPIC_REFUND_REQUIRED,
                            OutboxEvent.dedupe_key == f"refund_req:{p1_id}",
                        )
                    )
                ).scalars()
            )
            assert len(outbox) == 1
            audits = list(
                (
                    await check.execute(
                        select(AuditLog).where(
                            AuditLog.action == "payment.refund_requested",
                            AuditLog.entity_id == str(p1_id),
                        )
                    )
                ).scalars()
            )
            assert len(audits) == 1

        # 2. Simultaneous manual attestation with same ref on p1 and p2 -> 1 ok, 1 dup.
        async def _attest(target_id: uuid.UUID, ref: str) -> str:
            async with factory() as s:
                try:
                    _, outcome = await request_or_record_refund(
                        s,
                        target_id,
                        actor_user_id=admin_id,
                        reason="Verified in dashboard",
                        refund_reference=ref,
                        attestation_confirmed=True,
                    )
                    await s.commit()
                    return outcome
                except ApiError as exc:
                    await s.rollback()
                    return exc.code

        cross = await asyncio.gather(
            _attest(p1_id, "rfnd_RACE_001"),
            _attest(p2_id, "  RFND_race_001 "),
        )
        assert sorted(cross) == ["duplicate_refund_reference", "refund_manually_attested"]

        # 3. Second attestation on the already-refunded row -> invalid_payment_state.
        winner_id = p1_id if cross[0] == "refund_manually_attested" else p2_id
        again = await _attest(winner_id, "rfnd_ANOTHER_999")
        assert again == "invalid_payment_state"
    finally:
        if engine is not None:
            await engine.dispose()
        admin_conn = await asyncpg.connect(_pg_dsn(admin_url))
        try:
            await admin_conn.execute(
                """
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE datname = $1 AND pid <> pg_backend_pid()
                """,
                db_name,
            )
            await admin_conn.execute(f'DROP DATABASE IF EXISTS "{db_name}"')
        finally:
            await admin_conn.close()
