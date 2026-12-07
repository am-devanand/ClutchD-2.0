import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { nativeMapAvailable, resolveGoogleMapsKey } from "../src/lib/maps.ts";

describe("native map availability", () => {
  it("always mounts Apple Maps on iOS, which needs no key", () => {
    assert.equal(nativeMapAvailable("ios", ""), true);
  });

  it("only mounts Google Maps on Android when a key exists", () => {
    assert.equal(nativeMapAvailable("android", ""), false);
    assert.equal(nativeMapAvailable("android", "real-key"), true);
  });

  it("never claims a map on an unsupported platform", () => {
    assert.equal(nativeMapAvailable("web", "real-key"), false);
  });

  it("treats whitespace-only keys as missing", () => {
    assert.equal(resolveGoogleMapsKey("   "), "");
    assert.equal(resolveGoogleMapsKey(undefined), "");
    assert.equal(resolveGoogleMapsKey(null), "");
    assert.equal(resolveGoogleMapsKey(" key "), "key");
    assert.equal(nativeMapAvailable("android", resolveGoogleMapsKey("  ")), false);
  });
});
