"""Geocoding policy: no autocomplete, one request per second, honest degradation.

These tests never touch the network. The outbound transport is replaced with an
``httpx.MockTransport`` that records every call, so "zero upstream requests"
is an assertion about a real request count rather than about a code path.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.core.config import Settings
from app.core.geocoding import (
    GeocodingService,
    contact_user_agent,
    parse_service_area,
    reserve_upstream_slot,
)


def _settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "app_env": "test",
        "database_url": "sqlite+aiosqlite:///./.pytest.db",
        "jwt_secret": "test-secret-" + "x" * 48,
        "payment_gateway": "fake",
        "geocoder_upstream": "https://geocoder.test/search",
        "geocoder_reverse_upstream": "https://geocoder.test/reverse",
        "geocoder_contact_url": "https://clutchd.test/contact",
        "geocoder_gate_dir": Path("/tmp/clutchd-geocode-test-unknown"),
        "geocoder_min_interval_ms": 1_000,
    }
    base.update(overrides)
    return Settings(**base)


class Recorder:
    """Counts upstream calls and serves canned payloads."""

    def __init__(self, *, status: int = 200, failing: bool = False) -> None:
        self.calls: list[httpx.Request] = []
        self.status = status
        self.failing = failing

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.failing:
            raise httpx.ConnectError("upstream down", request=request)
        if request.url.path.endswith("/reverse"):
            return httpx.Response(
                self.status,
                json={
                    "display_name": "12, Cross Cut Road, Coimbatore",
                    "address": {
                        "road": "Cross Cut Road",
                        "suburb": "Ram Nagar",
                        "city": "Coimbatore",
                    },
                },
            )
        return httpx.Response(
            self.status,
            json=[
                {"display_name": "Gandhipuram, Coimbatore", "lat": "11.0170", "lon": "76.9670"},
                {"display_name": "R.S. Puram, Coimbatore", "lat": "11.0080", "lon": "76.9490"},
            ],
        )

    def service(self, settings: Settings) -> GeocodingService:
        client = httpx.AsyncClient(transport=httpx.MockTransport(self.handler))
        return GeocodingService(settings, client=client)


@pytest.fixture()
def gate_dir(tmp_path: Path) -> Path:
    directory = tmp_path / "gate"
    directory.mkdir()
    return directory


def test_a_single_character_is_never_an_upstream_request(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    result = asyncio.run(service.search("g"))

    assert result["tooShort"] is True
    assert result["results"] == []
    assert recorder.calls == [], "typing must not become an upstream request"


def test_an_explicit_query_reaches_the_configured_upstream_once(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    result = asyncio.run(service.search("Gandhipuram"))

    assert len(recorder.calls) == 1
    request = recorder.calls[0]
    assert request.url.host == "geocoder.test"
    assert request.url.params["q"] == "Gandhipuram"
    assert request.url.params["format"] == "jsonv2"
    assert request.headers["user-agent"].startswith("ClutchD/2.0")
    assert [row["label"] for row in result["results"]][0].startswith("Gandhipuram")


def test_repeated_queries_are_served_from_cache_not_the_gate(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    first = asyncio.run(service.search("Ram Nagar"))
    # Immediately again: inside the one-second budget, so a non-cached answer
    # would have to be "limited". A cache hit costs the provider nothing.
    second = asyncio.run(service.search("ram nagar"))

    assert first == second
    assert len(recorder.calls) == 1


def test_the_second_distinct_query_inside_a_second_is_refused(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    asyncio.run(service.search("Gandhipuram"))
    limited = asyncio.run(service.search("R.S. Puram"))

    assert limited["limited"] is True
    assert limited["retryAfterMs"] > 0
    assert len(recorder.calls) == 1, "a refused request must not reach the provider"


def test_reverse_geocoding_shares_the_search_budget(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    asyncio.run(service.search("Gandhipuram"))
    reverse = asyncio.run(service.reverse(11.0168, 76.9558))

    # The provider meters the application, not the endpoint: the reverse lookup
    # is the second request in the same second and must be refused.
    assert reverse["limited"] is True
    assert all("/reverse" not in str(call.url) for call in recorder.calls)


def test_reverse_lookup_outside_the_service_area_never_calls_out(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    result = asyncio.run(service.reverse(13.0827, 80.2707))  # Chennai

    assert result == {"address": None, "outOfArea": True}
    assert recorder.calls == []


def test_a_degraded_upstream_is_a_usable_answer(gate_dir: Path) -> None:
    recorder = Recorder(failing=True)
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["degraded"] is True
    assert result["results"] == []


def test_an_unconfigured_contact_disables_the_geocoder_rather_than_guessing(
    gate_dir: Path,
) -> None:
    recorder = Recorder()
    service = recorder.service(
        _settings(geocoder_gate_dir=gate_dir, geocoder_contact_url="", geocoder_user_agent="")
    )

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["notConfigured"] is True
    assert recorder.calls == []
    agent, configured = contact_user_agent(
        _settings(geocoder_gate_dir=gate_dir, geocoder_contact_url="", geocoder_user_agent="")
    )
    assert configured is False
    assert "@" not in agent, "no invented contact address"


def test_no_upstream_configured_means_no_request(gate_dir: Path) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir, geocoder_upstream=""))

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["notConfigured"] is True
    assert recorder.calls == []


def test_the_gate_is_shared_between_processes_not_per_process(gate_dir: Path) -> None:
    """Two independent service objects stand in for two worker processes."""

    first = Recorder()
    second = Recorder()
    settings = _settings(geocoder_gate_dir=gate_dir)

    asyncio.run(first.service(settings).search("Gandhipuram"))
    result = asyncio.run(second.service(settings).search("Saibaba Colony"))

    assert len(first.calls) == 1
    assert second.calls == []
    assert result["limited"] is True


def test_the_gate_allows_one_request_then_recovers_after_the_interval(
    gate_dir: Path,
) -> None:
    async def sequence() -> tuple[bool, bool, bool, int]:
        first = await reserve_upstream_slot(gate_dir, min_interval_ms=1_000)
        second = await reserve_upstream_slot(gate_dir, min_interval_ms=1_000)
        await asyncio.sleep(1.05)
        third = await reserve_upstream_slot(gate_dir, min_interval_ms=1_000)
        return first.allowed, second.allowed, third.allowed, second.retry_after_ms

    first, second, third, retry_after = asyncio.run(sequence())

    assert first is True
    assert second is False, "a second request in the same second must be refused"
    assert 0 < retry_after <= 1_000
    assert third is True, "the budget refills after the interval"


def test_the_interval_can_never_be_configured_below_the_policy(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        _settings(geocoder_min_interval_ms=200, geocoder_gate_dir=tmp_path)


def test_the_service_area_parser_is_bounded_and_forgiving() -> None:
    assert parse_service_area("10.7,11.4,76.5,77.4") == (10.7, 11.4, 76.5, 77.4)
    assert parse_service_area("nonsense") == (10.7, 11.4, 76.5, 77.4)
    assert parse_service_area("1,2,3") == (10.7, 11.4, 76.5, 77.4)


def test_the_gate_fails_closed_when_the_directory_is_unusable(tmp_path: Path) -> None:
    blocker = tmp_path / "not-a-directory"
    blocker.write_text("x", encoding="utf-8")

    decision = asyncio.run(reserve_upstream_slot(blocker))

    assert decision.allowed is False
    assert decision.degraded is True

# ── The HTTP surface ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_the_endpoint_answers_a_limited_request_with_429_and_retry_after(
    app_client, monkeypatch, gate_dir: Path
) -> None:
    from app.api.v1 import geocode as geocode_api

    recorder = Recorder()
    settings = _settings(geocoder_gate_dir=gate_dir)
    service = recorder.service(settings)
    monkeypatch.setattr(geocode_api, "get_geocoding_service", lambda: service)

    first = await app_client.get("/api/v1/geocode", params={"q": "Gandhipuram"})
    second = await app_client.get("/api/v1/geocode", params={"q": "R.S. Puram"})

    assert first.status_code == 200
    assert first.json()["results"][0]["label"].startswith("Gandhipuram")
    assert second.status_code == 429
    assert second.headers["retry-after"].isdigit()
    assert second.json()["limited"] is True
    assert len(recorder.calls) == 1


@pytest.mark.asyncio
async def test_the_endpoint_refuses_a_single_character_without_calling_out(
    app_client, monkeypatch, gate_dir: Path
) -> None:
    from app.api.v1 import geocode as geocode_api

    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))
    monkeypatch.setattr(geocode_api, "get_geocoding_service", lambda: service)

    response = await app_client.get("/api/v1/geocode", params={"q": "g"})

    assert response.status_code == 200
    assert response.json() == {"results": [], "tooShort": True}
    assert recorder.calls == []


@pytest.mark.asyncio
async def test_a_reverse_lookup_outside_the_area_is_an_ordinary_answer(
    app_client, monkeypatch, gate_dir: Path
) -> None:
    from app.api.v1 import geocode as geocode_api

    recorder = Recorder()
    service = recorder.service(_settings(geocoder_gate_dir=gate_dir))
    monkeypatch.setattr(geocode_api, "get_geocoding_service", lambda: service)

    response = await app_client.get("/api/v1/geocode", params={"lat": 13.08, "lon": 80.27})

    assert response.status_code == 200
    assert response.json() == {"address": None, "outOfArea": True}
    assert recorder.calls == []
