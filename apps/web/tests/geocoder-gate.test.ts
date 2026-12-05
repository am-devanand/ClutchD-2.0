/**
 * The shared outbound gate.
 *
 * The provider's budget is one request per second for the whole application,
 * so these tests are about the *contract between processes*, not about a
 * timer: two independent callers (stand-ins for two workers) must share one
 * budget, a refused call must not consume it, and an unreadable gate must
 * refuse traffic rather than quietly stop limiting.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MIN_INTERVAL_MS,
  reserveUpstreamSlot,
  resetUpstreamGate,
} from "../src/lib/geocoder-gate.ts";

const freshDir = (): string => mkdtempSync(join(tmpdir(), "clutchd-gate-"));

test("the first request is allowed and the second in the same second is not", async () => {
  const dir = freshDir();
  const first = await reserveUpstreamSlot({ dir });
  const second = await reserveUpstreamSlot({ dir });

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, false);
  assert.ok(second.retryAfterMs > 0 && second.retryAfterMs <= DEFAULT_MIN_INTERVAL_MS);
});

test("the budget refills after the interval", async () => {
  const dir = freshDir();
  await reserveUpstreamSlot({ dir, minIntervalMs: 1_000 });
  await new Promise((resolve) => setTimeout(resolve, 1_050));

  const later = await reserveUpstreamSlot({ dir, minIntervalMs: 1_000 });
  assert.equal(later.allowed, true);
});

test("two callers share one budget: this is not a per-process timer", async () => {
  const dir = freshDir();
  // Two concurrent reservations stand in for two processes firing together.
  const decisions = await Promise.all([
    reserveUpstreamSlot({ dir, key: "upstream" }),
    reserveUpstreamSlot({ dir, key: "upstream" }),
    reserveUpstreamSlot({ dir, key: "upstream" }),
  ]);

  assert.equal(decisions.filter((decision) => decision.allowed).length, 1);
  assert.equal(decisions.filter((decision) => !decision.allowed).length, 2);
});

test("search and reverse share the bucket, so the pair cannot double the rate", async () => {
  const dir = freshDir();
  const search = await reserveUpstreamSlot({ dir, key: "upstream" });
  const reverse = await reserveUpstreamSlot({ dir, key: "upstream" });

  assert.equal(search.allowed, true);
  assert.equal(reverse.allowed, false);
});

test("an unusable gate directory fails closed", async () => {
  const root = freshDir();
  const blocker = join(root, "not-a-directory");
  writeFileSync(blocker, "x");

  const decision = await reserveUpstreamSlot({ dir: blocker });

  assert.equal(decision.allowed, false);
  assert.equal(decision.degraded, true);
  assert.ok(decision.retryAfterMs > 0);
});

test("a stale lock left by a crashed writer is reclaimed, not left to wedge", async () => {
  const dir = freshDir();
  const first = await reserveUpstreamSlot({ dir, key: "crashed" });
  assert.equal(first.allowed, true);

  // Recreate the lock exactly as a process that died holding it would.
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha1").update("crashed").digest("hex").slice(0, 16);
  const lock = join(dir, `geocoder-${digest}.lock`);
  writeFileSync(lock, "999999");
  const { utimesSync } = await import("node:fs");
  const past = new Date(Date.now() - 60_000);
  utimesSync(lock, past, past);

  await resetUpstreamGate(dir);
  const after = await reserveUpstreamSlot({ dir, key: "crashed" });
  assert.equal(after.allowed, true, "a fresh gate must not inherit a crashed lease");
});
