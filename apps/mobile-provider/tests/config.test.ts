import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  resolveApiBaseUrl,
  resolveAppVariant,
} from "../src/lib/config-core.ts";

describe("provider API configuration", () => {
  it("uses an explicit URL and removes trailing slashes", () => {
    assert.equal(
      resolveApiBaseUrl({
        envUrl: "https://api.clutchd.in/",
        variant: "production",
        platform: "android",
      }),
      "https://api.clutchd.in",
    );
  });

  it("falls back to the emulator loopback in development", () => {
    assert.equal(
      resolveApiBaseUrl({ variant: "development", platform: "android" }),
      "http://10.0.2.2:8000",
    );
    assert.equal(
      resolveApiBaseUrl({ variant: "preview", platform: "ios" }),
      "http://localhost:8000",
    );
  });

  it("refuses to guess a production API origin", () => {
    assert.throws(
      () => resolveApiBaseUrl({ variant: "production", platform: "ios" }),
      /EXPO_PUBLIC_API_URL/,
    );
  });

  it("resolves the runtime variant conservatively", () => {
    assert.equal(resolveAppVariant("production"), "production");
    assert.equal(resolveAppVariant("preview"), "preview");
    assert.equal(resolveAppVariant("nonsense"), "development");
    assert.equal(resolveAppVariant(undefined), "development");
  });
});
