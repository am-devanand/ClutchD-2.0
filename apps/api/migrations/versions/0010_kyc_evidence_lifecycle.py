"""VG-02 KYC evidence lifecycle, grandfather snapshot and PG trigger guard

Revision ID: 0010_kyc_evidence_lifecycle
Revises: 0009_auth_session_mfa_verified
Create Date: 2026-12-31 06:00:00.000000

Adds evidence upload/scan/review/deletion lifecycle columns to
``provider_kyc_documents``, creates the immutable ``kyc_grandfather_snapshot``
table, backfills pre-existing identifier-only rows as legacy historical records,
enforces portable ANSI CHECK constraints on both PostgreSQL and SQLite, and
installs the PostgreSQL ``trg_kyc_grandfather_guard`` trigger.

Downgrade fails closed if any ``superseded`` or non-legacy ``completed``
evidence-backed row exists, preventing silent lossy collapse of KYC evidence.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_kyc_evidence_lifecycle"
down_revision: str | None = "0009_auth_session_mfa_verified"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK_CONSTRAINTS: list[tuple[str, str]] = [
    (
        "ck_kyc_status",
        "status IN ('pending', 'approved', 'rejected', 'superseded')",
    ),
    (
        "ck_kyc_upload_status",
        "upload_status IN ('initiated', 'completed', 'failed', 'expired', 'legacy')",
    ),
    (
        "ck_kyc_scan_status",
        "scan_status IN ('pending', 'clean', 'infected', 'error', 'legacy')",
    ),
    (
        "ck_kyc_size_bytes",
        "size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 8388608)",
    ),
    (
        "ck_kyc_scan_attempts",
        "scan_attempts >= 0",
    ),
    (
        "ck_kyc_reviewer_identity",
        "status NOT IN ('approved', 'rejected') "
        "OR (reviewer_user_id_snapshot IS NOT NULL AND historical_reviewer_unavailable = FALSE) "
        "OR (is_legacy = TRUE AND historical_reviewer_unavailable = TRUE)",
    ),
    (
        "ck_kyc_rejection_reason",
        "status <> 'rejected' OR is_legacy = TRUE OR rejection_reason IS NOT NULL",
    ),
    (
        "ck_kyc_superseded_fields",
        "status <> 'superseded' "
        "OR (is_legacy = FALSE AND superseded_by_document_id IS NOT NULL AND superseded_at IS NOT NULL)",
    ),
    (
        "ck_kyc_evidence_completed",
        "is_legacy = TRUE OR upload_status <> 'completed' "
        "OR (storage_key IS NOT NULL AND storage_version_id IS NOT NULL "
        "AND sha256_hex IS NOT NULL AND size_bytes IS NOT NULL AND size_bytes > 0 "
        "AND mime_type IS NOT NULL)",
    ),
    (
        "ck_kyc_legacy_paired",
        "(is_legacy = FALSE AND upload_status <> 'legacy' AND scan_status <> 'legacy') "
        "OR (is_legacy = TRUE AND upload_status = 'legacy' AND scan_status = 'legacy')",
    ),
]

_NEW_COLUMNS: list[sa.Column] = [
    sa.Column(
        "upload_status",
        sa.String(length=20),
        nullable=False,
        server_default="initiated",
    ),
    sa.Column(
        "scan_status",
        sa.String(length=20),
        nullable=False,
        server_default="pending",
    ),
    sa.Column(
        "is_legacy",
        sa.Boolean(),
        nullable=False,
        server_default=sa.false(),
    ),
    sa.Column("storage_key", sa.String(length=255), nullable=True),
    sa.Column("storage_version_id", sa.String(length=128), nullable=True),
    sa.Column("mime_type", sa.String(length=64), nullable=True),
    sa.Column("size_bytes", sa.Integer(), nullable=True),
    sa.Column("sha256_hex", sa.String(length=64), nullable=True),
    sa.Column("idempotency_key", sa.String(length=80), nullable=True),
    sa.Column("uploaded_by_user_id", sa.Uuid(), nullable=True),
    sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("scan_lease_token", sa.String(length=64), nullable=True),
    sa.Column("scan_leased_until", sa.DateTime(timezone=True), nullable=True),
    sa.Column(
        "scan_attempts",
        sa.Integer(),
        nullable=False,
        server_default="0",
    ),
    sa.Column("scanned_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("scan_engine_version", sa.String(length=128), nullable=True),
    sa.Column("scan_error", sa.Text(), nullable=True),
    sa.Column("rejection_reason", sa.String(length=40), nullable=True),
    sa.Column("reviewer_user_id_snapshot", sa.Uuid(), nullable=True),
    sa.Column("reviewer_email_snapshot", sa.String(length=255), nullable=True),
    sa.Column(
        "historical_reviewer_unavailable",
        sa.Boolean(),
        nullable=False,
        server_default=sa.false(),
    ),
    sa.Column("superseded_by_document_id", sa.Uuid(), nullable=True),
    sa.Column("superseded_by_user_id", sa.Uuid(), nullable=True),
    sa.Column("superseded_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("deletion_reason", sa.String(length=40), nullable=True),
    sa.Column("storage_deleted_at", sa.DateTime(timezone=True), nullable=True),
]

_FK_SPECS: list[tuple[str, str, list[str], list[str], str]] = [
    (
        "fk_kyc_uploaded_by_user",
        "users",
        ["uploaded_by_user_id"],
        ["id"],
        "SET NULL",
    ),
    (
        "fk_kyc_superseded_by_document",
        "provider_kyc_documents",
        ["superseded_by_document_id"],
        ["id"],
        "RESTRICT",
    ),
    (
        "fk_kyc_superseded_by_user",
        "users",
        ["superseded_by_user_id"],
        ["id"],
        "SET NULL",
    ),
]


def _grandfather_trigger_sql() -> str:
    return """
CREATE OR REPLACE FUNCTION kyc_grandfather_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_provider_kind text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.is_legacy = TRUE AND NEW.is_legacy = FALSE THEN
            RAISE EXCEPTION 'cannot clear is_legacy on grandfathered KYC document %', OLD.id;
        END IF;

        IF OLD.is_legacy = FALSE AND (
            NEW.is_legacy = TRUE
            OR NEW.upload_status = 'legacy'
            OR NEW.scan_status = 'legacy'
        ) THEN
            RAISE EXCEPTION 'cannot promote existing KYC document % into legacy grandfather state', NEW.id;
        END IF;

        IF OLD.is_legacy = TRUE THEN
            IF NEW.status IS DISTINCT FROM OLD.status
                OR NEW.upload_status IS DISTINCT FROM OLD.upload_status
                OR NEW.scan_status IS DISTINCT FROM OLD.scan_status
                OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
                OR NEW.storage_version_id IS DISTINCT FROM OLD.storage_version_id
                OR NEW.file_key IS DISTINCT FROM OLD.file_key
                OR NEW.is_legacy IS DISTINCT FROM OLD.is_legacy
                OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
                OR NEW.document_type IS DISTINCT FROM OLD.document_type
                OR NEW.identifier_masked IS DISTINCT FROM OLD.identifier_masked
                OR NEW.reviewer_user_id_snapshot IS DISTINCT FROM OLD.reviewer_user_id_snapshot
                OR NEW.reviewer_email_snapshot IS DISTINCT FROM OLD.reviewer_email_snapshot
                OR NEW.historical_reviewer_unavailable IS DISTINCT FROM OLD.historical_reviewer_unavailable
            THEN
                RAISE EXCEPTION 'grandfathered KYC document % is immutable', OLD.id;
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    -- INSERT path
    IF NEW.is_legacy = TRUE
        OR NEW.upload_status = 'legacy'
        OR NEW.scan_status = 'legacy'
    THEN
        SELECT p.kind INTO v_provider_kind
          FROM providers p
         WHERE p.id = NEW.provider_id;

        IF NOT EXISTS (
            SELECT 1
              FROM kyc_grandfather_snapshot s
             WHERE s.document_id = NEW.id
               AND s.provider_id = NEW.provider_id
               AND s.provider_kind = v_provider_kind
        ) THEN
            RAISE EXCEPTION 'legacy KYC insert requires exact kyc_grandfather_snapshot membership for document %', NEW.id;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
"""


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    # 1. Create the immutable grandfather snapshot table.
    op.create_table(
        "kyc_grandfather_snapshot",
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("provider_id", sa.Uuid(), nullable=False),
        sa.Column("provider_kind", sa.String(length=30), nullable=False),
        sa.Column("captured_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["provider_kyc_documents.id"],
            name="fk_kyc_grandfather_document",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("document_id", name="pk_kyc_grandfather_snapshot"),
    )

    # 2. Add columns (no table recreation on PostgreSQL).
    if is_pg:
        for col in _NEW_COLUMNS:
            op.add_column("provider_kyc_documents", col)
        for fk_name, referent, local_cols, remote_cols, ondelete in _FK_SPECS:
            op.create_foreign_key(
                fk_name,
                "provider_kyc_documents",
                referent,
                local_cols,
                remote_cols,
                ondelete=ondelete,
            )
    else:
        with op.batch_alter_table("provider_kyc_documents") as batch:
            for col in _NEW_COLUMNS:
                batch.add_column(col)
            for fk_name, referent, local_cols, remote_cols, ondelete in _FK_SPECS:
                batch.create_foreign_key(
                    fk_name,
                    referent,
                    local_cols,
                    remote_cols,
                    ondelete=ondelete,
                )

    # 3. Backfill pre-existing rows into the grandfather snapshot and mark them legacy.
    now_expr = "CURRENT_TIMESTAMP"
    op.execute(
        sa.text(
            f"""
            INSERT INTO kyc_grandfather_snapshot (document_id, provider_id, provider_kind, captured_at)
            SELECT d.id, d.provider_id, p.kind, {now_expr}
              FROM provider_kyc_documents d
              JOIN providers p ON p.id = d.provider_id
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE provider_kyc_documents
               SET is_legacy = TRUE,
                   upload_status = 'legacy',
                   scan_status = 'legacy'
            """
        )
    )
    # Preserve real reviewer snapshot when available; mark historical_reviewer_unavailable
    # on pre-0010 decided rows whose reviewer user no longer exists. Never invent an identity.
    op.execute(
        sa.text(
            """
            UPDATE provider_kyc_documents
               SET reviewer_user_id_snapshot = reviewed_by_user_id,
                   reviewer_email_snapshot = (
                       SELECT u.email FROM users u WHERE u.id = provider_kyc_documents.reviewed_by_user_id
                   ),
                   historical_reviewer_unavailable = FALSE
             WHERE status IN ('approved', 'rejected')
               AND reviewed_by_user_id IS NOT NULL
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE provider_kyc_documents
               SET historical_reviewer_unavailable = TRUE
             WHERE status IN ('approved', 'rejected')
               AND reviewed_by_user_id IS NULL
            """
        )
    )

    # 4. Add portable ANSI CHECK constraints and indexes.
    if is_pg:
        for name, condition in _CHECK_CONSTRAINTS:
            op.create_check_constraint(name, "provider_kyc_documents", condition)
    else:
        with op.batch_alter_table("provider_kyc_documents") as batch:
            for name, condition in _CHECK_CONSTRAINTS:
                batch.create_check_constraint(name, condition)

    op.create_index(
        "uq_kyc_provider_idempotency",
        "provider_kyc_documents",
        ["provider_id", "idempotency_key"],
        unique=True,
        sqlite_where=sa.text("idempotency_key IS NOT NULL"),
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )
    op.create_index(
        "ix_kyc_scan_queue",
        "provider_kyc_documents",
        ["scan_status", "scan_leased_until", "created_at"],
    )

    # 5. PostgreSQL grandfather trigger & optional role hardening.
    if is_pg:
        op.execute(_grandfather_trigger_sql())
        op.execute(
            """
            CREATE TRIGGER trg_kyc_grandfather_guard
            BEFORE INSERT OR UPDATE ON provider_kyc_documents
            FOR EACH ROW
            EXECUTE FUNCTION kyc_grandfather_guard();
            """
        )
        op.execute(
            """
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clutchd_kyc_app') THEN
                    REVOKE INSERT, UPDATE, DELETE ON kyc_grandfather_snapshot FROM clutchd_kyc_app;
                END IF;
            END $$;
            """
        )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    # Fail closed if data cannot be losslessly represented in the pre-0010 schema.
    lossy_count = bind.execute(
        sa.text(
            """
            SELECT COUNT(*) FROM provider_kyc_documents
             WHERE status = 'superseded'
                OR (is_legacy = FALSE AND upload_status = 'completed')
            """
        )
    ).scalar_one()
    if int(lossy_count) > 0:
        raise RuntimeError(
            f"Refusing lossy downgrade of 0010_kyc_evidence_lifecycle: "
            f"{lossy_count} superseded or evidence-backed KYC row(s) exist."
        )

    if is_pg:
        op.execute(
            "DROP TRIGGER IF EXISTS trg_kyc_grandfather_guard ON provider_kyc_documents;"
        )
        op.execute("DROP FUNCTION IF EXISTS kyc_grandfather_guard();")

    op.drop_index("ix_kyc_scan_queue", table_name="provider_kyc_documents")
    op.drop_index("uq_kyc_provider_idempotency", table_name="provider_kyc_documents")

    if is_pg:
        for name, _ in reversed(_CHECK_CONSTRAINTS):
            op.drop_constraint(name, "provider_kyc_documents", type_="check")
        for fk_name, *_ in reversed(_FK_SPECS):
            op.drop_constraint(fk_name, "provider_kyc_documents", type_="foreignkey")
        for col in reversed(_NEW_COLUMNS):
            op.drop_column("provider_kyc_documents", col.name)
    else:
        with op.batch_alter_table("provider_kyc_documents") as batch:
            for name, _ in reversed(_CHECK_CONSTRAINTS):
                batch.drop_constraint(name, type_="check")
            for fk_name, *_ in reversed(_FK_SPECS):
                batch.drop_constraint(fk_name, type_="foreignkey")
            for col in reversed(_NEW_COLUMNS):
                batch.drop_column(col.name)

    op.drop_table("kyc_grandfather_snapshot")
