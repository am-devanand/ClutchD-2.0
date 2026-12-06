import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { ApiClient } from "@clutchd/mobile-core/api";

import {
  acceptOffer,
  createProvider,
  declineOffer,
  fetchKyc,
  fetchMyProviders,
  fetchOffers,
  fetchProviderJobs,
  submitKyc,
  updateAvailability,
  updateJobStatus,
} from "../src/lib/providers-api.ts";

interface Call {
  method: string;
  path: string;
  options: Record<string, unknown>;
}

function fakeClient(result: unknown = {}) {
  const calls: Call[] = [];
  const record =
    (method: string) => async (path: string, options: Record<string, unknown> = {}) => {
      calls.push({ method, path, options });
      return result;
    };
  const client = {
    get: record("GET"),
    post: record("POST"),
    patch: record("PATCH"),
  } as unknown as ApiClient;
  return { client, calls };
}

describe("provider API client", () => {
  it("loads the signed-in user's provider profiles", async () => {
    const { client, calls } = fakeClient([]);
    await fetchMyProviders(client);
    assert.equal(calls[0]!.method, "GET");
    assert.equal(calls[0]!.path, "/api/v1/providers/me");
  });

  it("creates a provider profile with the documented body", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await createProvider(client, {
      kind: "virtual_garage",
      displayName: "  Sri Balaji Auto Care ",
      lat: 11.0168,
      lon: 76.9558,
      city: " Coimbatore ",
      phone: " +919999999999 ",
      description: "  Trusted garage ",
      addressLine: "  Gandhipuram ",
    });

    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.path, "/api/v1/providers");
    assert.deepEqual(calls[0]!.options.body, {
      kind: "virtual_garage",
      display_name: "Sri Balaji Auto Care",
      lat: 11.0168,
      lon: 76.9558,
      city: "Coimbatore",
      phone: "+919999999999",
      description: "Trusted garage",
      address_line: "Gandhipuram",
    });
  });

  it("patches availability for one provider", async () => {
    const { client, calls } = fakeClient({});
    await updateAvailability(client, "p1", false);
    assert.equal(calls[0]!.method, "PATCH");
    assert.equal(calls[0]!.path, "/api/v1/providers/p1");
    assert.deepEqual(calls[0]!.options.body, { available: false });
  });

  it("lists offers and accepts or declines by id", async () => {
    const { client, calls } = fakeClient({});
    await fetchOffers(client);
    await acceptOffer(client, "o1");
    await declineOffer(client, "o2");

    assert.equal(calls[0]!.path, "/api/v1/offers/mine");
    assert.equal(calls[1]!.method, "POST");
    assert.equal(calls[1]!.path, "/api/v1/offers/o1/accept");
    assert.equal(calls[2]!.path, "/api/v1/offers/o2/decline");
  });

  it("loads provider jobs with the provider role", async () => {
    const { client, calls } = fakeClient([]);
    await fetchProviderJobs(client);
    assert.equal(calls[0]!.path, "/api/v1/bookings");
    assert.deepEqual(calls[0]!.options.query, {
      as_role: "provider",
      limit: 50,
    });
  });

  it("posts job status transitions", async () => {
    const { client, calls } = fakeClient({});
    await updateJobStatus(client, "b1", "en_route");
    assert.equal(calls[0]!.path, "/api/v1/bookings/b1/status");
    assert.deepEqual(calls[0]!.options.body, { status: "en_route" });
  });

  it("submits an identifier-only KYC record", async () => {
    const { client, calls } = fakeClient({ id: "k1", status: "pending" });
    await fetchKyc(client, "p1");
    await submitKyc(client, "p1", "aadhaar", " XXXX-XXXX-1234 ");

    assert.equal(calls[0]!.path, "/api/v1/providers/p1/kyc");
    assert.equal(calls[1]!.method, "POST");
    assert.equal(calls[1]!.path, "/api/v1/providers/p1/kyc");
    assert.deepEqual(calls[1]!.options.body, {
      document_type: "aadhaar",
      identifier_masked: "XXXX-XXXX-1234",
    });
  });

  it("never sends an unmasked identifier when the field is blank", async () => {
    const { client, calls } = fakeClient({ id: "k1", status: "pending" });
    await submitKyc(client, "p1", "aadhaar", "   ");
    assert.deepEqual(calls[0]!.options.body, {
      document_type: "aadhaar",
      identifier_masked: null,
    });
  });
});
