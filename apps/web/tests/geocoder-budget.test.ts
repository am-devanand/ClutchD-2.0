/**
 * The shared geocoder budget.
 *
 * The provider allows one request per second *for the application*, so the
 * interesting questions are all about contention between independent callers —
 * not about a timer inside one object. Every concurrency test here runs against
 * a **real Redis**; without one the suite skips with a reason locally, and CI
 * sets `REQUIRE_REDIS=1` so the same situation fails instead of passing quietly.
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
  budgetRefusal,
  policyInterval,
  reserveSlot,
  type BudgetClient,
} from "../src/lib/geocoder-budget.ts";

const REDIS_URL = process.env.GEOCODER_TEST_REDIS_URL ?? "redis://127.0.0.1:6399/0";
const REQUIRE_REDIS = /^(1|true|yes|on)$/i.test(process.env.REQUIRE_REDIS ?? "");
// The repo-root copy both tiers are asserted against. It ends with exactly one
// newline, and the embedded constant carries the same byte.
const LUA = readFileSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../../scripts/geocoder-budget.lua"),
  "utf8",
);

async function connect() {
  const client = createClient({
    url: REDIS_URL,
    disableOfflineQueue: true,
    // Fail fast instead of retrying forever: a missing server is a skip (or a
    // CI failure), not a test that hangs until the runner times out.
    socket: { connectTimeout: 1_000, reconnectStrategy: () => false },
  });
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
    // CI sets REQUIRE_REDIS=1: a missing server there is a failure, never a
    // green run with the integration coverage silently skipped.
    const message = `no Redis at ${REDIS_URL}; start redis-server to run the budget tests`;
    if (REQUIRE_REDIS) throw new Error(`REQUIRE_REDIS is set but ${message}`);
    t.skip(message);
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
  // The canonical file ends with exactly one newline and the constant keeps it.
  assert.ok(LUA.endsWith("\n"));
  assert.ok(!LUA.endsWith("\n\n"));
  assert.equal(BUDGET_SCRIPT, LUA);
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

test("only an absent key is first use", async (t) => {
  await withRedis(t, async (client) => {
    await client.del(budgetKey());
    const decision = await reserveSlot({ client });
    assert.equal(decision.allowed, true, "a missing key is the one first-use state");
  });
});

const MALFORMED_STAMPS = [
  "",
  "nan",
  "NaN",
  "+nan",
  "inf",
  "Inf",
  "+inf",
  "-inf",
  "infinity",
  "Infinity",
  "-Infinity",
  "-1",
  "1.5",
  "1e3",
  " 123",
  "123 ",
  "+123",
  "0x10",
  "not-a-number",
  "9999999999999999", // structurally numeric but implausibly far in the future
  "12345678901234567890", // longer than any valid millisecond stamp
];

test("malformed stored values fail closed instead of authorizing a request", async (t) => {
  await withRedis(t, async (client) => {
    for (const stored of MALFORMED_STAMPS) {
      await client.set(budgetKey(), stored);

      const decision = await reserveSlot({ client });

      assert.equal(decision.allowed, false, `${stored} must never authorize a request`);
      assert.equal(decision.corrupt, true, `${stored} must be reported as corrupt`);
      assert.equal(decision.degraded, true);
      // And the garbage is still there: a refusal must not silently repair state.
      assert.equal(await client.get(budgetKey()), stored);
    }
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

// ── Future timestamps and absurd retry bounds ───────────────────────────────

test("a stamp within one interval ahead is a bounded wait, not corrupt", async (t) => {
  await withRedis(t, async (client) => {
    const [seconds, micros] = await client.time();
    const nowMs = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
    // Modest future skew is legitimate: accept it, but never turn it into an
    // unbounded wait.
    await client.set(budgetKey(), String(nowMs + 500));

    const decision = await reserveSlot({ client, minIntervalMs: 1_000 });

    assert.equal(decision.allowed, false);
    assert.equal(decision.corrupt, undefined);
    assert.ok(decision.retryAfterMs >= 1);
    assert.ok(decision.retryAfterMs <= 2_000, "a skewed stamp waits at most two intervals");
  });
});

test("a stamp more than one interval ahead is corrupt, not a long retry", async (t) => {
  await withRedis(t, async (client) => {
    const [seconds, micros] = await client.time();
    const nowMs = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
    await client.set(budgetKey(), String(nowMs + 6_000)); // 5s beyond a 1s window

    const decision = await reserveSlot({ client, minIntervalMs: 1_000 });

    assert.equal(decision.allowed, false);
    assert.equal(decision.corrupt, true);
    assert.ok(
      decision.retryAfterMs <= DEFAULT_MIN_INTERVAL_MS,
      "a corrupt stamp must not produce an enormous Retry-After",
    );
  });
});

test("an absurd future stamp never becomes an enormous retry", async (t) => {
  await withRedis(t, async (client) => {
    await client.set(budgetKey(), "9999999999999999");

    const decision = await reserveSlot({ client, minIntervalMs: 1_000 });

    assert.equal(decision.allowed, false);
    assert.equal(decision.corrupt, true);
    assert.ok(decision.retryAfterMs <= DEFAULT_MIN_INTERVAL_MS);
  });
});

test("a caller clamps an oversized value even if Redis returns one", async () => {
  // Defence in depth: a stale deployed script must not bypass the caller's
  // bound. This is a stand-in client, not a Redis replacement.
  const client: BudgetClient = {
    eval: async () => "9999999999999999",
  };
  const decision = await reserveSlot({ client, minIntervalMs: 2_000 });
  assert.equal(decision.allowed, false);
  assert.ok(decision.retryAfterMs <= 4_000, "the caller clamps to two intervals");
});

test("a genuine refusal is limited; an infrastructure failure is unavailable", () => {
  assert.equal(
    budgetRefusal({ allowed: false, retryAfterMs: 1_000, degraded: true }),
    "unavailable",
  );
  assert.equal(
    budgetRefusal({ allowed: false, retryAfterMs: 1_000, degraded: true, corrupt: true }),
    "unavailable",
  );
  assert.equal(budgetRefusal({ allowed: false, retryAfterMs: 1_000 }), "limited");
  assert.equal(budgetRefusal({ allowed: true, retryAfterMs: 0 }), null);
});
