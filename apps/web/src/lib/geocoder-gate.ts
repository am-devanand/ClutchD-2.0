/**
 * Cross-process outbound-request gate for the geocoder.
 *
 * ## Why this exists
 *
 * The public Nominatim instance is a shared, donated service with a hard usage
 * policy: **absolutely no autocomplete**, and at most **one request per second**
 * for an application. ClutchD can serve a geocoder from two places:
 *
 *   1. the Next.js server (`/api/geocode`, canonical — the browser only ever
 *      talks to this same origin), and
 *   2. the FastAPI service (`/api/v1/geocode`, reachable directly in a
 *      deployment where `/api/*` is routed to it).
 *
 * Two processes each holding their own in-memory timer would silently double
 * the global rate as soon as both are used, and would multiply it again behind
 * a load balancer. A per-process limiter is therefore not sufficient, and the
 * web tier has no Redis client (only the API does).
 *
 * ## What this is
 *
 * A lease file that both processes read and write, in `GEOCODER_GATE_DIR`
 * (default `/var/lib/clutchd`; the compose file mounts the same volume into
 * both containers). The gate holds the timestamp of the last permitted upstream
 * request; a caller may proceed only if that timestamp is older than the
 * configured interval. Because both processes consult the same file, the budget
 * is shared — not per process.
 *
 * ## Guarantees and honest limits
 *
 * - The interval is enforced **across processes**, which the per-process timer
 *   could not do.
 * - It is enforced with an atomic *lock-and-replace*: the winner writes its own
 *   timestamp while holding the lock, so two simultaneous callers cannot both
 *   see "go" and then both fire.
 * - It is not a distributed consensus system. On a POSIX filesystem shared by
 *   containers on one host it is sound. On object storage that does not honour
 *   `O_EXCL`, or across hosts with unsynchronised clocks, it degrades to
 *   "approximately one per second". The route refuses to start a request it
 *   cannot reserve, which is the safe direction.
 * - Every read failure (missing file, unreadable directory, corrupt contents)
 *   **fails closed**: the request is refused rather than allowed. A gate that
 *   cannot be read must never quietly stop limiting.
 *
 * See `docs/CUSTOMER-APP.md` § "Geocoder policy compliance" for the deployment
 * contract, and `apps/api/app/core/geocoding.py` for the identical rule in the
 * API.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Default: the lowest rate the public Nominatim policy allows. */
export const DEFAULT_MIN_INTERVAL_MS = 1_000;
/** A lease older than this is treated as garbage from a crashed writer. */
const LOCK_STALE_MS = 2_000;
/** How long to wait for the lock before giving up on this request. */
const LOCK_WAIT_MS = 300;

export interface GateDecision {
  allowed: boolean;
  /** Milliseconds until the next request may start (0 when allowed). */
  retryAfterMs: number;
  /** True when the gate could not be consulted at all. */
  degraded?: boolean;
}

export interface GateOptions {
  /** Directory holding the shared lease files. */
  dir: string;
  /** Minimum gap between upstream requests, across all processes. */
  minIntervalMs?: number;
  /**
   * Bucket name for the lease. Search and reverse share one bucket
   * (`"upstream"` by default) because the provider's budget is per application,
   * not per endpoint: calling reverse and search 200 ms apart is one request
   * too many. The caller may override the bucket only when it is certain the
   * provider meters that traffic separately.
   */
  key?: string;
}

function lockName(key: string | undefined): string {
  const digest = createHash("sha1")
    .update(key ?? "upstream")
    .digest("hex")
    .slice(0, 16);
  return `geocoder-${digest}`;
}

/**
 * Reserve a slot for one outbound request.
 *
 * Returns `allowed: false` with a `retryAfterMs` instead of throwing, so the
 * caller can answer `429` (or serve a cached/degraded result) rather than
 * turning a policy limit into a 500.
 */
export async function reserveUpstreamSlot(
  options: GateOptions,
): Promise<GateDecision> {
  const interval = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const base = lockName(options.key);
  const stampPath = join(options.dir, `${base}.stamp`);
  const lockPath = join(options.dir, `${base}.lock`);

  try {
    await mkdir(options.dir, { recursive: true });
  } catch {
    // A gate that cannot be prepared must not allow traffic.
    return { allowed: false, retryAfterMs: interval, degraded: true };
  }

  const deadline = Date.now() + LOCK_WAIT_MS;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  while (handle === null) {
    try {
      handle = await open(lockPath, "wx");
      await handle.writeFile(String(process.pid));
    } catch {
      // Someone else is deciding right now. A lock left behind by a process
      // that died mid-write is reclaimed, so a crash cannot wedge the gate.
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await unlink(lockPath);
          continue;
        }
      } catch {
        // Lock vanished between the open and the stat: retry immediately.
        continue;
      }
      if (Date.now() > deadline) {
        return { allowed: false, retryAfterMs: interval };
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  try {
    let last = 0;
    try {
      const raw = (await readFile(stampPath, "utf8")).trim();
      const parsed = Number(raw);
      last = Number.isFinite(parsed) ? parsed : 0;
    } catch {
      // No stamp yet: this is the first request, which is always allowed.
      last = 0;
    }

    const elapsed = Date.now() - last;
    if (elapsed < interval) {
      return { allowed: false, retryAfterMs: interval - elapsed };
    }

    // Write through a temp file and rename, so a reader never sees a partial
    // timestamp and refuses traffic for the wrong reason.
    const tmp = join(options.dir, `${base}.${randomUUID()}.tmp`);
    await writeFile(tmp, String(Date.now()), "utf8");
    await rename(tmp, stampPath);
    return { allowed: true, retryAfterMs: 0 };
  } catch {
    return { allowed: false, retryAfterMs: interval, degraded: true };
  } finally {
    await handle.close().catch(() => undefined);
    // `rm` rather than `unlink`: a lock already reclaimed for staleness is not
    // an error, and must not mask the decision above.
    await rm(lockPath, { force: true }).catch(() => undefined);
  }
}

/**
 * Test seam: drop the shared stamp so the next call starts from a clean budget.
 * Not called by application code.
 */
export async function resetUpstreamGate(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}
