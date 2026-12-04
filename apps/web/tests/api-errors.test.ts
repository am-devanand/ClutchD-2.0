/**
 * Regression guard for L1: every user-facing error code the API can emit must
 * have an explicit, distinct localised message in the web client.
 *
 * The inventory is read from the API source so adding a new `ApiError` or
 * `CaptureConflict` without a translation fails this test. Source scanning is
 * intentional: it is the only way to catch codes that are only reachable from
 * a rarely exercised branch.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const apiRoot = join(repoRoot, "apps", "api", "app");
const apiClient = join(repoRoot, "apps", "web", "src", "lib", "api.ts");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return entry === "__pycache__" ? [] : walk(path);
    }
    return entry.endsWith(".py") ? [path] : [];
  });
}

function backendErrorCodes(): Set<string> {
  const codes = new Set<string>();
  const pattern =
    /(?:ApiError|CaptureConflict)\(\s*"([a-z_]+)"|^\s*code\s*=\s*"([a-z_]+)"/gm;
  for (const file of walk(apiRoot)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(pattern)) {
      codes.add(match[1] ?? match[2]);
    }
  }
  // The framework handlers build these codes without an `ApiError` call.
  codes.add("validation_error");
  codes.add("rate_limited");
  return codes;
}

function frontendErrorCodes(): Map<string, string> {
  const source = readFileSync(apiClient, "utf8");
  const block = source.slice(source.indexOf("const ERROR_KEYS"));
  return new Map(
    [...block.matchAll(/^\s*([a-z_]+):\s*"(error\.[a-z_]+)"/gm)].map((match) => [
      match[1],
      match[2],
    ]),
  );
}

test("every API error code has a frontend mapping", () => {
  const backend = backendErrorCodes();
  const frontend = frontendErrorCodes();
  assert.ok(backend.size > 40, `expected a full inventory, saw ${backend.size}`);
  const missing = [...backend].filter((code) => !frontend.has(code)).sort();
  assert.deepEqual(missing, [], `unmapped API error codes: ${missing.join(", ")}`);
});

test("every mapped error code has English and Tamil copy", () => {
  const english = en as Record<string, string>;
  const tamil = ta as Record<string, string>;
  for (const [code, key] of frontendErrorCodes()) {
    assert.equal(typeof english[key], "string", `missing ${key} for ${code} in en.ts`);
    assert.ok(english[key].trim().length > 0, `blank ${key} in en.ts`);
    assert.equal(typeof tamil[key], "string", `missing ${key} for ${code} in ta.ts`);
    assert.ok(tamil[key].trim().length > 0, `blank ${key} in ta.ts`);
  }
});

test("the critical payment and provider errors are not collapsed together", () => {
  const english = en as Record<string, string>;
  const critical = [
    "provider_exists",
    "provider_upi_missing",
    "already_paid",
    "payment_conflict",
    "gateway_error",
    "unknown_expertise",
    "payment_not_active",
    "booking_not_payable",
    "duplicate_gateway_payment",
    "duplicate_gateway_payment_id",
    "manual_reference_conflict",
  ];
  const messages = critical.map((code) => english[`error.${code}`]);
  assert.equal(new Set(messages).size, critical.length);
});

test("manual_reference_conflict is emitted, mapped and localised", () => {
  const paymentsSource = readFileSync(
    join(apiRoot, "services", "payments.py"),
    "utf8",
  );
  // Guard against a rename: the mapping must match the real backend code.
  assert.match(
    paymentsSource,
    /CaptureConflict\(\s*"manual_reference_conflict"/,
    "backend no longer raises manual_reference_conflict",
  );
  assert.ok(frontendErrorCodes().has("manual_reference_conflict"));

  const english = en as Record<string, string>;
  const tamil = ta as Record<string, string>;
  assert.ok(english["error.manual_reference_conflict"]?.trim().length > 0);
  assert.match(
    english["error.manual_reference_conflict"],
    /already used to settle a different payment/i,
  );
  assert.match(tamil["error.manual_reference_conflict"], /[\u0B80-\u0BFF]/);
  assert.notEqual(
    english["error.manual_reference_conflict"],
    english["error.already_paid"],
  );
});

test("already_settled_by_gateway is evidence, not a wire code", () => {
  // The service records it as an outbox/audit reason while the HTTP response
  // uses `already_paid`. Keeping this assertion explicit stops a future change
  // from silently inventing a frontend-only code.
  const backend = backendErrorCodes();
  assert.equal(backend.has("already_settled_by_gateway"), false);
  const english = en as Record<string, string>;
  assert.match(english["error.already_paid"], /already settled/i);
});
