import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MobileApiError } from "@clutchd/mobile-core/api";

import { describeError, messageKeyFor } from "../src/lib/errors.ts";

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
