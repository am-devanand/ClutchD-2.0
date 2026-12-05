/**
 * Place search: typing is local, searching is explicit.
 *
 * Nominatim forbids autocomplete, so "a keystroke produced no request" is a
 * product requirement rather than a performance nicety. The pure functions
 * below decide when a remote request may happen at all.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderMatch } from "@clutchd/contracts";
import {
  MIN_REMOTE_QUERY,
  interpretSearchResponse,
  matchLocalProviders,
  shouldQueryRemote,
} from "../src/lib/place-search.ts";

const provider = (name: string, lat = 11.0168, lon = 76.9558): ProviderMatch =>
  ({
    provider_id: "00000000-0000-4000-8000-000000000001",
    display_name: name,
    base_lat: lat,
    base_lon: lon,
    distance_km: 1.2,
    rating: 4.8,
    jobs_completed: 40,
    kinds: ["physical_garage"],
    open_now: true,
  }) as unknown as ProviderMatch;

const providers = [
  provider("Kovai Motor Works"),
  provider("RS Puram Auto Care"),
  provider("Gandhipuram Tyre Point"),
];

test("typing filters providers already on the device", () => {
  const hits = matchLocalProviders("kovai", providers);
  assert.deepEqual(
    hits.map((hit) => hit.label),
    ["Kovai Motor Works"],
  );
  assert.equal(hits[0].source, "provider");
});

test("local matching is case-insensitive and capped", () => {
  assert.equal(matchLocalProviders("AUTO", providers).length, 1);
  assert.ok(matchLocalProviders("p", providers).length <= 4);
});

test("a single keystroke never qualifies for a remote request", () => {
  assert.equal(MIN_REMOTE_QUERY, 2);
  assert.equal(shouldQueryRemote("g", "", { limited: false, retryAfterSeconds: 0 }), false);
  assert.equal(shouldQueryRemote("  g  ", "", { limited: false, retryAfterSeconds: 0 }), false);
});

test("a submitted query does qualify", () => {
  assert.equal(
    shouldQueryRemote("Gandhipuram", "", { limited: false, retryAfterSeconds: 0 }),
    true,
  );
});

test("re-submitting the same query is not a new upstream request", () => {
  assert.equal(
    shouldQueryRemote("Gandhipuram", "gandhipuram", { limited: false, retryAfterSeconds: 0 }),
    false,
  );
});

test("a limited answer suppresses the immediate retry", () => {
  assert.equal(
    shouldQueryRemote("R.S. Puram", "", { limited: true, retryAfterSeconds: 3 }),
    false,
  );
  assert.equal(
    shouldQueryRemote("R.S. Puram", "", { limited: true, retryAfterSeconds: 0 }),
    true,
  );
});

test("results merge local providers ahead of remote places", () => {
  const local = matchLocalProviders("kovai", providers);
  const outcome = interpretSearchResponse(
    { results: [{ display_name: "Kovai, Tamil Nadu", lat: "11.0", lon: "76.9" }] },
    local,
  );

  assert.equal(outcome.status, "results");
  assert.equal(outcome.places[0].source, "provider");
  assert.equal(outcome.places[1].source, "place");
});

test("an empty upstream answer is 'nothing found', not 'unavailable'", () => {
  const outcome = interpretSearchResponse({ results: [] }, []);
  assert.equal(outcome.status, "empty");
});

test("a rate-limited answer is its own state with a wait", () => {
  const outcome = interpretSearchResponse({ limited: true, retryAfterMs: 2_400 }, []);
  assert.equal(outcome.status, "limited");
  assert.equal(outcome.retryAfterSeconds, 3);
  assert.deepEqual(outcome.places, []);
});

test("a degraded or unconfigured geocoder keeps the local matches", () => {
  const local = matchLocalProviders("kovai", providers);
  for (const payload of [
    { degraded: true },
    { notConfigured: true },
    { unavailable: true },
    { unavailable: true, degraded: true },
    { degraded: true, notConfigured: true },
  ]) {
    const outcome = interpretSearchResponse(payload, local);
    assert.equal(outcome.status, "degraded");
    assert.deepEqual(outcome.places, local);
  }
});

test("an unavailable budget is never reported as a short rate-limit wait", () => {
  const outcome = interpretSearchResponse({ unavailable: true, retryAfterMs: 0 }, []);
  assert.equal(outcome.status, "degraded");
  assert.equal(outcome.retryAfterSeconds, 0);
  assert.notEqual(outcome.status, "limited");
});

test("a too-short answer returns the box to idle instead of claiming emptiness", () => {
  const outcome = interpretSearchResponse({ results: [], tooShort: true }, []);
  assert.equal(outcome.status, "idle");
});

test("rows without usable coordinates are dropped, never rendered as NaN", () => {
  const outcome = interpretSearchResponse(
    {
      results: [
        { display_name: "No coordinates" },
        { display_name: "Bad coordinates", lat: "abc", lon: "76.9" },
        { display_name: "Fine", lat: "11.01", lon: "76.95" },
      ],
    },
    [],
  );
  assert.deepEqual(
    outcome.places.map((place) => place.label),
    ["Fine"],
  );
});
