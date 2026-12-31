"""Provider onboarding, discovery and verification."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError
from app.db.base import utcnow
from app.domain.matching import (
    GARAGE_AVAILABILITY_BONUS,
    MECHANIC_AVAILABILITY_BONUS,
    Candidate,
    rank_candidates,
)
from app.domain.taxonomy import (
    ServiceExpertiseMissingError,
    UnknownServiceError,
    assert_known_service,
    dispatch_expertise,
    expertise_ids,
)
from app.models import (
    Booking,
    Payment,
    PhysicalGarageDetails,
    Provider,
    ProviderExpertise,
    ProviderKYCDocument,
    ProviderMember,
    ProviderService,
    RoleAssignment,
    User,
    VirtualGarageDetails,
)
from app.schemas import ProviderIn, ProviderMatchOut, ProviderOut, ProviderUpdate

KIND_TO_ROLE = {
    "mechanic": "mechanic",
    "virtual_garage": "virtual_garage",
    "physical_garage": "physical_garage",
}


def provider_payload(provider: Provider) -> dict:
    return {
        "id": provider.id,
        "owner_user_id": provider.owner_user_id,
        "kind": provider.kind,
        "display_name": provider.display_name,
        "status": provider.status,
        "verified": provider.verified,
        "available": provider.available,
        "penalized": provider.penalized,
        "rating": provider.rating,
        "rating_count": provider.rating_count,
        "base_lat": provider.base_lat,
        "base_lon": provider.base_lon,
        "address_line": provider.address_line,
        "city": provider.city,
        "phone": provider.phone,
        "upi_id": provider.upi_id,
        "description": provider.description,
        "expertise": sorted(item.expertise_id for item in provider.expertise),
        "services": sorted(item.service_id for item in provider.services),
        "virtual_garage_details": _vg_payload(provider),
        "physical_garage_details": _pg_payload(provider),
        "created_at": provider.created_at,
    }


def _vg_payload(provider: Provider) -> dict | None:
    # Read the already-loaded relationship state only: providers loaded by
    # query (selectin) and VG creations (assigned in-memory) have it loaded;
    # other kinds never assigned it, and touching the attribute would
    # trigger an async lazy load. Unloaded here means "no details row".
    details = provider.__dict__.get("virtual_garage_details")
    if details is None:
        return None
    return {
        "storage_capacity": details.storage_capacity,
        "access_hours": details.access_hours,
        "pickup_available": details.pickup_available,
    }


def _pg_payload(provider: Provider) -> dict | None:
    details = provider.__dict__.get("physical_garage_details")
    if details is None:
        return None
    return {
        "bay_count": details.bay_count,
        "opening_hours": details.opening_hours,
    }

def _validate_tags(expertise: list[str], services: list[str]) -> list[str]:
    """Return the union of expertise ids implied by both inputs."""
    unknown = set(expertise) - set(expertise_ids())
    if unknown:
        raise ApiError(
            "unknown_expertise",
            "Unknown expertise ids",
            status_code=422,
            details={"unknown": sorted(unknown)},
        )
    resolved = set(expertise)
    for service_id in services:
        try:
            resolved.add(assert_known_service(service_id).expertise or "")
        except UnknownServiceError as exc:
            raise ApiError(
                "unknown_service",
                f"Unknown service id: {service_id}",
                status_code=422,
                details={"service_id": service_id},
            ) from exc
    resolved.discard("")
    return sorted(resolved)


async def create_provider(
    db: AsyncSession, owner: User, payload: ProviderIn
) -> Provider:
    existing = await db.execute(
        select(Provider).where(
            Provider.owner_user_id == owner.id, Provider.kind == payload.kind
        )
    )
    if existing.scalar_one_or_none() is not None:
        raise ApiError(
            "provider_exists",
            "You already have a provider of this type",
            status_code=409,
        )

    expertise = _validate_tags(payload.expertise, payload.services)
    provider = Provider(
        owner_user_id=owner.id,
        kind=payload.kind,
        display_name=payload.display_name.strip(),
        status="pending_verification",
        verified=False,
        available=False,
        base_lat=payload.lat,
        base_lon=payload.lon,
        address_line=payload.address_line,
        city=payload.city,
        phone=payload.phone,
        upi_id=payload.upi_id,
        description=payload.description,
    )
    provider.members = [ProviderMember(user_id=owner.id, member_role="owner")]
    provider.expertise = [
        ProviderExpertise(expertise_id=item) for item in expertise
    ]
    provider.services = [
        ProviderService(service_id=item) for item in sorted(set(payload.services))
    ]
    db.add(provider)
    await db.flush()

    role = KIND_TO_ROLE[payload.kind]
    if role not in {assignment.role for assignment in owner.roles}:
        owner.roles.append(RoleAssignment(role=role))

    if payload.kind == "virtual_garage":
        provider.virtual_garage_details = VirtualGarageDetails(
            provider_id=provider.id,
            storage_capacity=payload.storage_capacity or 0,
            access_hours=payload.access_hours,
            pickup_available=bool(payload.pickup_available),
        )
    elif payload.kind == "physical_garage":
        provider.physical_garage_details = PhysicalGarageDetails(
            provider_id=provider.id,
            bay_count=payload.bay_count or 0,
            opening_hours=payload.opening_hours,
        )

    await db.flush()
    return provider


async def my_providers(db: AsyncSession, user_id) -> list[Provider]:
    result = await db.execute(
        select(Provider)
        .where(Provider.owner_user_id == user_id)
        .order_by(Provider.created_at.asc())
    )
    return list(result.scalars().unique())


async def update_provider(
    db: AsyncSession, provider: Provider, payload: ProviderUpdate
) -> Provider:
    data = payload.model_dump(exclude_unset=True)
    expertise = data.pop("expertise", None)
    services = data.pop("services", None)
    # Wire names lat/lon map onto the base_lat/base_lon columns; the schema
    # names are kept for wire compatibility but must never be setattr'd
    # verbatim (they are not columns).
    lat = data.pop("lat", None)
    lon = data.pop("lon", None)
    if lat is not None:
        provider.base_lat = lat
    if lon is not None:
        provider.base_lon = lon
    if data.get("display_name") is not None:
        data["display_name"] = data["display_name"].strip()
    # Virtual-Garage-only fields: partial — only keys actually submitted
    # change; everything else on the details row is preserved.
    vg_data = {
        key: data.pop(key)
        for key in ("storage_capacity", "access_hours", "pickup_available")
        if key in data
    }
    if vg_data:
        if provider.kind != "virtual_garage":
            raise ApiError(
                "virtual_garage_only",
                "Virtual Garage details can only be set on a virtual_garage provider",
                status_code=422,
            )
        if vg_data.get("storage_capacity", 0) is None or vg_data.get(
            "pickup_available", False
        ) is None:
            raise ApiError(
                "invalid_virtual_garage_details",
                "storage_capacity and pickup_available cannot be null",
                status_code=422,
            )
    pg_data = {
        key: data.pop(key)
        for key in ("bay_count", "opening_hours")
        if key in data
    }
    if pg_data:
        if provider.kind != "physical_garage":
            raise ApiError(
                "physical_garage_only",
                "Physical Garage details can only be set on a physical_garage provider",
                status_code=422,
            )
        if pg_data.get("bay_count", 0) is None:
            raise ApiError(
                "invalid_physical_garage_details",
                "bay_count cannot be null",
                status_code=422,
            )
    for field, value in data.items():
        setattr(provider, field, value)
    if vg_data:
        details = provider.virtual_garage_details
        if details is None:
            details = VirtualGarageDetails(
                provider_id=provider.id,
                storage_capacity=0,
                access_hours=None,
                pickup_available=False,
            )
            provider.virtual_garage_details = details
        for field, value in vg_data.items():
            setattr(details, field, value)
    if pg_data:
        pg_details = provider.physical_garage_details
        if pg_details is None:
            pg_details = PhysicalGarageDetails(
                provider_id=provider.id,
                bay_count=0,
                opening_hours=None,
            )
            provider.physical_garage_details = pg_details
        for field, value in pg_data.items():
            setattr(pg_details, field, value)

    if expertise is not None or services is not None:
        new_expertise = expertise if expertise is not None else [
            item.expertise_id for item in provider.expertise
        ]
        new_services = services if services is not None else [
            item.service_id for item in provider.services
        ]
        resolved = _validate_tags(new_expertise, new_services)

        # Flush the deletes before inserting the replacements. One flush would
        # insert first and break the (provider_id, id) unique constraints for
        # any capability that is kept.
        provider.expertise.clear()
        provider.services.clear()
        await db.flush()

        for item in resolved:
            provider.expertise.append(ProviderExpertise(expertise_id=item))
        for item in sorted(set(new_services)):
            provider.services.append(ProviderService(service_id=item))

    await db.flush()
    return provider


async def set_verification(
    db: AsyncSession, provider: Provider, *, verified: bool, actor_id
) -> Provider:
    provider.verified = verified
    provider.status = "verified" if verified else "pending_verification"
    if not verified:
        provider.available = False
    await db.flush()
    return provider


def _assert_dispatchable(issue_tag: str | None, service_id: str | None) -> None:
    """Fail closed when the inputs cannot be resolved to a matching expertise."""
    try:
        dispatch_expertise(issue_tag, service_id)
    except UnknownServiceError as exc:
        raise ApiError(
            "unknown_service",
            f"Unknown service id: {service_id}",
            status_code=422,
            details={"service_id": service_id},
        ) from exc
    except ServiceExpertiseMissingError as exc:
        raise ApiError(
            "service_not_dispatchable",
            "This service has no provider expertise mapping yet",
            status_code=422,
            details={"service_id": service_id},
        ) from exc


def _bonus(kind: str) -> float:
    return (
        MECHANIC_AVAILABILITY_BONUS
        if kind == "mechanic"
        else GARAGE_AVAILABILITY_BONUS
    )


async def search_providers(
    db: AsyncSession,
    *,
    lat: float,
    lon: float,
    issue_tag: str | None,
    service_id: str | None = None,
    kind: str | None = None,
    limit: int | None = None,
) -> list[ProviderMatchOut]:
    """Search providers with the same matching rule dispatch uses.

    ``service_id`` participates in the expertise filter through
    ``taxonomy.dispatch_expertise``; an unknown or unmapped service raises a
    422 instead of silently returning every available provider.
    """
    settings = get_settings()
    limit = limit or settings.offers_per_booking
    _assert_dispatchable(issue_tag, service_id)

    query = select(Provider).where(
        Provider.verified.is_(True),
        Provider.available.is_(True),
        Provider.penalized.is_(False),
        Provider.status == "verified",
    )
    if kind:
        query = query.where(Provider.kind == kind)
    result = await db.execute(query.limit(200))
    providers = list(result.scalars().unique())

    by_id = {str(provider.id): provider for provider in providers}
    candidates = [
        Candidate(
            id=str(provider.id),
            lat=provider.base_lat,
            lon=provider.base_lon,
            rating=provider.rating or None,
            tags=frozenset(item.expertise_id for item in provider.expertise),
            available=provider.available,
            verified=provider.verified,
            penalized=provider.penalized,
            availability_bonus=_bonus(provider.kind),
        )
        for provider in providers
    ]

    ranked = rank_candidates(
        candidates,
        origin_lat=lat,
        origin_lon=lon,
        radius_m=settings.search_radius_km * 1_000,
        limit=limit,
        issue_tag=issue_tag,
        service_id=service_id,
    )
    matches: list[ProviderMatchOut] = []
    for item in ranked:
        provider = by_id[item.candidate.id]
        matches.append(
            ProviderMatchOut(
                **provider_payload(provider),
                distance_m=round(item.distance_m, 2),
                score=round(item.score, 4),
            )
        )
    return matches


async def add_kyc(
    db: AsyncSession,
    provider: Provider,
    *,
    document_type: str,
    identifier_masked: str | None,
) -> ProviderKYCDocument:
    # ``file_key`` is intentionally never written: legacy identifier-only
    # submissions carry no file evidence and can never qualify for the VG-02
    # evidence-backed verification gate once M2c enables it.
    document = ProviderKYCDocument(
        provider_id=provider.id,
        document_type=document_type,
        identifier_masked=identifier_masked,
        file_key=None,
        status="pending",
        upload_status="initiated",
        scan_status="pending",
        is_legacy=False,
    )
    db.add(document)
    await db.flush()
    return document


async def review_kyc(
    db: AsyncSession,
    document: ProviderKYCDocument,
    *,
    status: str,
    notes: str | None,
    reviewer_id,
    reviewer_email: str | None = None,
    rejection_reason: str | None = None,
) -> ProviderKYCDocument:
    document.status = status
    document.notes = notes
    document.reviewed_by_user_id = reviewer_id
    document.reviewer_user_id_snapshot = reviewer_id
    document.reviewer_email_snapshot = reviewer_email
    document.historical_reviewer_unavailable = False
    if status == "rejected":
        document.rejection_reason = rejection_reason or "other"
    document.reviewed_at = utcnow()
    await db.flush()
    return document


async def provider_out(db: AsyncSession, provider: Provider) -> ProviderOut:
    return ProviderOut(**provider_payload(provider))


async def provider_payment_summary(db: AsyncSession, provider: Provider) -> dict:
    """Return gross captured booking-payment totals (integer paise) for owner review.

    This is NOT net provider earnings or withdrawable balance: commission,
    GST/TDS deductions and a payout ledger are not implemented yet.
    """
    rows = list(
        (
            await db.execute(
                select(Payment)
                .join(Booking, Booking.id == Payment.booking_id)
                .where(
                    Booking.provider_id == provider.id,
                    Payment.status == "captured",
                )
                .order_by(Payment.captured_at.desc(), Payment.created_at.desc())
            )
        ).scalars()
    )
    by_method: dict[str, int] = {}
    total = 0
    for payment in rows:
        amount = int(payment.amount_paise)
        total += amount
        by_method[payment.method] = by_method.get(payment.method, 0) + amount
    return {
        "provider_id": provider.id,
        "currency": "INR",
        "total_captured_payments_paise": total,
        "captured_count": len(rows),
        "by_method": by_method,
        "is_net_earnings": False,
        "is_withdrawable_balance": False,
        "ledger_note": (
            "Gross captured booking-payment total only. Commission, GST/TDS, "
            "and payout ledger are not implemented yet."
        ),
        "recent": [
            {
                "payment_id": p.id,
                "booking_id": p.booking_id,
                "method": p.method,
                "amount_paise": int(p.amount_paise),
                "currency": p.currency,
                "captured_at": p.captured_at,
            }
            for p in rows[:50]
        ],
    }


async def list_provider_members(db: AsyncSession, provider: Provider) -> list[dict]:
    rows = (
        await db.execute(
            select(ProviderMember, User)
            .join(User, User.id == ProviderMember.user_id)
            .where(ProviderMember.provider_id == provider.id)
            .order_by(ProviderMember.created_at.asc())
        )
    ).all()
    return [
        {
            "id": member.id,
            "user_id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "member_role": member.member_role,
            "created_at": member.created_at,
        }
        for member, user in rows
    ]


async def add_provider_member(
    db: AsyncSession, provider: Provider, *, email: str
) -> dict:
    normalized = email.strip().lower()
    user = (
        await db.execute(select(User).where(User.email == normalized))
    ).scalar_one_or_none()
    if user is None:
        raise ApiError("not_found", "User account not found", status_code=404)
    existing = (
        await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == provider.id,
                ProviderMember.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ApiError(
            "member_exists",
            "This account is already a member of the provider team",
            status_code=409,
        )
    member = ProviderMember(
        provider_id=provider.id,
        user_id=user.id,
        member_role="member",
    )
    db.add(member)
    await db.flush()
    return {
        "id": member.id,
        "user_id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "member_role": member.member_role,
        "created_at": member.created_at,
    }


async def remove_provider_member(
    db: AsyncSession, provider: Provider, *, member_user_id
) -> None:
    if str(provider.owner_user_id) == str(member_user_id):
        raise ApiError(
            "cannot_remove_owner",
            "The provider owner cannot be removed from the team",
            status_code=409,
        )
    member = (
        await db.execute(
            select(ProviderMember).where(
                ProviderMember.provider_id == provider.id,
                ProviderMember.user_id == member_user_id,
            )
        )
    ).scalar_one_or_none()
    if member is None:
        raise ApiError("not_found", "Provider member not found", status_code=404)
    await db.delete(member)
    await db.flush()


async def set_provider_penalty(
    db: AsyncSession,
    provider: Provider,
    *,
    penalized: bool,
    suspend: bool = False,
    reason: str | None = None,
) -> Provider:
    cleaned = (reason or "").strip() or None
    if penalized and not cleaned:
        raise ApiError(
            "penalty_reason_required",
            "A reason is required when penalizing or suspending a provider",
            status_code=422,
        )
    provider.penalized = penalized
    if penalized:
        provider.available = False
        if suspend:
            provider.status = "suspended"
    else:
        if provider.status == "suspended":
            provider.status = (
                "verified" if provider.verified else "pending_verification"
            )
    await db.flush()
    return provider
