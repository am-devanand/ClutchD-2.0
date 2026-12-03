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
  ];
  const messages = critical.map((code) => english[`error.${code}`]);
  assert.equal(new Set(messages).size, critical.length);
});
