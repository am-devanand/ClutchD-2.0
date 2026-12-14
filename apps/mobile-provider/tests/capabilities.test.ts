import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  allServices,
  expertiseOptions,
  getService,
  labelFor,
  serviceCategories,
} from "@clutchd/domain";

import {
  capabilityOptions,
  expertiseForServices,
  isKnownExpertise,
  isKnownService,
  unknownExpertiseIds,
  unknownServiceIds,
} from "../src/lib/capabilities.ts";

describe("provider capability selection", () => {
  it("offers only canonical services from the shared taxonomy", () => {
    const canonical = new Set(allServices().map((service) => service.id));
    assert.ok(canonical.size > 0);

    for (const category of serviceCategories) {
      for (const service of category.services) {
        assert.ok(canonical.has(service.id), service.id);
        assert.ok(labelFor(service, "en").length > 0, service.id);
        assert.ok(labelFor(service, "ta").length > 0, service.id);
      }
    }
  });

  it("keeps the existing provider kind choices", () => {
    assert.deepEqual(
      capabilityOptions.map((option) => option.kind),
      ["virtual_garage", "mechanic", "physical_garage"],
    );
  });

  it("derives expertise from selected services through the taxonomy", () => {
    assert.deepEqual(expertiseForServices(["brake_repair"]), ["brakes"]);
    assert.deepEqual(expertiseForServices(["flat_tyre_help"]), ["tires"]);
    // Two services sharing one expertise are de-duplicated and sorted.
    assert.deepEqual(
      expertiseForServices(["flat_tyre_help", "tyre_rotation"]),
      ["tires"],
    );
    assert.deepEqual(
      expertiseForServices(["general_service", "flat_tyre_help"]),
      ["engine", "tires"],
    );
  });

  it("derives nothing from an empty or unmapped selection", () => {
    assert.deepEqual(expertiseForServices([]), []);
    // "towing" is canonical but maps to no expertise.
    assert.deepEqual(expertiseForServices(["towing"]), []);
    assert.deepEqual(expertiseForServices(["not_a_service"]), []);
  });

  it("detects unknown taxonomy ids", () => {
    assert.equal(isKnownService("brake_repair"), true);
    assert.equal(isKnownService("not_a_service"), false);
    assert.deepEqual(unknownServiceIds(["brake_repair", "not_a_service"]), [
      "not_a_service",
    ]);

    const expertiseId = expertiseOptions[0]!.id;
    const service = getService("brake_repair");
    assert.ok(service?.expertise);
    assert.equal(isKnownExpertise(service.expertise), true);
    assert.equal(isKnownExpertise("not_an_expertise"), false);
    assert.deepEqual(unknownExpertiseIds([expertiseId, "nope"]), ["nope"]);
  });
});
