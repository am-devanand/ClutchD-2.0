import assert from "node:assert/strict";
import test from "node:test";
import {
  isPastDateTime,
  parseCoordinate,
  parseIntInRange,
  parseOdometer,
  parseVehicleYear,
  passwordProblem,
  safeNextPath,
} from "../src/lib/validation.ts";

test("parseCoordinate rejects blanks instead of turning them into zero", () => {
  assert.equal(parseCoordinate("", "lat"), null);
  assert.equal(parseCoordinate("   ", "lon"), null);
  assert.equal(parseCoordinate("not-a-number", "lat"), null);
});

test("parseCoordinate enforces latitude and longitude ranges", () => {
  assert.equal(parseCoordinate("11.0168", "lat"), 11.0168);
  assert.equal(parseCoordinate("-90", "lat"), -90);
  assert.equal(parseCoordinate("90.1", "lat"), null);
  assert.equal(parseCoordinate("76.9558", "lon"), 76.9558);
  assert.equal(parseCoordinate("180", "lon"), 180);
  assert.equal(parseCoordinate("-180.1", "lon"), null);
});

test("parseIntInRange treats blanks as absent and rejects fractions", () => {
  assert.deepEqual(parseIntInRange("", 0, 10), { ok: true, value: null });
  assert.deepEqual(parseIntInRange("4", 0, 10), { ok: true, value: 4 });
  assert.deepEqual(parseIntInRange("4.5", 0, 10), { ok: false, value: null });
  assert.deepEqual(parseIntInRange("-1", 0, 10), { ok: false, value: null });
  assert.deepEqual(parseIntInRange("11", 0, 10), { ok: false, value: null });
});

test("vehicle year and odometer use API-compatible bounds", () => {
  assert.deepEqual(parseVehicleYear("2021"), { ok: true, value: 2021 });
  assert.deepEqual(parseVehicleYear("1949"), { ok: false, value: null });
  assert.deepEqual(parseVehicleYear("2101"), { ok: false, value: null });
  assert.deepEqual(parseOdometer("41250"), { ok: true, value: 41250 });
  assert.deepEqual(parseOdometer("-5"), { ok: false, value: null });
});

test("safeNextPath only allows internal paths", () => {
  assert.equal(safeNextPath("/book?issue=brakes"), "/book?issue=brakes");
  assert.equal(safeNextPath(null), "/dashboard");
  assert.equal(safeNextPath("https://evil.example"), "/dashboard");
  assert.equal(safeNextPath("//evil.example"), "/dashboard");
  assert.equal(safeNextPath("/\\evil.example"), "/dashboard");
  assert.equal(safeNextPath("relative"), "/dashboard");
});

test("isPastDateTime ignores blank values and detects the past", () => {
  const now = new Date("2026-06-01T10:00:00Z").getTime();
  assert.equal(isPastDateTime("", now), false);
  assert.equal(isPastDateTime("2026-06-01T09:00:00Z", now), true);
  assert.equal(isPastDateTime("2026-06-01T11:00:00Z", now), false);
  assert.equal(isPastDateTime("garbage", now), false);
});

test("passwordProblem mirrors the server policy in order", () => {
  assert.equal(passwordProblem("Short1aa"), "length");
  assert.equal(passwordProblem("ALLUPPERCASE1"), "lower");
  assert.equal(passwordProblem("alllowercase1"), "upper");
  assert.equal(passwordProblem("NoDigitsHere"), "digit");
  assert.equal(passwordProblem("GoodPassw0rd"), null);
});
