/**
 * The application-wide geocoder budget.
 *
 * ## The rule
 *
 * The default provider (the public OpenStreetMap Nominatim instance) allows at
 * most **one request per second for the whole application**, and search and
 * reverse lookups share that one budget. ClutchD can answer geocoding from two
 * tiers — the Next.js server (`/api/geocode`) and FastAPI (`/api/v1/geocode`) —
 * and each tier can run several workers. A per-process timer would multiply the
 * rate by the number of processes; a lock *file* shared through a volume is
 * workable on one host but its stale-lock recovery is not atomic, so two
 * waiters can reclaim one lease and both enter the critical section.
 *
 * ## What this is instead
 *
 * One Redis key, claimed by one atomic script (see `BUDGET_SCRIPT`, and
 * `scripts/geocoder-budget.lua` for the canonical copy). It reads the last
 * grant, compares it with Redis's own clock, and writes the new grant in the
 * same round trip:
 *
 * - `0` — the slot was granted;
 * - a positive number — the caller must wait that many milliseconds;
 * - an error (`CORRUPT`) — the stored value is unusable, so the request is
 *   refused rather than treated as a first use.
 *
 * Redis executes a script atomically, so exactly one caller can be granted a
 * slot inside the window — across processes, across containers, and across
 * languages: `apps/api/app/core/geocoder_budget.py` runs the *same script text*
 * against the same key, so the FastAPI tier cannot spend a second budget. A
 * test reads all three copies and asserts they are byte-identical.
 *
 * There is no lease to steal and no lock file to delete, which removes the
 * whole class of bug the previous implementation had:
 *
 * - a reservation is a single atomic claim, never a create-then-write pair;
 * - nothing is ever "released", so a slow owner cannot release a slot another
 *   caller has since taken;
 * - expiry is data (the stored timestamp), not a lock a process must reclaim;
 * - a corrupted value is **not** read as "first use" — it is reported as
 *   `corrupt` and the request is refused.
 *
 * Everything fails closed: no Redis, an unusable value, or a Redis error means
 * `allowed: false` with `degraded: true`. The caller then answers `503`
 * unavailable — never an ordinary `429` rate-limit wait — because treating an
 * infrastructure failure as a one-second pause would be dishonest.
 *
 * The budget is also strictly stronger than the provider needs: the timestamp
 * is stamped in Redis's own clock (`TIME`), never in a caller's clock, so two
 * hosts with skewed clocks cannot buy extra requests.
 */

import { createClient } from "redis";

/** Default: the lowest rate the public provider policy allows. */
export const DEFAULT_MIN_INTERVAL_MS = 1_000;

/**
 * The single bucket every outbound geocoder call shares. Nominatim's policy is
 * one request per second for the application, so search and reverse are the
 * same budget, not two.
 */
export const UPSTREAM_BUCKET = "upstream";

/**
 * One script, one key. Identical text in `apps/api/app/core/geocoder_budget.py`;
 * see `scripts/geocoder-budget.lua` for the canonical copy both implementations
 * run in the cross-language test, and keep the three byte-identical (each ends
 * with exactly one newline).
 *
 * Returns `0` when the slot was claimed, or the milliseconds the caller must
 * wait when it was not. A missing key is first use; any other unreadable value
 * returns `CORRUPT` and the caller fails closed.
 */
export const BUDGET_SCRIPT = `-- Canonical copy of the geocoder-budget script.
--
-- The Python (\`apps/api/app/core/geocoder_budget.py\`) and TypeScript
-- (\`apps/web/src/lib/geocoder-budget.ts\`) modules embed this exact text,
-- including the single trailing newline, and tests in both tiers compare the
-- three byte-for-byte. Keep the trailing newline.
--
-- Only a missing key is first use. Any present value must be a plain,
-- non-negative integer stamp; NaN, infinity, negative timestamps, decimals,
-- exponents, signs, whitespace and other malformed text fail closed.
--
-- A stamp more than one configured interval ahead of Redis's own clock is
-- treated as corrupt. It is structurally numeric but cannot be a real grant,
-- and accepting it would turn a bad value into an arbitrarily long retry.
-- A stamp within that one-interval window is tolerated for modest clock skew
-- and yields a bounded wait (at most twice the interval).
local last = redis.call('GET', KEYS[1])
if last then
  if not string.match(last, '^%d+$') or #last > 16 then
    return redis.error_reply('CORRUPT')
  end
  local stamp = tonumber(last)
  if not stamp or stamp ~= stamp or stamp == math.huge or stamp == -math.huge then
    return redis.error_reply('CORRUPT')
  end
  local interval = tonumber(ARGV[1])
  if not interval or interval < 1 then
    return redis.error_reply('CORRUPT')
  end
  local clock = redis.call('TIME')
  local now = (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000)
  if stamp - now > interval then
    return redis.error_reply('CORRUPT')
  end
  if (now - stamp) < interval then
    local wait = stamp + interval - now
    if wait < 1 then wait = 1 end
    return wait
  end
  redis.call('SET', KEYS[1], now)
  return 0
end
local clock = redis.call('TIME')
redis.call('SET', KEYS[1], (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000))
return 0
`;

const KEY_PREFIX = "clutchd:geocoder:budget:";

export interface BudgetDecision {
  allowed: boolean;
  /** Milliseconds until the next request may start (0 when allowed). */
  retryAfterMs: number;
  /** True when the budget could not be consulted at all (fails closed). */
  degraded?: boolean;
  /** True when the stored state was unreadable (fails closed). */
  corrupt?: boolean;
}

export interface BudgetOptions {
  /** Redis URL. Empty/unset means "no shared budget configured". */
  url?: string;
  /** Minimum gap between upstream requests, across all processes. */
  minIntervalMs?: number;
  /** Bucket name; search and reverse must pass the same one. */
  bucket?: string;
  /**
   * Test seam: supply a client instead of connecting from `url`. The caller
   * owns the client's lifetime.
   */
  client?: BudgetClient;
}

/** The slice of the Redis client this module needs. */
export interface BudgetClient {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

export const budgetKey = (bucket: string = UPSTREAM_BUCKET): string => `${KEY_PREFIX}${bucket}`;

/**
 * Refusals are classified for the transport layer.
 *
 * A genuine rate limit is a short, expected wait; a degraded budget is an
 * infrastructure failure and must not be shown as one. Keeping this decision
 * pure makes it testable without a request or a Redis connection.
 */
export type BudgetRefusal = "limited" | "unavailable";

export function budgetRefusal(decision: BudgetDecision): BudgetRefusal | null {
  if (decision.allowed) return null;
  return decision.degraded ? "unavailable" : "limited";
}

/**
 * Emit a structured, location-free event when the shared budget cannot be
 * consulted. Operators alert on this event; it never contains a query, a
 * coordinate, a key value or a raw exception.
 */
function reportDegraded(corrupt: boolean): void {
  console.warn("geocoder_budget_degraded", {
    event: "geocoder_budget_degraded",
    reason: corrupt ? "corrupt" : "unavailable",
    path: "/api/geocode",
  });
}

/**
 * Clamp the configured interval to the policy floor.
 *
 * `GEOCODER_MIN_INTERVAL_MS` cannot be used to go under the provider's policy:
 * a value below 1000 is treated as 1000 in both tiers.
 */
export function policyInterval(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < DEFAULT_MIN_INTERVAL_MS) return DEFAULT_MIN_INTERVAL_MS;
  return Math.floor(value);
}

/**
 * The pooled client. Typed through the module's own shape rather than the
 * package's deeply generic `RedisClientType`, so a package minor version cannot
 * break the build with an unrelated generic change.
 */
type BudgetConnection = Awaited<ReturnType<typeof createClient>> & BudgetClient;

let shared: Promise<BudgetConnection> | null = null;
let sharedUrl: string | null = null;

/**
 * One connection per process.
 *
 * Next.js reuses a module instance across requests in a server process; a
 * client per request would exhaust Redis connections and add latency to every
 * map search. A failed connection is not cached, so a Redis blip heals.
 */
async function connect(url: string): Promise<BudgetConnection> {
  if (!shared || sharedUrl !== url) {
    sharedUrl = url;
    shared = (async () => {
      const client = createClient({
        url,
        disableOfflineQueue: true,
        // Fail fast and never retry forever: a map search must not wait on a
        // dead Redis. A refusal is the safe answer, and the next request tries
        // a fresh connection.
        socket: { connectTimeout: 1_000, reconnectStrategy: () => false },
      });
      // A connection error must not become an unhandled rejection that kills
      // the route: `reserveSlot` already treats an unreachable Redis as a
      // refusal, which is the safe direction.
      client.on("error", () => undefined);
      client.on("end", () => {
        // A dropped connection must not be reused; drop the pool entry so the
        // next caller reconnects instead of inheriting a closed client.
        shared = null;
        sharedUrl = null;
      });
      await client.connect();
      return client as unknown as BudgetConnection;
    })();
  }
  try {
    return (await shared) as BudgetConnection;
  } catch (error) {
    shared = null;
    throw error;
  }
}

/** Test seam: drop the pooled connection so a test's own client is used. */
export async function closeBudgetConnection(): Promise<void> {
  const pending = shared;
  shared = null;
  sharedUrl = null;
  if (!pending) return;
  try {
    const client = await pending;
    await client.quit();
  } catch {
    // Already gone; nothing to close.
  }
}

/**
 * Ask for one outbound slot.
 *
 * Never throws: a caller must be able to distinguish "the budget says wait"
 * from "the budget is unreachable", and both are refusals rather than a 500.
 */
export async function reserveSlot(options: BudgetOptions = {}): Promise<BudgetDecision> {
  const interval = policyInterval(options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const key = budgetKey(options.bucket);

  let client: BudgetClient | undefined = options.client;
  if (!client) {
    const url = options.url?.trim();
    if (!url) {
      // No shared budget configured. Production always has one (compose sets
      // REDIS_URL for both tiers); refusing is the only safe answer, because
      // guessing with a local timer is exactly the bug this module replaces.
      reportDegraded(false);
      return { allowed: false, retryAfterMs: interval, degraded: true };
    }
    try {
      client = await connect(url);
    } catch {
      reportDegraded(false);
      return { allowed: false, retryAfterMs: interval, degraded: true };
    }
  }

  try {
    const raw = await client.eval(BUDGET_SCRIPT, { keys: [key], arguments: [String(interval)] });
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      reportDegraded(false);
      return { allowed: false, retryAfterMs: interval, degraded: true };
    }
    if (value === 0) return { allowed: true, retryAfterMs: 0 };
    // The script already rejects an implausible future stamp, but clamp here
    // too: a stale deployed script or a hostile Redis must not turn a refusal
    // into an enormous Retry-After. A skewed-but-valid stamp can wait at most
    // two intervals (one future window plus one interval).
    const bounded = Math.min(Math.ceil(value), interval * 2);
    return { allowed: false, retryAfterMs: Math.max(1, bounded) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const corrupt = message.includes("CORRUPT");
    reportDegraded(corrupt);
    return { allowed: false, retryAfterMs: interval, degraded: true, corrupt };
  }
}

/**
 * Read the stored stamp without claiming a slot. Diagnostics and tests only —
 * application code must not use this to make a decision.
 */
export async function peekBudget(options: BudgetOptions = {}): Promise<string | null> {
  const client = options.client;
  if (!client || !("get" in client)) return null;
  const getter = (client as unknown as { get(key: string): Promise<string | null> }).get;
  return getter.call(client, budgetKey(options.bucket));
}

/** Test seam: forget the shared budget so the next call starts clean. */
export async function resetBudget(options: BudgetOptions = {}): Promise<void> {
  const client = options.client;
  if (client && "del" in client) {
    const deleter = (client as unknown as { del(key: string): Promise<number> }).del;
    await deleter.call(client, budgetKey(options.bucket));
  }
}
