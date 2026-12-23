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
  expertiseForUpdate,
  isKnownExpertise,
  isKnownService,
  parseVehicleCapacity,
  unknownExpertiseIds,
  unknownServiceIds,
  vgFormValues,
} from "../src/lib/capabilities.ts";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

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

  it("keeps declared expertise when services are edited", () => {
    // "engine" was declared without a service that implies it; an edit must
    // not drop it, while the newly selected services add their expertise.
    assert.deepEqual(expertiseForUpdate(["engine"], ["brake_repair"]), [
      "brakes",
      "engine",
    ]);
    // Already-present expertise is de-duplicated.
    assert.deepEqual(expertiseForUpdate(["tires"], ["flat_tyre_help"]), [
      "tires",
    ]);
    assert.deepEqual(expertiseForUpdate([], []), []);
  });

  it("derives nothing from an empty or unmapped selection", () => {
    assert.deepEqual(expertiseForServices([]), []);
    // "towing" is canonical but maps to no expertise.
    assert.deepEqual(expertiseForServices(["towing"]), []);
    assert.deepEqual(expertiseForServices(["not_a_service"]), []);
  });

  it("parses vehicle capacity as a non-negative whole number", () => {
    assert.deepEqual(parseVehicleCapacity("14"), { ok: true, value: 14 });
    assert.deepEqual(parseVehicleCapacity(" 0 "), { ok: true, value: 0 });
    assert.deepEqual(parseVehicleCapacity(""), { ok: true, value: 0 });
    assert.deepEqual(parseVehicleCapacity("-1"), { ok: false });
    assert.deepEqual(parseVehicleCapacity("2.5"), { ok: false });
    assert.deepEqual(parseVehicleCapacity("fourteen"), { ok: false });
  });

  it("reads Virtual Garage form values defensively from server data", () => {
    assert.deepEqual(
      vgFormValues({
        virtual_garage_details: {
          storage_capacity: 14,
          access_hours: "06:00-22:00",
          pickup_available: true,
        },
      }),
      { capacityText: "14", accessHours: "06:00-22:00", pickupAvailable: true },
    );
    const fallback = { capacityText: "0", accessHours: "", pickupAvailable: false };
    assert.deepEqual(vgFormValues({ virtual_garage_details: null }), fallback);
    assert.deepEqual(vgFormValues(null), fallback);
    assert.deepEqual(vgFormValues(undefined), fallback);
    // Malformed server values fall back instead of crashing the form.
    assert.deepEqual(
      vgFormValues({
        virtual_garage_details: {
          storage_capacity: "many" as never,
          access_hours: 42 as never,
          pickup_available: "yes" as never,
        },
      }),
      fallback,
    );
    assert.deepEqual(
      vgFormValues({
        virtual_garage_details: {
          storage_capacity: -3,
          access_hours: null,
          pickup_available: false,
        },
      }),
      fallback,
    );
  });

  it("keeps English and Tamil locale keys identical", () => {
    assert.deepEqual(Object.keys(ta).sort(), Object.keys(en).sort());
    for (const key of [
      "capability.virtualGarageTitle",
      "capability.storageCapacity",
      "capability.accessHours",
      "capability.pickupAvailable",
      "capability.capacityInvalid",
      "capability.accessHoursTooLong",
      "account.editProfile",
    ] as const) {
      assert.ok(key in en, key);
      assert.ok(key in ta, key);
      assert.ok(ta[key].length > 0, key);
    }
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
