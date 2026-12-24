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
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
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

    provider_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("providers.id", ondelete="CASCADE"), index=True
    )
    document_type: Mapped[str] = mapped_column(String(40))
    # Only masked identifiers and object-store keys; never raw document bytes
    # or full government numbers in the database.
    identifier_masked: Mapped[str | None] = mapped_column(String(40))
    file_key: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    reviewed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow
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
