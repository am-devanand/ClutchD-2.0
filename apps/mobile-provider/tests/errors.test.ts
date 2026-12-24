import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MobileApiError } from "@clutchd/mobile-core/api";

import { describeError, messageKeyFor } from "../src/lib/errors.ts";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

describe("provider error presentation", () => {
  it("maps known codes to translated messages", () => {
    const error = new MobileApiError({
      kind: "http",
      code: "invalid_status",
      status: 409,
    });
    assert.equal(messageKeyFor(error), "errors.invalid_status");
    assert.equal(
      describeError(error, (key) => `t:${key}`),
      "t:errors.invalid_status",
    );
  });

  it("maps Virtual Garage error codes to their dictionary keys", () => {
    for (const code of [
      "virtual_garage_only",
      "invalid_virtual_garage_details",
    ] as const) {
      const error = new MobileApiError({ kind: "http", code, status: 422 });
      assert.equal(messageKeyFor(error), `errors.${code}`);
      assert.equal(describeError(error, (key) => `t:${key}`), `t:errors.${code}`);
    }
  });

  it("keeps English and Tamil dictionaries identical, VG errors included", () => {
    assert.deepEqual(Object.keys(ta).sort(), Object.keys(en).sort());
    for (const key of [
      "errors.virtual_garage_only",
      "errors.invalid_virtual_garage_details",
    ] as const) {
      assert.ok(en[key].length > 0, key);
      assert.ok(ta[key].length > 0, key);
    }
  });

  it("falls back to a generic message for unknown codes", () => {
    const error = new MobileApiError({
      kind: "http",
      code: "brand_new_code",
      status: 400,
    });
    assert.equal(messageKeyFor(error), "errors.generic");
  });

  it("handles a missing error", () => {
    assert.equal(messageKeyFor(undefined), "errors.generic");
  });
});
