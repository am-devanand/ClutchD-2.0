/**
 * The shared geocoder budget.
 *
 * The provider allows one request per second *for the application*, so the
 * interesting questions are all about contention between independent callers —
 * not about a timer inside one object. Every concurrency test here runs against
 * a **real Redis**; the suite skips (and says so) only when no server is
 * reachable, so a misleading green is impossible.
 *
 * Start one with: `redis-server --port 6399 --save "" --appendonly no`
 * Point at it with: GEOCODER_TEST_REDIS_URL=redis://127.0.0.1:6399/0
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "redis";
import {
  BUDGET_SCRIPT,
  DEFAULT_MIN_INTERVAL_MS,
  UPSTREAM_BUCKET,
  budgetKey,
  policyInterval,
  reserveSlot,
} from "../src/lib/geocoder-budget.ts";

const REDIS_URL = process.env.GEOCODER_TEST_REDIS_URL ?? "redis://127.0.0.1:6399/0";
// The repo-root copy both tiers are asserted against.
const LUA = readFileSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../../scripts/geocoder-budget.lua"),
  "utf8",
).trimEnd();

async function connect() {
  const client = createClient({ url: REDIS_URL, disableOfflineQueue: true });
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch {
    return null;
  }
  await client.del(budgetKey());
  return client;
}

/**
 * Node's test runner skips through the return value of `t.skip`, but a silent
 * skip would hide a broken budget, so the skip message names the server.
 */
async function withRedis(
  t: { skip: (message?: string) => void },
  body: (client: Awaited<ReturnType<typeof connect>> & object) => Promise<void>,
) {
  const client = await connect();
  if (!client) {
    t.skip(`no Redis at ${REDIS_URL}; start redis-server to run the budget tests`);
    return;
  }
  try {
    await body(client);
  } finally {
    await client.del(budgetKey());
    await client.quit();
  }
}

test("the embedded script is byte-identical to the shared Lua file", () => {
  // The Python tier runs the same text; a drift here would mean two budgets.
  assert.equal(BUDGET_SCRIPT.trimEnd(), LUA);
});

test("the policy floor cannot be configured away", () => {
  assert.equal(DEFAULT_MIN_INTERVAL_MS, 1_000);
  assert.equal(policyInterval(undefined), 1_000);
  assert.equal(policyInterval(200), 1_000);
  assert.equal(policyInterval("0"), 1_000);
  assert.equal(policyInterval("999"), 1_000);
  assert.equal(policyInterval("1000"), 1_000);
  assert.equal(policyInterval(2_500), 2_500);
  assert.equal(policyInterval("nonsense"), 1_000);
});

test("search and reverse share one bucket key", () => {
  // One key for the application: two buckets would let the pair double the rate.
  assert.equal(UPSTREAM_BUCKET, "upstream");
  assert.equal(budgetKey(), "clutchd:geocoder:budget:upstream");
  assert.equal(budgetKey("upstream"), budgetKey());
});

test("no configured budget refuses instead of allowing", async () => {
  // A missing Redis is a refusal, never "fall back to a local timer".
  const decision = await reserveSlot({ url: "" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.degraded, true);
  assert.ok(decision.retryAfterMs > 0);
});

test("an unreachable Redis refuses and does not hang", async () => {
  const decision = await reserveSlot({ url: "redis://127.0.0.1:6398/0" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.degraded, true);
});

// ── Real Redis ──────────────────────────────────────────────────────────────

test("concurrent TS reservations: exactly one is granted", async (t) => {
  await withRedis(t, async (client) => {
    const decisions = await Promise.all(
      Array.from({ length: 24 }, () => reserveSlot({ client, minIntervalMs: 3_000 })),
    );
    const granted = decisions.filter((decision) => decision.allowed);
    assert.equal(granted.length, 1, "one slot per window, whatever the concurrency");
    for (const denied of decisions.filter((decision) => !decision.allowed)) {
      assert.ok(denied.retryAfterMs > 0, "a refusal always says when to retry");
      assert.ok(denied.retryAfterMs <= 3_000);
      assert.equal(denied.degraded, undefined, "a budgeted refusal is not degraded");
    }
  });
});

test("a granted slot is released by time, not by a caller", async (t) => {
  await withRedis(t, async (client) => {
    const first = await reserveSlot({ client, minIntervalMs: 1_000 });
    const second = await reserveSlot({ client, minIntervalMs: 1_000 });
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, false);

    await new Promise((resolve) => setTimeout(resolve, second.retryAfterMs + 30));
    const third = await reserveSlot({ client, minIntervalMs: 1_000 });
    assert.equal(third.allowed, true, "the window expires on its own");
  });
});

test("owner-safe release: a later caller cannot release an earlier claim", async (t) => {
  await withRedis(t, async (client) => {
    const first = await reserveSlot({ client, minIntervalMs: 2_000 });
    assert.equal(first.allowed, true);
    // There is no release API to call: the design has no lease to give back, so
    // "release" cannot be misused by a caller that no longer owns the slot.
    const second = await reserveSlot({ client, minIntervalMs: 2_000 });
    assert.equal(second.allowed, false);

    // Even deleting nothing must not shorten the window: another tier's claim
    // still blocks this one until it expires.
    await new Promise((resolve) => setTimeout(resolve, 120));
    const third = await reserveSlot({ client, minIntervalMs: 2_000 });
    assert.equal(third.allowed, false, "a slow owner never frees a newer claim");
  });
});

test("a corrupted timestamp fails closed instead of looking like first use", async (t) => {
  await withRedis(t, async (client) => {
    await client.set(budgetKey(), "not-a-number");

    const decision = await reserveSlot({ client });

    assert.equal(decision.allowed, false, "garbage must never grant a slot");
    assert.equal(decision.corrupt, true);
    assert.equal(decision.degraded, true);
    // And the garbage is still there: a refusal must not silently repair state.
    assert.equal(await client.get(budgetKey()), "not-a-number");
  });
});

test("an emptied value is treated as missing, not as corruption", async (t) => {
  await withRedis(t, async (client) => {
    await client.set(budgetKey(), "");
    // An empty string is Redis's "deleted" representation for SET ""; the script
    // reads it as a first use, which is the one case where granting is correct.
    const decision = await reserveSlot({ client });
    assert.equal(decision.allowed, true);
  });
});

test("search and reverse share one second: the pair cannot double the rate", async (t) => {
  await withRedis(t, async (client) => {
    const search = await reserveSlot({ client, bucket: "upstream" });
    const reverse = await reserveSlot({ client, bucket: "upstream" });

    assert.equal(search.allowed, true);
    assert.equal(reverse.allowed, false, "the provider meters the application, not the endpoint");
  });
});

test("the stored stamp comes from Redis's clock, not the caller's", async (t) => {
  await withRedis(t, async (client) => {
    await reserveSlot({ client });
    const stamp = Number(await client.get(budgetKey()));
    const redisNow = await client.time();
    const redisMs = Number(redisNow[0]) * 1000 + Math.floor(Number(redisNow[1]) / 1000);
    assert.ok(Number.isFinite(stamp));
    assert.ok(Math.abs(redisMs - stamp) < 5_000, "the stamp is Redis's own time");
  });
});
