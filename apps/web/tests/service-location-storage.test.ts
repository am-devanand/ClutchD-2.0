/**
 * The stored service point.
 *
 * The browser tests prove the behaviour end to end; these keep the two failure
 * modes a browser test would find expensive to stage — corrupted storage, and
 * the decision of what is worth remembering at all — pinned down cheaply.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeStoredLocation,
  encodeStoredLocation,
} from "../src/lib/service-location-storage.ts";
import type { ServiceLocation } from "../src/lib/service-location.ts";

const picked: ServiceLocation = {
  lat: 11.0174,
  lon: 76.9672,
  address: "Gandhipuram, Coimbatore",
  fromDevice: false,
  status: "resolved",
  source: "search",
};

test("a confirmed point round-trips exactly", () => {
  const stored = encodeStoredLocation(picked);
  assert.ok(stored);
  assert.deepEqual(decodeStoredLocation(stored), picked);
});

test("a resolving point is never remembered", () => {
  // Its address belongs to the *previous* pin, so storing it would persist a
  // mismatched pair across a reload.
  assert.equal(encodeStoredLocation({ ...picked, status: "resolving" }), null);
});

test("the default point is not stored, and a blank label is not either", () => {
  assert.equal(
    encodeStoredLocation({ ...picked, source: "default", address: "Coimbatore" }),
    null,
  );
  assert.equal(encodeStoredLocation({ ...picked, address: "   " }), null);
  assert.equal(encodeStoredLocation({ ...picked, address: null }), null);
});

test("a manual landmark survives with its own coordinates", () => {
  const manual: ServiceLocation = {
    ...picked,
    address: "Behind Gandhipuram bus stand",
    status: "manual",
    source: "manual",
  };
  const restored = decodeStoredLocation(encodeStoredLocation(manual));
  assert.equal(restored?.address, "Behind Gandhipuram bus stand");
  assert.equal(restored?.status, "manual");
  assert.equal(restored?.lat, manual.lat);
  assert.equal(restored?.lon, manual.lon);
});

test("corrupted storage is ignored rather than trusted", () => {
  const broken = [
    null,
    "",
    "not json",
    "null",
    "42",
    "[]",
    '{"lat":"11.0168","lon":"76.9558"}',
    '{"lat":null,"lon":76.9558}',
    '{"lat":11.0168}',
    '{"lat":11.0168,"lon":76.9558,"address":"x","status":"resolving"}',
    '{"lat":11.0168,"lon":76.9558,"address":"x","status":"invented"}',
    '{"lat":11.0168,"lon":76.9558,"address":"   ","status":"resolved"}',
    '{"lat":95,"lon":76.9558,"address":"x","status":"resolved"}',
    '{"lat":11.0168,"lon":200,"address":"x","status":"resolved"}',
    // A stored entry with no source is not something this build wrote.
    '{"lat":11.0168,"lon":76.9558,"address":"x","status":"manual"}',
  ];
  for (const raw of broken) {
    assert.equal(decodeStoredLocation(raw), null, `accepted ${String(raw)}`);
  }
});

test("an out-of-range coordinate is rejected even from valid JSON", () => {
  assert.equal(
    decodeStoredLocation(
      '{"lat":11.0168,"lon":76.9558,"address":"x","status":"manual","source":"manual"}',
    )?.status,
    "manual",
  );
  // JSON has no NaN literal, but a very large exponent is still finite JSON
  // that must not sail past the range check.
  assert.equal(
    decodeStoredLocation(
      '{"lat":1e400,"lon":76.9558,"address":"x","status":"manual","source":"manual"}',
    ),
    null,
  );
});

test("an unknown or missing source is rejected, not guessed", () => {
  // Guessing a source would turn an edited or older entry into a "confirmed"
  // one; the point may be real, but this build cannot vouch for it.
  assert.equal(
    decodeStoredLocation(
      '{"lat":11.0168,"lon":76.9558,"address":"x","status":"resolved","source":"legacy"}',
    ),
    null,
  );
  assert.equal(
    decodeStoredLocation('{"lat":11.0168,"lon":76.9558,"address":"x","status":"resolved"}'),
    null,
  );
  const restored = decodeStoredLocation(
    '{"lat":11.0168,"lon":76.9558,"address":"x","status":"resolved","source":"geocoder"}',
  );
  assert.equal(restored?.source, "geocoder");
  assert.equal(restored?.fromDevice, false);
});
