import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  COIMBATORE_CENTRE,
  DEFAULT_SERVICE_AREA,
  distanceMetres,
  isWithinServiceArea,
  parseServiceArea,
} from "../src/lib/service-area.ts";

describe("service area", () => {
  it("accepts the launch city and rejects Chennai", () => {
    assert.equal(isWithinServiceArea(COIMBATORE_CENTRE), true);
    assert.equal(isWithinServiceArea({ lat: 13.0827, lon: 80.2707 }), false);
  });

  it("treats the bounding box as inclusive", () => {
    const { minLat, maxLat, minLon, maxLon } = DEFAULT_SERVICE_AREA;
    assert.equal(isWithinServiceArea({ lat: minLat, lon: minLon }), true);
    assert.equal(isWithinServiceArea({ lat: maxLat, lon: maxLon }), true);
    assert.equal(isWithinServiceArea({ lat: minLat - 0.001, lon: minLon }), false);
    assert.equal(isWithinServiceArea({ lat: maxLat, lon: maxLon + 0.001 }), false);
  });

  it("rejects non-finite coordinates", () => {
    assert.equal(isWithinServiceArea({ lat: Number.NaN, lon: 76.9 }), false);
    assert.equal(
      isWithinServiceArea({ lat: 11, lon: Number.POSITIVE_INFINITY }),
      false,
    );
  });

  it("parses a well-formed server value", () => {
    assert.deepEqual(parseServiceArea("10.0,11.0,76.0,78.0"), {
      minLat: 10,
      maxLat: 11,
      minLon: 76,
      maxLon: 78,
    });
  });

  it("fails closed to the launch city on malformed input", () => {
    for (const raw of ["", "1,2,3", "a,b,c,d", "11,10,76,78", "10,11,78,76"]) {
      assert.deepEqual(parseServiceArea(raw), DEFAULT_SERVICE_AREA, raw);
    }
  });

  it("measures a realistic short distance", () => {
    const metres = distanceMetres(COIMBATORE_CENTRE, {
      lat: COIMBATORE_CENTRE.lat + 0.01,
      lon: COIMBATORE_CENTRE.lon,
    });
    // 0.01° latitude is ~1.11 km.
    assert.ok(metres > 1_000 && metres < 1_250, String(metres));
  });
});
