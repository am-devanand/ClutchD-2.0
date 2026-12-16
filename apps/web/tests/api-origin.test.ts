import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_API_ORIGIN,
  parseApiOrigin,
  requireApiOrigin,
  resolveApiOrigin,
  validateApiOriginEnv,
} from "../src/lib/api-origin.ts";
import { API_URL } from "../src/lib/config.ts";
import { buildCheckoutCsp } from "../src/lib/csp.ts";

const NONCE = "dGhpcy1pcy1hLXRlc3Qtbm9uY2UtdmFsdWU";

function directive(csp: string, name: string): string[] {
  const match = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
  assert.ok(match, `missing ${name} directive`);
  return match.split(" ").slice(1);
}

test("the development default is the API started by make dev-api", () => {
  assert.equal(DEFAULT_API_ORIGIN, "http://localhost:8000");
  assert.equal(resolveApiOrigin(undefined), DEFAULT_API_ORIGIN);
  assert.equal(resolveApiOrigin(""), DEFAULT_API_ORIGIN);
  // A malformed runtime value must not crash a page; the build validates it.
  assert.equal(resolveApiOrigin("not a url"), DEFAULT_API_ORIGIN);
});

test("a valid value is reduced to its origin", () => {
  assert.equal(resolveApiOrigin("https://staging.example.com/"), "https://staging.example.com");
  assert.equal(
    resolveApiOrigin("https://staging.example.com:8443/"),
    "https://staging.example.com:8443",
  );
  assert.equal(resolveApiOrigin("  http://localhost:8080  "), "http://localhost:8080");
});

test("only a bare http(s) origin is accepted", () => {
  for (const value of [
    "ftp://staging.example.com",
    "https://staging.example.com/api",
    "https://staging.example.com/checkout/",
    "https://user:pass@staging.example.com",
    "https://staging.example.com?x=1",
    "https://staging.example.com#fragment",
    "staging.example.com",
  ]) {
    const parsed = parseApiOrigin(value);
    assert.equal(parsed.ok, false, `expected ${value} to be rejected`);
  }
});

test("a production build requires the canonical API origin", () => {
  assert.throws(
    () => validateApiOriginEnv({ NODE_ENV: "production" }),
    /NEXT_PUBLIC_API_URL is not set/,
  );
  assert.throws(
    () => validateApiOriginEnv({ NODE_ENV: "production", NEXT_PUBLIC_API_URL: "" }),
    /NEXT_PUBLIC_API_URL is not set/,
  );
});

test("a production build rejects plain HTTP on a public host", () => {
  assert.throws(
    () =>
      validateApiOriginEnv({
        NODE_ENV: "production",
        NEXT_PUBLIC_API_URL: "http://staging.example.com",
      }),
    /must use HTTPS/,
  );
});

test("loopback HTTP stays buildable for the local Compose stack", () => {
  // Caddy terminates TLS in staging, but `docker compose up --build` locally
  // serves plain HTTP on localhost:8080 and must keep working.
  assert.equal(
    validateApiOriginEnv({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "http://localhost:8080",
    }),
    "http://localhost:8080",
  );
  assert.equal(
    validateApiOriginEnv({
      NODE_ENV: "development",
      NEXT_PUBLIC_API_URL: "http://localhost:8000",
    }),
    "http://localhost:8000",
  );
});

test("a development build may omit the value", () => {
  assert.equal(validateApiOriginEnv({ NODE_ENV: "development" }), DEFAULT_API_ORIGIN);
});

test("trailing slashes and paths are not silently trimmed", () => {
  // A trailing slash is normalised away, but a real path is an error: the
  // client appends /api/v1 itself, so accepting one would corrupt every call.
  assert.equal(requireApiOrigin("https://staging.example.com/"), "https://staging.example.com");
  assert.throws(() => requireApiOrigin("https://staging.example.com/api"));
});

test("the bundle and the checkout CSP derive the same origin", () => {
  // No NEXT_PUBLIC_API_URL in the test environment: both fall back identically.
  assert.equal(API_URL, DEFAULT_API_ORIGIN);
  const csp = buildCheckoutCsp({ nonce: NONCE, isDev: false });
  assert.ok(directive(csp, "connect-src").includes(API_URL));

  for (const raw of ["https://staging.example.com", "http://localhost:8080"]) {
    const origin = resolveApiOrigin(raw);
    const policy = buildCheckoutCsp({ nonce: NONCE, isDev: false, apiUrl: raw });
    assert.ok(
      directive(policy, "connect-src").includes(origin),
      `${raw} must be allowed by connect-src`,
    );
    assert.equal(
      directive(policy, "connect-src").filter((source) => source === origin).length,
      1,
      "the API origin must appear exactly once",
    );
  }
});

test("a path in the runtime value is reduced to its origin", () => {
  // The CSP can only express an origin. The build gate rejects a path, so this
  // only matters for a value that slipped through at runtime.
  assert.equal(resolveApiOrigin("https://staging.example.com/api"), "https://staging.example.com");
  const policy = buildCheckoutCsp({
    nonce: NONCE,
    isDev: false,
    apiUrl: "https://staging.example.com/evil",
  });
  const connect = directive(policy, "connect-src");
  assert.ok(connect.includes("https://staging.example.com"));
  assert.ok(!connect.some((source) => source.includes("/evil")));
});

test("an unusable API value falls back to the default, never to a wildcard", () => {
  for (const apiUrl of ["not a url", "ftp://staging.example.com", "//staging.example.com"]) {
    const policy = buildCheckoutCsp({ nonce: NONCE, isDev: false, apiUrl });
    const connect = directive(policy, "connect-src");
    assert.ok(connect.includes(DEFAULT_API_ORIGIN), `${apiUrl} should fall back`);
    assert.ok(!connect.includes("*"));
  }
});
