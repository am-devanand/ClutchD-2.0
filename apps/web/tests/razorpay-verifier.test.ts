import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Exercises the real CLI verifier against deterministic fixtures, so CI never
 * depends on a live Razorpay download. The fixtures are the complete inline-CSS
 * inventory of each supported build plus one deliberate regression case.
 */
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const script = join(repoRoot, "scripts/razorpay-csp-hashes.mjs");
const fixtures = join(repoRoot, "apps/web/tests/fixtures");

function run(fixture: string) {
  return spawnSync(process.execPath, [script, join(fixtures, fixture)], {
    encoding: "utf8",
  });
}

test("the hash verifier accepts both known Razorpay fixtures", () => {
  for (const [fixture, variant] of [
    ["razorpay-variant-legacy.js", "legacy-138k"],
    ["razorpay-variant-compact.js", "compact-64k"],
  ]) {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Matches pinned variant "${variant}"`));
  }
});

test("the hash verifier exits non-zero for an extra style attribute", () => {
  const result = run("razorpay-variant-unexpected.js");
  assert.notEqual(result.status, 0, "verifier must reject an unexpected source");
  assert.match(result.stderr, /Unexpected Razorpay inventory/);
});
