"""Geocoding policy: no autocomplete, one request per second, honest degradation.

These tests never touch the network. The outbound transport is replaced with an
``httpx.MockTransport`` that records every call, so "zero upstream requests"
is an assertion about a real request count rather than about a code path.
"""

from __future__ import annotations

import asyncio
import os
from typing import Any

import httpx
import pytest
from fastapi import Response

from app.api.v1 import geocode as geocode_route
from app.core.config import Settings
from app.core.geocoder_budget import BudgetDecision, reserve_slot
from app.core.geocoding import (
    GeocodingService,
    contact_user_agent,
    parse_service_area,
)

REDIS_URL = os.environ.get("GEOCODER_TEST_REDIS_URL", "redis://127.0.0.1:6399/0")


def _settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "app_env": "test",
        "database_url": "sqlite+aiosqlite:///./.pytest.db",
        "jwt_secret": "test-secret-" + "x" * 48,
        "payment_gateway": "fake",
        "geocoder_upstream": "https://geocoder.test/search",
        "geocoder_reverse_upstream": "https://geocoder.test/reverse",
        "geocoder_contact_url": "https://clutchd.test/contact",
        "geocoder_redis_url": REDIS_URL,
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


def test_a_single_character_is_never_an_upstream_request() -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    result = asyncio.run(service.search("g"))

    assert result["tooShort"] is True
    assert result["results"] == []
    assert recorder.calls == [], "typing must not become an upstream request"


def test_an_explicit_query_reaches_the_configured_upstream_once(redis_budget) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    result = asyncio.run(service.search("Gandhipuram"))

    assert len(recorder.calls) == 1
    request = recorder.calls[0]
    assert request.url.host == "geocoder.test"
    assert request.url.params["q"] == "Gandhipuram"
    assert request.url.params["format"] == "jsonv2"
    assert request.headers["user-agent"].startswith("ClutchD/2.0")
    assert [row["label"] for row in result["results"]][0].startswith("Gandhipuram")


def test_repeated_queries_are_served_from_cache_not_the_gate(redis_budget) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    first = asyncio.run(service.search("Ram Nagar"))
    # Immediately again: inside the one-second budget, so a non-cached answer
    # would have to be "limited". A cache hit costs the provider nothing.
    second = asyncio.run(service.search("ram nagar"))

    assert first == second
    assert len(recorder.calls) == 1


def test_the_second_distinct_query_inside_a_second_is_refused(redis_budget) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    asyncio.run(service.search("Gandhipuram"))
    limited = asyncio.run(service.search("R.S. Puram"))

    assert limited["limited"] is True
    assert limited["retryAfterMs"] > 0
    assert len(recorder.calls) == 1, "a refused request must not reach the provider"


def test_reverse_geocoding_shares_the_search_budget(redis_budget) -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    asyncio.run(service.search("Gandhipuram"))
    reverse = asyncio.run(service.reverse(11.0168, 76.9558))

    # The provider meters the application, not the endpoint: the reverse lookup
    # is the second request in the same second and must be refused.
    assert reverse["limited"] is True
    assert all("/reverse" not in str(call.url) for call in recorder.calls)


def test_reverse_lookup_outside_the_service_area_never_calls_out() -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    result = asyncio.run(service.reverse(13.0827, 80.2707))  # Chennai

    assert result == {"address": None, "outOfArea": True}
    assert recorder.calls == []


def test_a_degraded_upstream_is_a_usable_answer(redis_budget) -> None:
    recorder = Recorder(failing=True)
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL))

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["degraded"] is True
    assert result["results"] == []


def test_an_unconfigured_contact_disables_the_geocoder_rather_than_guessing(
) -> None:
    recorder = Recorder()
    service = recorder.service(
        _settings(geocoder_redis_url=REDIS_URL, geocoder_contact_url="", geocoder_user_agent="")
    )

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["notConfigured"] is True
    assert recorder.calls == []
    agent, configured = contact_user_agent(
        _settings(geocoder_redis_url=REDIS_URL, geocoder_contact_url="", geocoder_user_agent="")
    )
    assert configured is False
    assert "@" not in agent, "no invented contact address"


def test_no_upstream_configured_means_no_request() -> None:
    recorder = Recorder()
    service = recorder.service(_settings(geocoder_redis_url=REDIS_URL, geocoder_upstream=""))

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["notConfigured"] is True
    assert recorder.calls == []


def test_the_gate_is_shared_between_processes_not_per_process(redis_budget) -> None:
    """Two independent service objects stand in for two worker processes."""

    first = Recorder()
    second = Recorder()
    settings = _settings(geocoder_redis_url=REDIS_URL)

    asyncio.run(first.service(settings).search("Gandhipuram"))
    result = asyncio.run(second.service(settings).search("Saibaba Colony"))

    assert len(first.calls) == 1
    assert second.calls == []
    assert result["limited"] is True


def test_the_budget_allows_one_request_then_recovers_after_the_interval(redis_budget) -> None:
    """The window is data, not a lock: it expires on its own."""

    async def sequence() -> tuple[bool, bool, bool, int]:
        settings = _settings()
        first = await reserve_slot(settings, min_interval_ms=1_000)
        second = await reserve_slot(settings, min_interval_ms=1_000)
        await asyncio.sleep(second.retry_after_ms / 1000 + 0.03)
        third = await reserve_slot(settings, min_interval_ms=1_000)
        return first.allowed, second.allowed, third.allowed, second.retry_after_ms

    first, second, third, retry_after = asyncio.run(sequence())

    assert first is True
    assert second is False, "a second request in the same second must be refused"
    assert 0 < retry_after <= 1_000
    assert third is True, "the budget refills after the interval"


def test_the_interval_can_never_be_configured_below_the_policy() -> None:
    with pytest.raises(ValueError):
        _settings(geocoder_min_interval_ms=200)


def test_the_service_area_parser_is_bounded_and_forgiving() -> None:
    assert parse_service_area("10.7,11.4,76.5,77.4") == (10.7, 11.4, 76.5, 77.4)
    assert parse_service_area("nonsense") == (10.7, 11.4, 76.5, 77.4)
    assert parse_service_area("1,2,3") == (10.7, 11.4, 76.5, 77.4)


def test_an_unusable_shared_budget_fails_closed() -> None:
    """A budget that cannot be consulted must refuse, not allow.

    This is the behaviour the old lease file got wrong in a different way (it
    read an unreadable stamp as "first use"); here an unreachable server, an
    unconfigured URL and a corrupt value all refuse.
    """

    unreachable = asyncio.run(
        reserve_slot(_settings(geocoder_redis_url="redis://127.0.0.1:6398/0"))
    )
    assert unreachable.allowed is False
    assert unreachable.degraded is True

    unconfigured = asyncio.run(
        reserve_slot(_settings(geocoder_redis_url="", redis_url="memory://"))
    )
    assert unconfigured.allowed is False
    assert unconfigured.degraded is True


# ── Degraded budget vs genuine rate limiting ────────────────────────────────


@pytest.mark.parametrize("corrupt", [False, True])
def test_a_degraded_budget_is_unavailable_not_a_rate_limit(
    monkeypatch, corrupt: bool
) -> None:
    recorder = Recorder()
    service = recorder.service(_settings())

    async def degraded(*_args, **_kwargs):
        return BudgetDecision(
            allowed=False, retry_after_ms=1_000, degraded=True, corrupt=corrupt
        )

    monkeypatch.setattr("app.core.geocoding.reserve_slot", degraded)

    result = asyncio.run(service.search("Gandhipuram"))

    assert result["unavailable"] is True
    assert result["degraded"] is True
    assert "limited" not in result, "infrastructure failure is not a short wait"
    assert "corrupt" not in result, "never expose Redis internals to the customer"
    assert recorder.calls == [], "a degraded budget must not reach the provider"


def test_a_degraded_budget_keeps_reverse_lookups_unavailable(monkeypatch) -> None:
    recorder = Recorder()
    service = recorder.service(_settings())

    async def degraded(*_args, **_kwargs):
        return BudgetDecision(allowed=False, retry_after_ms=1_000, degraded=True)

    monkeypatch.setattr("app.core.geocoding.reserve_slot", degraded)

    result = asyncio.run(service.reverse(11.0168, 76.9558))

    assert result["unavailable"] is True
    assert "limited" not in result
    assert recorder.calls == []


class _FakeGeocoding:
    def __init__(self, result: dict) -> None:
        self._result = result

    async def search(self, _query: str) -> dict:
        return self._result

    async def reverse(self, _lat: float, _lon: float) -> dict:
        return self._result


def test_the_route_answers_an_unavailable_budget_with_503(monkeypatch) -> None:
    monkeypatch.setattr(
        geocode_route,
        "get_geocoding_service",
        lambda: _FakeGeocoding({"results": [], "unavailable": True, "degraded": True}),
    )
    response = Response()

    body = asyncio.run(geocode_route.geocode(response=response, q="x", lat=None, lon=None))

    assert response.status_code == 503
    assert body["unavailable"] is True
    headers = {key.lower(): value for key, value in response.headers.items()}
    assert headers["cache-control"] == "no-store"
    assert "retry-after" not in headers, "an outage is not a timed rate limit"


def test_the_route_keeps_a_genuine_rate_limit_as_429(monkeypatch) -> None:
    monkeypatch.setattr(
        geocode_route,
        "get_geocoding_service",
        lambda: _FakeGeocoding({"results": [], "limited": True, "retryAfterMs": 1_800}),
    )
    response = Response()

    body = asyncio.run(geocode_route.geocode(response=response, q="x", lat=None, lon=None))

    assert response.status_code == 429
    assert body["limited"] is True
    headers = {key.lower(): value for key, value in response.headers.items()}
    assert headers["retry-after"] == "2"
    assert headers["cache-control"] == "no-store"


def test_the_route_returns_a_normal_answer_with_private_cache(monkeypatch) -> None:
    monkeypatch.setattr(
        geocode_route,
        "get_geocoding_service",
        lambda: _FakeGeocoding({"results": [{"label": "Gandhipuram", "lat": 11.0, "lon": 76.9}]}),
    )
    response = Response()

    body = asyncio.run(geocode_route.geocode(response=response, q="x", lat=None, lon=None))

    assert response.status_code == 200
    assert body["results"][0]["label"] == "Gandhipuram"
    headers = {key.lower(): value for key, value in response.headers.items()}
    assert headers["cache-control"] == "private, max-age=60"
