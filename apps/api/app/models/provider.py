"""Unified provider model.

One account can own a mechanic profile, a Virtual Garage and a physical garage
at the same time (requirement R-4). Instead of V1's three parallel tables
(``mechanics``, ``garages``) V2 uses:

    providers                  common marketplace attributes
    provider_members           who may operate it
    provider_expertise         mechanic/garage skill tags
    provider_services          catalogue items + optional base price
    provider_kyc_documents     verification evidence
    virtual_garage_details     type-specific attributes
    physical_garage_details    type-specific attributes
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, Timestamps, UUIDPrimaryKey, utcnow


class Provider(UUIDPrimaryKey, Timestamps, Base):
    __tablename__ = "providers"
    __table_args__ = (UniqueConstraint("owner_user_id", "kind", name="owner_kind"),)

    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(32), index=True)
    display_name: Mapped[str] = mapped_column(String(160))
    status: Mapped[str] = mapped_column(String(32), default="draft", index=True)
    verified: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    available: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    penalized: Mapped[bool] = mapped_column(Boolean, default=False)
    rating: Mapped[float] = mapped_column(Float, default=0.0)
    rating_count: Mapped[int] = mapped_column(Integer, default=0)
    base_lat: Mapped[float] = mapped_column(Float)
    base_lon: Mapped[float] = mapped_column(Float)
    address_line: Mapped[str | None] = mapped_column(String(255))
    city: Mapped[str] = mapped_column(String(80), default="Coimbatore")
    phone: Mapped[str | None] = mapped_column(String(20))
    upi_id: Mapped[str | None] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)

    members: Mapped[list[ProviderMember]] = relationship(
        back_populates="provider", cascade="all, delete-orphan", lazy="selectin"
    )
    expertise: Mapped[list[ProviderExpertise]] = relationship(
        back_populates="provider", cascade="all, delete-orphan", lazy="selectin"
    )
    services: Mapped[list[ProviderService]] = relationship(
        back_populates="provider", cascade="all, delete-orphan", lazy="selectin"
    )
    virtual_garage_details: Mapped[VirtualGarageDetails | None] = relationship(
        back_populates="provider",
        uselist=False,
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    physical_garage_details: Mapped[PhysicalGarageDetails | None] = relationship(
        back_populates="provider",
        uselist=False,
        cascade="all, delete-orphan",
        lazy="selectin",
    )


class ProviderMember(Base):
    __tablename__ = "provider_members"
    __table_args__ = (UniqueConstraint("provider_id", "user_id", name="provider_user"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    member_role: Mapped[str] = mapped_column(String(20), default="owner")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )

    provider: Mapped[Provider] = relationship(back_populates="members")


class ProviderExpertise(Base):
    __tablename__ = "provider_expertise"
    # Must not equal the table name: PostgreSQL creates a backing index with
    # the constraint name and relation names share one namespace.
    __table_args__ = (
        UniqueConstraint("provider_id", "expertise_id", name="provider_expertise_unique"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    expertise_id: Mapped[str] = mapped_column(String(40))

    provider: Mapped[Provider] = relationship(back_populates="expertise")


class ProviderService(Base):
    __tablename__ = "provider_services"
    __table_args__ = (
        UniqueConstraint("provider_id", "service_id", name="provider_service"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    service_id: Mapped[str] = mapped_column(String(40))
    base_price_paise: Mapped[int | None] = mapped_column(Integer)

    provider: Mapped[Provider] = relationship(back_populates="services")


class ProviderKYCDocument(UUIDPrimaryKey, Base):
    __tablename__ = "provider_kyc_documents"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'superseded')",
            name="ck_kyc_status",
        ),
        CheckConstraint(
            "upload_status IN ('initiated', 'completed', 'failed', 'expired', 'legacy')",
            name="ck_kyc_upload_status",
        ),
        CheckConstraint(
            "scan_status IN ('pending', 'clean', 'infected', 'error', 'legacy')",
            name="ck_kyc_scan_status",
        ),
        CheckConstraint(
            "size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 8388608)",
            name="ck_kyc_size_bytes",
        ),
        CheckConstraint(
            "scan_attempts >= 0",
            name="ck_kyc_scan_attempts",
        ),
        CheckConstraint(
            "status NOT IN ('approved', 'rejected') "
            "OR (reviewer_user_id_snapshot IS NOT NULL "
            "AND historical_reviewer_unavailable = FALSE) "
            "OR (is_legacy = TRUE AND historical_reviewer_unavailable = TRUE)",
            name="ck_kyc_reviewer_identity",
        ),
        CheckConstraint(
            "status <> 'rejected' OR is_legacy = TRUE OR rejection_reason IS NOT NULL",
            name="ck_kyc_rejection_reason",
        ),
        CheckConstraint(
            "status <> 'superseded' "
            "OR (is_legacy = FALSE AND superseded_by_document_id IS NOT NULL "
            "AND superseded_at IS NOT NULL)",
            name="ck_kyc_superseded_fields",
        ),
        CheckConstraint(
            "is_legacy = TRUE OR upload_status <> 'completed' "
            "OR (storage_key IS NOT NULL AND storage_version_id IS NOT NULL "
            "AND sha256_hex IS NOT NULL AND size_bytes IS NOT NULL AND size_bytes > 0 "
            "AND mime_type IS NOT NULL)",
            name="ck_kyc_evidence_completed",
        ),
        CheckConstraint(
            "(is_legacy = FALSE AND upload_status <> 'legacy' AND scan_status <> 'legacy') "
            "OR (is_legacy = TRUE AND upload_status = 'legacy' AND scan_status = 'legacy')",
            name="ck_kyc_legacy_paired",
        ),
        Index(
            "uq_kyc_provider_idempotency",
            "provider_id",
            "idempotency_key",
            unique=True,
            sqlite_where=text("idempotency_key IS NOT NULL"),
            postgresql_where=text("idempotency_key IS NOT NULL"),
        ),
        Index(
            "ix_kyc_scan_queue",
            "scan_status",
            "scan_leased_until",
            "created_at",
        ),
    )

    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    document_type: Mapped[str] = mapped_column(String(40))
    # Only masked identifiers and opaque keys; never raw document bytes or full
    # government numbers in the database. Legacy ``file_key`` is kept as opaque
    # historical data and is never dereferenced.
    identifier_masked: Mapped[str | None] = mapped_column(String(40))
    file_key: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    upload_status: Mapped[str] = mapped_column(
        String(20), default="initiated", server_default="initiated"
    )
    scan_status: Mapped[str] = mapped_column(
        String(20), default="pending", server_default="pending"
    )
    is_legacy: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    storage_key: Mapped[str | None] = mapped_column(String(255))
    storage_version_id: Mapped[str | None] = mapped_column(String(128))
    mime_type: Mapped[str | None] = mapped_column(String(64))
    size_bytes: Mapped[int | None] = mapped_column(Integer)
    sha256_hex: Mapped[str | None] = mapped_column(String(64))
    idempotency_key: Mapped[str | None] = mapped_column(String(80))
    uploaded_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    uploaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    scan_lease_token: Mapped[str | None] = mapped_column(String(64))
    scan_leased_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    scan_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    scan_engine_version: Mapped[str | None] = mapped_column(String(128))
    scan_error: Mapped[str | None] = mapped_column(Text)
    rejection_reason: Mapped[str | None] = mapped_column(String(40))
    reviewed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewer_user_id_snapshot: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    reviewer_email_snapshot: Mapped[str | None] = mapped_column(String(255))
    historical_reviewer_unavailable: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    superseded_by_document_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("provider_kyc_documents.id", ondelete="RESTRICT")
    )
    superseded_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    superseded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deletion_reason: Mapped[str | None] = mapped_column(String(40))
    storage_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
    )


class KycGrandfatherSnapshot(Base):
    """Immutable snapshot of pre-0010 KYC rows permitted to carry legacy flags."""

    __tablename__ = "kyc_grandfather_snapshot"

    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("provider_kyc_documents.id", ondelete="CASCADE"),
        primary_key=True,
    )
    provider_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    provider_kind: Mapped[str] = mapped_column(String(30), nullable=False)
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class VirtualGarageDetails(Base):
    __tablename__ = "virtual_garage_details"

    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), primary_key=True
    )
    storage_capacity: Mapped[int] = mapped_column(Integer, default=0)
    access_hours: Mapped[str | None] = mapped_column(String(80))
    pickup_available: Mapped[bool] = mapped_column(Boolean, default=False)

    provider: Mapped[Provider] = relationship(back_populates="virtual_garage_details")


class PhysicalGarageDetails(Base):
    __tablename__ = "physical_garage_details"

    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), primary_key=True
    )
    bay_count: Mapped[int] = mapped_column(Integer, default=0)
    opening_hours: Mapped[str | None] = mapped_column(String(80))

    provider: Mapped[Provider] = relationship(back_populates="physical_garage_details")
