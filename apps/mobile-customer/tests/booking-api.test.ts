import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { ApiClient } from "@clutchd/mobile-core/api";

import {
  createBooking,
  fetchEstimate,
  newClientRequestId,
  reverseGeocode,
  searchPlaces,
  type CreateBookingInput,
} from "../src/lib/booking-api.ts";

interface Call {
  method: "get" | "post";
  path: string;
  options: Record<string, unknown>;
}

function fakeApi(): { api: ApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const api = {
    get: async (path: string, options: Record<string, unknown>) => {
      calls.push({ method: "get", path, options });
      return { results: [] } as unknown;
    },
    post: async (path: string, options: Record<string, unknown>) => {
      calls.push({ method: "post", path, options });
      return {} as unknown;
    },
  } as unknown as ApiClient;
  return { api, calls };
}

const INPUT: CreateBookingInput = {
  vehicle_id: "vehicle-1",
  issue_tag: "flat_tire",
  service_id: null,
  description: "Front left tyre",
  lat: 11.0168,
  lon: 76.9558,
  address: "RS Puram, Coimbatore",
  scheduled_at: null,
  client_request_id: "request-123",
};

describe("customer booking API", () => {
  it("creates a booking with only the ids and location a customer may submit", async () => {
    const { api, calls } = fakeApi();
    await createBooking(api, INPUT, new AbortController().signal);

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.method, "post");
    assert.equal(calls[0]!.path, "/api/v1/bookings");
    const body = calls[0]!.options.body as Record<string, unknown>;
    assert.equal(body.vehicle_id, "vehicle-1");
    assert.equal(body.client_request_id, "request-123");
    // No client-proposed money, state or provider may ever be sent.
    for (const forbidden of [
      "total_paise",
      "service_paise",
      "price",
      "status",
      "provider_id",
    ]) {
      assert.equal(forbidden in body, false, forbidden);
    }
  });

  it("requests an estimate at the dedicated endpoint", async () => {
    const { api, calls } = fakeApi();
    await fetchEstimate(api, { issue_tag: "flat_tire", lat: 11, lon: 76.9 });

    assert.equal(calls[0]!.method, "post");
    assert.equal(calls[0]!.path, "/api/v1/bookings/estimate");
    const body = calls[0]!.options.body as Record<string, unknown>;
    assert.equal(body.issue_tag, "flat_tire");
    assert.equal("total_paise" in body, false);
  });

  it("searches places with one explicit, trimmed query", async () => {
    const { api, calls } = fakeApi();
    await searchPlaces(api, "  RS Puram  ");

    assert.equal(calls[0]!.method, "get");
    assert.equal(calls[0]!.path, "/api/v1/geocode");
    assert.deepEqual(calls[0]!.options.query, { q: "RS Puram" });
  });

  it("reverse-geocodes a confirmed pin", async () => {
    const { api, calls } = fakeApi();
    await reverseGeocode(api, 11.0168, 76.9558);

    assert.equal(calls[0]!.path, "/api/v1/geocode");
    assert.deepEqual(calls[0]!.options.query, { lat: 11.0168, lon: 76.9558 });
  });

  it("generates distinct, non-secret request ids", () => {
    const ids = new Set(Array.from({ length: 25 }, () => newClientRequestId()));
    assert.equal(ids.size, 25);
    for (const id of ids) {
      assert.ok(id.length >= 8 && id.length <= 64, id);
    }
  });
});
