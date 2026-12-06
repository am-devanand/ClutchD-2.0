import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MobileApiError } from "@clutchd/mobile-core/api";

import { describeError, messageKeyFor } from "../src/lib/errors.ts";

describe("customer error presentation", () => {
  it("maps known codes to translated messages", () => {
    const error = new MobileApiError({
      kind: "http",
      code: "invalid_credentials",
      status: 401,
    });
    assert.equal(messageKeyFor(error), "errors.invalid_credentials");
    assert.equal(
      describeError(error, (key) => `t:${key}`),
      "t:errors.invalid_credentials",
    );
  });

  it("falls back to a generic message for unknown codes", () => {
    const error = new MobileApiError({
      kind: "http",
      code: "some_new_server_code",
      status: 400,
    });
    assert.equal(messageKeyFor(error), "errors.generic");
  });

  it("handles a missing error", () => {
    assert.equal(messageKeyFor(null), "errors.generic");
  });
});
