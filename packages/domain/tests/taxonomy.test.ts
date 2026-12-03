import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  allServices,
  bookingStatusLabel,
  estimateForIssue,
  fuelTypeLabel,
  getService,
  issueTags,
  issueTagToExpertise,
  providerKindLabel,
  taxonomy,
  transmissionLabel,
  urgencyLabel,
} from "../src/taxonomy.ts";

/** The V1 issue→expertise contract, preserved verbatim in V2. */
const V1_EXPECTED: Record<string, string | null> = {
  flat_tire: "tires",
  engine_failure: "engine",
  battery_dead: "battery",
  overheating: "engine",
  brake_issue: "brakes",
  oil_leak: "oil",
  electrical: "electrical",
  ac_not_working: "ac",
  transmission: "transmission",
  starting_issue: "engine",
  noise: "diagnostics",
  other: null,
};

describe("taxonomy integrity", () => {
  it("preserves the V1 issue taxonomy and mapping", () => {
    assert.equal(issueTags.length, 12);
    assert.deepEqual(Object.keys(V1_EXPECTED).sort(), issueTags.map((t) => t.id).sort());
    for (const [tag, expertise] of Object.entries(V1_EXPECTED)) {
      assert.equal(issueTagToExpertise(tag), expertise, `${tag} mapping drifted`);
    }
  });

  it("normalises unknown issue tags to null (unfiltered dispatch)", () => {
    for (const value of ["", "bogus", null, undefined]) {
      assert.equal(issueTagToExpertise(value as string | null | undefined), null);
    }
  });

  it("has a valid expertise target for every non-null mapping", () => {
    const expertiseIds = new Set(taxonomy.expertise.map((e) => e.id));
    for (const tag of issueTags) {
      if (tag.expertise !== null) {
        assert.ok(expertiseIds.has(tag.expertise), `${tag.id} -> ${tag.expertise}`);
      }
    }
  });

  it("has a valid expertise target for every service", () => {
    const expertiseIds = new Set(taxonomy.expertise.map((e) => e.id));
    for (const service of allServices()) {
      if (service.expertise !== null) {
        assert.ok(expertiseIds.has(service.expertise), `${service.id} -> ${service.expertise}`);
      }
    }
  });

  it("defines every service exactly once", () => {
    const ids = allServices().map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(getService("oil_change"));
    assert.equal(getService("nope"), null);
  });

  it("has non-empty English and Tamil labels everywhere", () => {
    const labelled = [
      ...taxonomy.issue_tags,
      ...taxonomy.expertise,
      ...taxonomy.service_categories,
      ...taxonomy.provider_kinds,
      ...taxonomy.booking_statuses,
      ...allServices(),
    ];
    for (const item of labelled) {
      assert.ok(item.label.en.trim().length > 0);
      assert.ok(item.label.ta.trim().length > 0, `${item.id} missing Tamil label`);
    }
  });

  it("keeps estimate bands ordered and positive", () => {
    for (const tag of issueTags) {
      assert.ok(Number.isInteger(tag.estimate_paise.min));
      assert.ok(Number.isInteger(tag.estimate_paise.max));
      assert.ok(tag.estimate_paise.min > 0);
      assert.ok(tag.estimate_paise.max >= tag.estimate_paise.min);
    }
    assert.deepEqual(estimateForIssue("flat_tire"), { min: 20000, max: 80000 });
    assert.deepEqual(estimateForIssue("unknown"), { min: 50000, max: 500000 });
  });

  it("exposes localised status labels", () => {
    assert.equal(bookingStatusLabel("assigned", "en"), "Provider assigned");
    assert.equal(bookingStatusLabel("assigned", "ta"), "சேவை வழங்குநர் ஒதுக்கப்பட்டார்");
    assert.equal(providerKindLabel("virtual_garage", "en"), "Virtual Garage");
    assert.equal(providerKindLabel("virtual_garage", "ta"), "மெய்நிகர் கேரேஜ்");
  });

  it("localises vehicle fuel and transmission values", () => {
    assert.equal(fuelTypeLabel("petrol", "en"), "Petrol");
    assert.equal(fuelTypeLabel("petrol", "ta"), "பெட்ரோல்");
    assert.equal(fuelTypeLabel(null, "en"), "");
    assert.equal(transmissionLabel("automatic", "en"), "Automatic");
    assert.equal(transmissionLabel("automatic", "ta"), "தானியங்கி");
    assert.equal(transmissionLabel(undefined, "en"), "");
  });

  it("localises urgency labels used on issue cards", () => {
    assert.equal(urgencyLabel("high", "en"), "High urgency");
    assert.equal(urgencyLabel("high", "ta"), "அதிக அவசரம்");
    assert.equal(urgencyLabel("unknown", "en"), "unknown");
  });
});
