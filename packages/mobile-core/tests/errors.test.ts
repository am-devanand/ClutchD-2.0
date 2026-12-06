import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  MobileApiError,
  errorFromResponse,
  isAuthFailure,
} from "../src/api/errors.ts";

describe("mobile API errors", () => {
  it("maps an auth envelope to a safe message without leaking PII", () => {
    const error = errorFromResponse(
      { status: 401 },
      {
        error: {
          code: "invalid_credentials",
          message: "user@example.com used the wrong password hunter2",
          details: { email: "user@example.com" },
        },
        request_id: "req-123",
      },
    );

    assert.equal(error.kind, "http");
    assert.equal(error.code, "invalid_credentials");
    assert.equal(error.status, 401);
    assert.equal(error.requestId, "req-123");
    assert.equal(error.isAuthFailure, true);
    assert.ok(isAuthFailure(error));
    assert.ok(!error.message.includes("user@example.com"));
    assert.ok(!error.message.includes("hunter2"));
    assert.ok(!JSON.stringify(error.toLogRecord()).includes("hunter2"));
    assert.ok(!JSON.stringify(error.toLogRecord()).includes("example.com"));
  });

  it("classifies retryable failures", () => {
    const rateLimited = errorFromResponse(
      {
        status: 429,
        headers: { get: (name) => (name === "retry-after" ? "30" : null) },
      },
      { error: { code: "rate_limited", message: "slow down" } },
    );
    assert.equal(rateLimited.isRetryable, true);
    assert.equal(rateLimited.retryAfterSeconds, 30);

    const server = errorFromResponse(
      { status: 503 },
      { error: { code: "unavailable", message: "down" } },
    );
    assert.equal(server.isRetryable, true);

    const validation = errorFromResponse(
      { status: 422 },
      { error: { code: "validation_error", message: "bad" } },
    );
    assert.equal(validation.isRetryable, false);
  });

  it("falls back to a status-derived code when the envelope is missing", () => {
    const notFound = errorFromResponse({ status: 404 }, "<html>nope</html>");
    assert.equal(notFound.code, "not_found");
    assert.equal(notFound.isAuthFailure, false);

    const unauthorised = errorFromResponse({ status: 401 }, undefined);
    assert.equal(unauthorised.code, "unauthorized");
  });

  it("keeps a stable display key for localisation", () => {
    const error = new MobileApiError({
      kind: "network",
      code: "network",
    });
    assert.equal(error.displayKey, "errors.network");
    assert.equal(error.isRetryable, true);
  });
});
