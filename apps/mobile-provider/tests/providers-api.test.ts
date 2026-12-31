import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { ApiClient } from "@clutchd/mobile-core/api";

import {
  acceptOffer,
  createProvider,
  declineOffer,
  fetchBooking,
  fetchBookingOrNull,
  fetchKyc,
  fetchMyProviders,
  fetchOffers,
  fetchProviderJobs,
  finalizeInvoice,
  submitKyc,
  updateAvailability,
  updateCapabilities,
  updateJobStatus,
  updateProviderProfile,
  uploadKycDocument,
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
      expertise: ["tires", "engine"],
      services: ["flat_tyre_help", "general_service"],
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
      expertise: ["engine", "tires"],
      services: ["flat_tyre_help", "general_service"],
      storage_capacity: 0,
      access_hours: null,
      pickup_available: false,
    });
  });

  it("sends de-duplicated, sorted capability ids", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await createProvider(client, {
      kind: "mechanic",
      displayName: "Kumar",
      lat: 11.0168,
      lon: 76.9558,
      city: "Coimbatore",
      expertise: ["tires", "tires"],
      services: ["tyre_rotation", "flat_tyre_help", "flat_tyre_help"],
    });

    const body = calls[0]!.options.body as Record<string, unknown>;
    assert.deepEqual(body.expertise, ["tires"]);
    assert.deepEqual(body.services, ["flat_tyre_help", "tyre_rotation"]);
  });

  it("updates capabilities through the owner-only provider patch", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await updateCapabilities(client, "p1", {
      services: ["brake_repair", "flat_tyre_help"],
      expertise: ["brakes", "tires"],
    });

    assert.equal(calls[0]!.method, "PATCH");
    assert.equal(calls[0]!.path, "/api/v1/providers/p1");
    assert.deepEqual(calls[0]!.options.body, {
      services: ["brake_repair", "flat_tyre_help"],
      expertise: ["brakes", "tires"],
    });
  });

  it("updates services without sending derived expertise when omitted", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await updateCapabilities(client, "p1", { services: ["brake_repair"] });

    assert.deepEqual(calls[0]!.options.body, { services: ["brake_repair"] });
  });

  it("includes Virtual Garage fields when creating a virtual garage", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await createProvider(client, {
      kind: "virtual_garage",
      displayName: "SafePark",
      lat: 11.0168,
      lon: 76.9558,
      city: "Coimbatore",
      expertise: [],
      services: ["general_service"],
      storageCapacity: 14,
      accessHours: " 06:00-22:00 ",
      pickupAvailable: true,
    });
    const body = calls[0]!.options.body as Record<string, unknown>;
    assert.equal(body.storage_capacity, 14);
    assert.equal(body.access_hours, "06:00-22:00");
    assert.equal(body.pickup_available, true);
  });

  it("never sends Virtual Garage fields for other kinds on create", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await createProvider(client, {
      kind: "mechanic",
      displayName: "Kumar",
      lat: 11.0168,
      lon: 76.9558,
      city: "Coimbatore",
      expertise: [],
      services: ["brake_repair"],
      storageCapacity: 9,
      accessHours: "always",
      pickupAvailable: true,
    });
    const body = calls[0]!.options.body as Record<string, unknown>;
    assert.equal("storage_capacity" in body, false);
    assert.equal("access_hours" in body, false);
    assert.equal("pickup_available" in body, false);
  });

  it("patches a partial profile with only the intended fields", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await updateProviderProfile(client, "p1", {
      displayName: " SafePark 24x7 ",
      accessHours: "05:00-23:00",
      pickupAvailable: false,
    });
    assert.equal(calls[0]!.method, "PATCH");
    assert.equal(calls[0]!.path, "/api/v1/providers/p1");
    // No lat/lon, services or capacity: untouched server-side.
    assert.deepEqual(calls[0]!.options.body, {
      display_name: "SafePark 24x7",
      access_hours: "05:00-23:00",
      pickup_available: false,
    });
  });

  it("sends coordinates only when the caller changed them", async () => {
    const { client, calls } = fakeClient({ id: "p1" });
    await updateProviderProfile(client, "p1", { lat: 9.9252, lon: 78.1198 });
    assert.deepEqual(calls[0]!.options.body, { lat: 9.9252, lon: 78.1198 });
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
    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.path, "/api/v1/bookings/b1/status");
    assert.deepEqual(calls[0]!.options.body, { status: "en_route" });
  });

  it("loads one booking for the detail screen", async () => {
    const { client, calls } = fakeClient({ id: "b1" });
    await fetchBooking(client, "b1");
    assert.equal(calls[0]!.method, "GET");
    assert.equal(calls[0]!.path, "/api/v1/bookings/b1");
  });

  it("does not request the collection route for a missing booking id", async () => {
    const { client, calls } = fakeClient({});

    assert.equal(await fetchBookingOrNull(client, undefined), null);
    assert.equal(await fetchBookingOrNull(client, ""), null);
    assert.equal(await fetchBookingOrNull(client, null), null);
    assert.equal(calls.length, 0);

    const result = { id: "b1" };
    const detail = fakeClient(result);
    assert.deepEqual(await fetchBookingOrNull(detail.client, "b1"), result);
    assert.equal(detail.calls[0]!.method, "GET");
    assert.equal(detail.calls[0]!.path, "/api/v1/bookings/b1");
  });

  it("finalizes with service_paise as the only money field", async () => {
    const quote = {
      booking_id: "b1",
      currency: "INR",
      service_paise: 250_000,
      distance_km: 4.2,
      distance_rate_paise_per_km: 1_000,
      distance_fee_paise: 4_200,
      convenience_fee_paise: 2_900,
      cancellation_fee_paise: 0,
      subtotal_paise: 257_100,
      gst_rate_bp: 1_800,
      gst_paise: 46_278,
      total_paise: 303_378,
    };
    const { client, calls } = fakeClient(quote);

    const result = await finalizeInvoice(client, "b1", 250_000);

    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.path, "/api/v1/bookings/b1/finalize");
    assert.deepEqual(calls[0]!.options.body, { service_paise: 250_000 });
    // No client-derived totals are ever included in the request.
    const body = calls[0]!.options.body as Record<string, unknown>;
    for (const forbidden of [
      "total_paise",
      "subtotal_paise",
      "distance_fee_paise",
      "convenience_fee_paise",
      "cancellation_fee_paise",
      "gst_paise",
      "gst_rate_bp",
    ]) {
      assert.equal(forbidden in body, false, forbidden);
    }
    assert.deepEqual(result, quote);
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

  it("uploads KYC evidence as FormData with optional Idempotency-Key", async () => {
    const { client, calls } = fakeClient({
      id: "k2",
      document_type: "gst",
      status: "pending",
      upload_status: "completed",
      scan_status: "pending",
    });

    await uploadKycDocument(client, "p1", {
      documentType: "gst",
      identifierMasked: " 33ABCDE1234F1Z5 ",
      file: {
        uri: "file:///tmp/gst.pdf",
        name: "gst.pdf",
        mimeType: "application/pdf",
      },
      idempotencyKey: "kyc-upload-1",
    });

    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.path, "/api/v1/providers/p1/kyc/upload");
    assert.ok(calls[0]!.options.body instanceof FormData);
    const form = calls[0]!.options.body as FormData;
    assert.equal(form.get("document_type"), "gst");
    assert.equal(form.get("identifier_masked"), "33ABCDE1234F1Z5");
    assert.deepEqual(calls[0]!.options.headers, {
      "Idempotency-Key": "kyc-upload-1",
    });
  });
});
