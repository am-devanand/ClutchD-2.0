import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  bookingReference,
  formatDate,
  formatDistance,
  formatPaise,
  formatTime,
  initials,
} from "../src/lib/format.ts";

describe("customer display helpers", () => {
  it("formats dates deterministically in both locales", () => {
    assert.equal(formatDate("2026-12-05T10:00:00Z", "en"), "5 Dec 2026");
    assert.equal(formatDate("2026-12-05T10:00:00Z", "ta"), "5 டிசம்பர் 2026");
    assert.equal(formatDate("not-a-date", "en"), "");
  });

  it("formats times in both locales", () => {
    const morning = new Date(2026, 11, 5, 9, 5).toISOString();
    const evening = new Date(2026, 11, 5, 21, 30).toISOString();
    assert.equal(formatTime(morning, "en"), "9:05 am");
    assert.equal(formatTime(evening, "en"), "9:30 pm");
    assert.equal(formatTime(morning, "ta"), "9:05 மு.ப");
    assert.equal(formatTime(evening, "ta"), "9:30 பி.ப");
  });

  it("formats integer paise at the UI edge", () => {
    assert.ok(formatPaise(123400).includes("1,234"));
    assert.throws(() => formatPaise(12.5), TypeError);
  });

  it("formats distances without pretending precision", () => {
    assert.equal(formatDistance(450), "450 m");
    assert.equal(formatDistance(2450), "2.5 km");
    assert.equal(formatDistance(-1), "—");
    assert.equal(formatDistance(Number.NaN), "—");
  });

  it("builds a short booking reference", () => {
    assert.equal(
      bookingReference("a1b2c3d4-0000-0000-0000-000000000000"),
      "A1B2C3D4",
    );
  });

  it("derives initials for the profile avatar", () => {
    assert.equal(initials("Asha Ramesh"), "AR");
    assert.equal(initials("Asha"), "A");
    assert.equal(initials("  "), "?");
  });
});
