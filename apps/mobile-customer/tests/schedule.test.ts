import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { SCHEDULE_CHOICES, scheduledAtFor } from "../src/lib/schedule.ts";

// A fixed local instant: 2026-12-05 10:30:00 in the device time zone.
const NOW = new Date(2026, 11, 5, 10, 30, 0, 0);

describe("booking schedule presets", () => {
  it("offers exactly three honest choices", () => {
    assert.deepEqual(SCHEDULE_CHOICES, ["now", "in2h", "tomorrow"]);
  });

  it("sends null for 'as soon as possible'", () => {
    assert.equal(scheduledAtFor("now", NOW), null);
  });

  it("adds two hours for the in-2h preset", () => {
    const value = scheduledAtFor("in2h", NOW);
    assert.equal(value, new Date(2026, 11, 5, 12, 30, 0, 0).toISOString());
  });

  it("schedules tomorrow at 09:00 local time", () => {
    const value = scheduledAtFor("tomorrow", NOW);
    assert.ok(value);
    const parsed = new Date(value);
    assert.equal(parsed.getFullYear(), 2026);
    assert.equal(parsed.getMonth(), 11);
    assert.equal(parsed.getDate(), 6);
    assert.equal(parsed.getHours(), 9);
    assert.equal(parsed.getMinutes(), 0);
  });

  it("does not mutate the supplied clock", () => {
    const frozen = new Date(NOW.getTime());
    scheduledAtFor("in2h", frozen);
    scheduledAtFor("tomorrow", frozen);
    assert.equal(frozen.getTime(), NOW.getTime());
  });
});
