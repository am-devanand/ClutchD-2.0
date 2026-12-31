"""Service-aware provider matching.

Covers the canonical ``service_id -> expertise`` resolution used by dispatch
and by ``GET /providers/search``, and proves that an issue-tag booking keeps its
existing behaviour.

Scenario matrix (documented in ``docs/V2-API-PLAN.md``):

* issue tag only          -> issue tag expertise (unchanged)
* service only            -> canonical service expertise
* both                    -> issue tag wins when it carries an expertise
* unknown service         -> 422 ``unknown_service`` (fail closed, even with
                             a valid issue tag: existence precedes precedence)
* service without mapping -> 422 ``service_not_dispatchable`` (fail closed
                             when it is the only matching input; with a valid
                             issue tag the tag's expertise wins)
"""

from __future__ import annotations

import pytest

from app.domain.matching import Candidate, rank_candidates
from app.domain.taxonomy import (
    ServiceExpertiseMissingError,
    UnknownServiceError,
    dispatch_expertise,
    issue_tags,
)
from tests.conftest import auth_header, register
from tests.test_booking_flow import create_vehicle, make_admin

ORIGIN = (11.0168, 76.9558)


def _candidate(candidate_id: str, expertise: str, **kwargs: object) -> Candidate[str]:
    return Candidate(
        id=candidate_id,
        lat=ORIGIN[0],
        lon=ORIGIN[1],
        rating=4.0,
        tags=(expertise,),
        **kwargs,
    )


# --------------------------------------------------------------------------- #
# Canonical resolution
# --------------------------------------------------------------------------- #


def test_issue_tag_resolution_is_unchanged() -> None:
    assert dispatch_expertise("flat_tire", None) == "tires"
    assert dispatch_expertise("tires", None) == "tires"


def test_service_resolution_uses_the_taxonomy() -> None:
    assert dispatch_expertise(None, "flat_tyre_help") == "tires"
    assert dispatch_expertise(None, "brake_repair") == "brakes"


def test_issue_tag_wins_when_both_inputs_are_present() -> None:
    # The tag is the more specific signal and keeps its existing meaning.
    assert dispatch_expertise("brake_issue", "flat_tyre_help") == "brakes"


def test_an_issue_tag_without_expertise_falls_back_to_the_service() -> None:
    # ``other`` is canonical but maps to no expertise, so the service decides.
    assert dispatch_expertise("other", "brake_repair") == "brakes"
    # Without a service the historical "no filter" behaviour is preserved.
    assert dispatch_expertise("other", None) is None
    assert dispatch_expertise("does-not-exist", None) is None


def test_unknown_service_fails_closed() -> None:
    with pytest.raises(UnknownServiceError):
        dispatch_expertise(None, "not_a_service")
    with pytest.raises(UnknownServiceError):
        dispatch_expertise("other", "not_a_service")
    # Existence precedes precedence: a valid issue tag must never make an
    # unknown service id acceptable.
    with pytest.raises(UnknownServiceError):
        dispatch_expertise("flat_tire", "not_a_service")


def test_service_without_expertise_fails_closed() -> None:
    with pytest.raises(ServiceExpertiseMissingError):
        dispatch_expertise(None, "towing")
    with pytest.raises(ServiceExpertiseMissingError):
        dispatch_expertise("other", "towing")


def test_unmapped_service_with_valid_issue_tag_uses_issue_precedence() -> None:
    # ``towing`` is known but unmapped; the valid issue tag is the selected
    # matching input, so its expertise wins instead of failing closed.
    assert dispatch_expertise("flat_tire", "towing") == "tires"

    tires = _candidate("tires", "tires")
    brakes = _candidate("brakes", "brakes")
    ranked = rank_candidates(
        [tires, brakes],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        issue_tag="flat_tire",
        service_id="towing",
    )
    assert [item.candidate.id for item in ranked] == ["tires"]

    with pytest.raises(UnknownServiceError):
        rank_candidates(
            [tires],
            origin_lat=ORIGIN[0],
            origin_lon=ORIGIN[1],
            radius_m=5_000,
            issue_tag="flat_tire",
            service_id="not_a_service",
        )


# --------------------------------------------------------------------------- #
# Ranking
# --------------------------------------------------------------------------- #


def test_service_only_ranking_filters_by_service_expertise() -> None:
    tires = _candidate("tires", "tires")
    brakes = _candidate("brakes", "brakes")

    ranked = rank_candidates(
        [tires, brakes],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        service_id="flat_tyre_help",
    )
    assert [item.candidate.id for item in ranked] == ["tires"]


def test_issue_tag_only_ranking_is_unchanged() -> None:
    tires = _candidate("tires", "tires")
    brakes = _candidate("brakes", "brakes")

    ranked = rank_candidates(
        [tires, brakes],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        issue_tag="flat_tire",
    )
    assert [item.candidate.id for item in ranked] == ["tires"]


def test_eligibility_rules_still_apply_to_service_matching() -> None:
    available = _candidate("available", "tires")
    busy = _candidate("busy", "tires", available=False)
    unverified = _candidate("unverified", "tires", verified=False)
    penalized = _candidate("penalized", "tires", penalized=True)

    ranked = rank_candidates(
        [available, busy, unverified, penalized],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        service_id="flat_tyre_help",
    )
    assert [item.candidate.id for item in ranked] == ["available"]


def test_service_matching_still_applies_the_radius() -> None:
    far = Candidate(
        id="far",
        lat=ORIGIN[0] + 0.5,
        lon=ORIGIN[1],
        rating=5.0,
        tags=("tires",),
    )
    ranked = rank_candidates(
        [far],
        origin_lat=ORIGIN[0],
        origin_lon=ORIGIN[1],
        radius_m=5_000,
        service_id="flat_tyre_help",
    )
    assert ranked == []


# --------------------------------------------------------------------------- #
# API end to end
# --------------------------------------------------------------------------- #


async def _verified_provider(
    client,
    admin_token: str,
    *,
    email: str,
    expertise: list[str],
    services: list[str],
) -> dict:
    """Create, KYC, verify and publish one provider, returning its details."""
    account = await register(client, email=email)
    token = account["access_token"]
    headers = auth_header(token)

    created = await client.post(
        "/api/v1/providers",
        json={
            "kind": "mechanic",
            "display_name": f"Provider {email.split('@')[0]}",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
            "expertise": expertise,
            "services": services,
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    provider = created.json()

    from tests.kyc_test_helper import upload_and_scan_clean_kyc

    kyc_doc = await upload_and_scan_clean_kyc(
        client,
        None,
        provider["id"],
        headers,
        document_type="aadhaar",
        identifier_masked="XXXX-1234",
    )

    admin_headers = auth_header(admin_token)
    pending = await client.get("/api/v1/admin/kyc", headers=admin_headers)
    assert pending.status_code == 200, pending.text
    document = next(
        item for item in pending.json() if item["id"] == kyc_doc["id"]
    )
    reviewed = await client.post(
        f"/api/v1/admin/kyc/{document['id']}/review",
        json={"status": "approved"},
        headers=admin_headers,
    )
    assert reviewed.status_code == 200, reviewed.text

    verified = await client.post(
        f"/api/v1/admin/providers/{provider['id']}/verify",
        json={"verified": True},
        headers=admin_headers,
    )
    assert verified.status_code == 200, verified.text

    available = await client.patch(
        f"/api/v1/providers/{provider['id']}",
        json={"available": True},
        headers=headers,
    )
    assert available.status_code == 200, available.text
    return {**available.json(), "token": token}


async def _offer_provider_ids(client, provider: dict) -> list[str]:
    offers = await client.get(
        "/api/v1/offers/mine", headers=auth_header(provider["token"])
    )
    assert offers.status_code == 200, offers.text
    return [item["booking_id"] for item in offers.json()]


async def _create_booking(
    client,
    token: str,
    vehicle_id: str,
    *,
    issue_tag: str | None,
    service_id: str | None,
):
    return await client.post(
        "/api/v1/bookings",
        json={
            "vehicle_id": vehicle_id,
            "issue_tag": issue_tag,
            "service_id": service_id,
            "description": "Service request",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
            "address": "RS Puram, Coimbatore",
        },
        headers=auth_header(token),
    )


@pytest.mark.asyncio
async def test_service_only_booking_reaches_only_matching_providers(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="service-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    brakes = await _verified_provider(
        app_client,
        admin_token,
        email="brakes@example.com",
        expertise=["brakes"],
        services=["brake_repair"],
    )

    search = await app_client.get(
        "/api/v1/providers/search",
        params={"lat": ORIGIN[0], "lon": ORIGIN[1], "service_id": "flat_tyre_help"},
        headers=auth_header(customer_token),
    )
    assert search.status_code == 200, search.text
    assert [item["id"] for item in search.json()] == [tyres["id"]]

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag=None,
        service_id="flat_tyre_help",
    )
    assert booking.status_code == 201, booking.text
    booking_id = booking.json()["id"]

    assert await _offer_provider_ids(app_client, tyres) == [booking_id]
    assert await _offer_provider_ids(app_client, brakes) == []


@pytest.mark.asyncio
async def test_issue_tag_only_booking_is_unchanged(app_client, db_session) -> None:
    customer = await register(app_client, email="tag-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="tag-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    brakes = await _verified_provider(
        app_client,
        admin_token,
        email="tag-brakes@example.com",
        expertise=["brakes"],
        services=["brake_repair"],
    )

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag="flat_tire",
        service_id=None,
    )
    assert booking.status_code == 201, booking.text
    booking_id = booking.json()["id"]

    assert await _offer_provider_ids(app_client, tyres) == [booking_id]
    assert await _offer_provider_ids(app_client, brakes) == []


@pytest.mark.asyncio
async def test_both_inputs_keep_issue_tag_precedence(app_client, db_session) -> None:
    customer = await register(app_client, email="both-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="both-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    brakes = await _verified_provider(
        app_client,
        admin_token,
        email="both-brakes@example.com",
        expertise=["brakes"],
        services=["brake_repair"],
    )

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag="brake_issue",
        service_id="flat_tyre_help",
    )
    assert booking.status_code == 201, booking.text
    booking_id = booking.json()["id"]

    assert await _offer_provider_ids(app_client, brakes) == [booking_id]
    assert await _offer_provider_ids(app_client, tyres) == []


@pytest.mark.asyncio
async def test_unavailable_provider_receives_no_service_offer(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="paused-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="paused-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    paused = await app_client.patch(
        f"/api/v1/providers/{tyres['id']}",
        json={"available": False},
        headers=auth_header(tyres["token"]),
    )
    assert paused.status_code == 200, paused.text

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag=None,
        service_id="flat_tyre_help",
    )
    assert booking.status_code == 201, booking.text
    assert await _offer_provider_ids(app_client, tyres) == []


@pytest.mark.asyncio
async def test_unknown_service_id_fails_closed(app_client, db_session) -> None:
    customer = await register(app_client, email="unknown-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    await _verified_provider(
        app_client,
        admin_token,
        email="unknown-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag=None,
        service_id="not_a_service",
    )
    assert booking.status_code == 422, booking.text
    assert booking.json()["error"]["code"] == "unknown_service"

    search = await app_client.get(
        "/api/v1/providers/search",
        params={"lat": ORIGIN[0], "lon": ORIGIN[1], "service_id": "not_a_service"},
        headers=auth_header(customer_token),
    )
    assert search.status_code == 422, search.text
    assert search.json()["error"]["code"] == "unknown_service"


@pytest.mark.asyncio
async def test_unmapped_service_booking_fails_closed(app_client, db_session) -> None:
    customer = await register(app_client, email="towing-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    await _verified_provider(
        app_client,
        admin_token,
        email="towing-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )

    # "towing" is canonical but carries no expertise: it must not fall back to
    # offering the job to every available provider.
    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag=None,
        service_id="towing",
    )
    assert booking.status_code == 422, booking.text
    assert booking.json()["error"]["code"] == "service_not_dispatchable"

    estimate = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "vehicle_id": vehicle["id"],
            "service_id": "towing",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
        },
        headers=auth_header(customer_token),
    )
    assert estimate.status_code == 422, estimate.text
    assert estimate.json()["error"]["code"] == "service_not_dispatchable"


@pytest.mark.asyncio
async def test_service_only_estimate_reports_a_matching_provider(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="estimate-customer@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)

    admin_token = await make_admin(db_session)
    await _verified_provider(
        app_client,
        admin_token,
        email="estimate-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )

    matching = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "vehicle_id": vehicle["id"],
            "service_id": "flat_tyre_help",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
        },
        headers=auth_header(customer_token),
    )
    assert matching.status_code == 200, matching.text
    assert matching.json()["provider_available"] is True

    unrelated = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "vehicle_id": vehicle["id"],
            "service_id": "brake_repair",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
        },
        headers=auth_header(customer_token),
    )
    assert unrelated.status_code == 200, unrelated.text
    assert unrelated.json()["provider_available"] is False


# --------------------------------------------------------------------------- #
# Capability writes and remaining dispatch rules
# --------------------------------------------------------------------------- #


async def _create_provider(client, token: str, **overrides: object):
    body = {
        "kind": "mechanic",
        "display_name": "Capability Test",
        "lat": ORIGIN[0],
        "lon": ORIGIN[1],
    }
    body.update(overrides)
    return await client.post(
        "/api/v1/providers", json=body, headers=auth_header(token)
    )


@pytest.mark.asyncio
async def test_search_with_both_inputs_keeps_issue_tag_precedence(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="search-both@example.com")
    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="search-both-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    brakes = await _verified_provider(
        app_client,
        admin_token,
        email="search-both-brakes@example.com",
        expertise=["brakes"],
        services=["brake_repair"],
    )

    search = await app_client.get(
        "/api/v1/providers/search",
        params={
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
            "issue_tag": "brake_issue",
            "service_id": "flat_tyre_help",
        },
        headers=auth_header(customer["access_token"]),
    )
    assert search.status_code == 200, search.text
    assert [item["id"] for item in search.json()] == [brakes["id"]]
    assert tyres["id"] not in [item["id"] for item in search.json()]


@pytest.mark.asyncio
async def test_combined_input_validation_edge_cases(
    app_client, db_session
) -> None:
    """Unknown services fail closed even with a valid issue tag (search,
    booking create and estimate); a known unmapped service with a valid
    issue tag keeps issue-tag precedence and filters by the tag expertise."""
    customer = await register(app_client, email="combined-edge@example.com")
    customer_token = customer["access_token"]
    vehicle = await create_vehicle(app_client, customer_token)
    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="combined-edge-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )
    brakes = await _verified_provider(
        app_client,
        admin_token,
        email="combined-edge-brakes@example.com",
        expertise=["brakes"],
        services=["brake_repair"],
    )

    # Unknown service + valid issue tag: rejected on every entry point.
    search = await app_client.get(
        "/api/v1/providers/search",
        params={
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
            "issue_tag": "flat_tire",
            "service_id": "not_a_service",
        },
        headers=auth_header(customer_token),
    )
    assert search.status_code == 422, search.text
    assert search.json()["error"]["code"] == "unknown_service"

    booking = await _create_booking(
        app_client,
        customer_token,
        vehicle["id"],
        issue_tag="flat_tire",
        service_id="not_a_service",
    )
    assert booking.status_code == 422, booking.text
    assert booking.json()["error"]["code"] == "unknown_service"

    estimate = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "vehicle_id": vehicle["id"],
            "issue_tag": "flat_tire",
            "service_id": "not_a_service",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
        },
        headers=auth_header(customer_token),
    )
    assert estimate.status_code == 422, estimate.text
    assert estimate.json()["error"]["code"] == "unknown_service"

    # Known unmapped service + valid issue tag: tag precedence, candidate
    # set filtered to the tag expertise only.
    search = await app_client.get(
        "/api/v1/providers/search",
        params={
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
            "issue_tag": "flat_tire",
            "service_id": "towing",
        },
        headers=auth_header(customer_token),
    )
    assert search.status_code == 200, search.text
    assert [item["id"] for item in search.json()] == [tyres["id"]]
    assert brakes["id"] not in [item["id"] for item in search.json()]


@pytest.mark.asyncio
async def test_onboarding_validates_and_derives_expertise(app_client) -> None:
    account = await register(app_client, email="onboard-owner@example.com")
    token = account["access_token"]

    invalid = await _create_provider(
        app_client, token, services=["not_a_service"]
    )
    assert invalid.status_code == 422, invalid.text
    assert invalid.json()["error"]["code"] == "unknown_service"

    created = await _create_provider(
        app_client,
        token,
        expertise=["engine"],
        services=["brake_repair", "flat_tyre_help", "flat_tyre_help"],
    )
    assert created.status_code == 201, created.text
    provider = created.json()
    assert provider["expertise"] == ["brakes", "engine", "tires"]
    assert provider["services"] == ["brake_repair", "flat_tyre_help"]


@pytest.mark.asyncio
async def test_onboarding_accepts_an_unmapped_service_without_dispatch(
    app_client,
) -> None:
    # A provider may offer "towing" even though the taxonomy maps it to no
    # expertise; onboarding must not invent an expertise for it.
    account = await register(app_client, email="tow-owner@example.com")
    created = await _create_provider(
        app_client, account["access_token"], services=["towing"]
    )
    assert created.status_code == 201, created.text
    assert created.json()["services"] == ["towing"]
    assert created.json()["expertise"] == []


@pytest.mark.asyncio
async def test_capability_patch_preserves_declared_expertise_and_rejects_unknown(
    app_client,
) -> None:
    owner = await register(app_client, email="patch-owner@example.com")
    token = owner["access_token"]
    created = await _create_provider(
        app_client, token, expertise=["engine"], services=["brake_repair"]
    )
    assert created.status_code == 201, created.text
    provider_id = created.json()["id"]

    updated = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"services": ["flat_tyre_help"]},
        headers=auth_header(token),
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    # The declared "engine" and the previously implied "brakes" survive; the
    # new service adds "tires". No stale service row remains.
    assert body["expertise"] == ["brakes", "engine", "tires"]
    assert body["services"] == ["flat_tyre_help"]

    rejected = await app_client.patch(
        f"/api/v1/providers/{provider_id}",
        json={"services": ["not_a_service"]},
        headers=auth_header(token),
    )
    assert rejected.status_code == 422, rejected.text
    assert rejected.json()["error"]["code"] == "unknown_service"

    unchanged = await app_client.get(
        f"/api/v1/providers/{provider_id}", headers=auth_header(token)
    )
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["services"] == ["flat_tyre_help"]
    assert unchanged.json()["expertise"] == ["brakes", "engine", "tires"]


@pytest.mark.asyncio
async def test_provider_with_expertise_only_receives_service_booking(
    app_client, db_session
) -> None:
    # Dispatch matches expertise, not the provider's service list: a provider
    # that declared "tires" without naming every tyre service still gets the job.
    customer = await register(app_client, email="expertise-only-customer@example.com")
    vehicle = await create_vehicle(app_client, customer["access_token"])

    admin_token = await make_admin(db_session)
    tyres = await _verified_provider(
        app_client,
        admin_token,
        email="expertise-only-tyres@example.com",
        expertise=["tires"],
        services=[],
    )

    booking = await _create_booking(
        app_client,
        customer["access_token"],
        vehicle["id"],
        issue_tag=None,
        service_id="flat_tyre_help",
    )
    assert booking.status_code == 201, booking.text
    assert await _offer_provider_ids(app_client, tyres) == [booking.json()["id"]]


@pytest.mark.asyncio
async def test_service_only_estimate_uses_the_canonical_service_band(
    app_client, db_session
) -> None:
    customer = await register(app_client, email="band-customer@example.com")
    vehicle = await create_vehicle(app_client, customer["access_token"])

    admin_token = await make_admin(db_session)
    await _verified_provider(
        app_client,
        admin_token,
        email="band-tyres@example.com",
        expertise=["tires"],
        services=["flat_tyre_help"],
    )

    estimate = await app_client.post(
        "/api/v1/bookings/estimate",
        json={
            "vehicle_id": vehicle["id"],
            "service_id": "flat_tyre_help",
            "lat": ORIGIN[0],
            "lon": ORIGIN[1],
        },
        headers=auth_header(customer["access_token"]),
    )
    assert estimate.status_code == 200, estimate.text
    tires = [tag for tag in issue_tags().values() if tag.expertise == "tires"]
    assert tires
    assert estimate.json()["service_paise_min"] == min(tag.min_paise for tag in tires)
    assert estimate.json()["service_paise_max"] == max(tag.max_paise for tag in tires)
