# Geocoder operations: the shared Redis budget

This runbook covers the one piece of shared state behind place search and
reverse geocoding: the Redis budget key
`clutchd:geocoder:budget:upstream`. It is written for an operator who has been
paged because map search is returning `503 unavailable`, or who needs to verify
that the web and API tiers really share a budget.

Nothing here logs or asks you to print a customer query or a GPS coordinate.
The only value involved is a millisecond timestamp.

---

## 1. What the budget is

Place search and reverse geocoding go through two ClutchD tiers:

| Tier | Route | Code |
| --- | --- | --- |
| Next.js (canonical, browser-facing) | `GET /api/geocode` | `apps/web/src/lib/geocoder.ts` |
| FastAPI (for deployments that route `/api/*` there) | `GET /api/v1/geocode` | `apps/api/app/core/geocoding.py` |

Both call the same atomic Lua script, embedded byte-for-byte in
`apps/web/src/lib/geocoder-budget.ts` and
`apps/api/app/core/geocoder_budget.py`; the canonical copy is
`scripts/geocoder-budget.lua`. The script reads and writes exactly one key:

```
clutchd:geocoder:budget:upstream
```

The value is the Redis-clock timestamp (epoch milliseconds) of the last
permitted upstream request. There is no TTL: the value is data, not a lease, and
expiry is computed from the timestamp on each claim. A missing key is the only
"first use" state. A present value must be a plain decimal integer; anything
else, or a stamp more than one configured interval in the future, is reported as
`CORRUPT` and the request is refused.

Search and reverse deliberately share one bucket. The public provider meters the
application, not the endpoint, so two buckets would double the allowed rate.

### Requirement

Both tiers must reach the **same Redis instance and logical database**. This is
the only thing that makes the limit application-wide. The compose stack supplies
`REDIS_URL=redis://redis:6379/0` and `GEOCODER_REDIS_URL=redis://redis:6379/0`
to both `web` and `api`. `GEOCODER_REDIS_URL` wins when set; otherwise the
application `REDIS_URL` is used. `memory://` is treated as *not configured*
because it is a per-process store, which is exactly the bug this key replaces.

If a deployment runs multiple web or API replicas, every replica must point at
that one Redis. A per-pod or per-host Redis silently multiplies the provider
rate.

---

## 2. Failure behaviour (fail closed)

| Condition | Budget result | Customer-facing result |
| --- | --- | --- |
| Budget key missing | granted (first use) | normal answer |
| Key holds a valid recent stamp | genuine rate refusal | `429` + `Retry-After`; `map.searchLimited` |
| Key is older than the interval | granted and re-stamped | normal answer |
| Key is malformed, negative, non-integer, or implausibly future | `CORRUPT` refusal | `503`; `{ unavailable: true, degraded: true }`; `map.searchUnavailable` |
| Redis unreachable, timed out, or unconfigured | refusal | `503`; `{ unavailable: true, degraded: true }`; `map.searchUnavailable` |
| Upstream provider fails | no upstream answer | `200` `{ degraded: true }`; local matches remain |

A `429` means "wait for the interval"; a `503` means "the shared budget could
not be consulted". The two are never conflated. In both refusal cases **no
request reaches the provider**, the local provider list still works, the map
still pans, and the customer can still type an address manually. Refusing is
intentional: a limiter that cannot see the shared budget must not invent one.

The value is **not** repaired automatically on `CORRUPT`. Two processes racing a
repair could grant two slots. Repair is an explicit operator action.

---

## 3. Inspect the key safely

Use the Redis instance the stack actually runs. With the compose stack:

```bash
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw GET clutchd:geocoder:budget:upstream
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw TYPE clutchd:geocoder:budget:upstream
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw PTTL clutchd:geocoder:budget:upstream
```

Expected results for a healthy key:

- `TYPE` is `string` (or `none` when the key does not exist yet).
- `PTTL` is `-1` (exists, no expiry) or `-2` (key does not exist).
- `GET` is a 13-digit-ish millisecond timestamp, e.g. `1765000000123`.

Do **not** run `KEYS *`, `SCAN` over the whole keyspace, `FLUSHDB` or
`FLUSHALL` as part of this inspection. Only the exact key above is relevant.

### Compare with Redis's own clock

```bash
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw EVAL "local t=redis.call('TIME'); return tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)" 0
```

The stored value should be no more than one configured interval
(`GEOCODER_MIN_INTERVAL_MS`, default 1000 ms) ahead of this number. A value such
as `9999999999999999` is corrupt by definition.

---

## 4. Verify both tiers use the same Redis

The strongest check is a canary key written by one tier and read by the other.
Do not use the budget key for this; use a separate, disposable key:

```bash
# 1. From the running web container, write a canary.
docker compose -f infra/docker-compose.yml exec web \
  node -e 'const {createClient}=require("redis");(async()=>{const c=createClient({url:process.env.GEOCODER_REDIS_URL||process.env.REDIS_URL});c.on("error",()=>{});await c.connect();await c.set("clutchd:ops:canary:web","ok","EX",60);await c.quit();})()'

# 2. From the running API container, read it back.
docker compose -f infra/docker-compose.yml exec api \
  python -c 'import os,redis; r=redis.Redis.from_url(os.environ.get("GEOCODER_REDIS_URL") or os.environ["REDIS_URL"]); print(r.get("clutchd:ops:canary:web"))'
```

Both commands must print `ok`. Delete only that canary when done:

```bash
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw DEL clutchd:ops:canary:web
```

You can also compare `INFO server`'s `run_id` from both containers. The canary
is stronger because it proves the same database index, not just the same server.

Never print or copy the Redis password into a ticket or shell history. Prefer
`REDIS_URL` from the container environment.

---

## 5. Repair a corrupt budget key (narrow and reversible)

First capture evidence (the stored value, the Redis clock, and the time):

```bash
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw GET clutchd:geocoder:budget:upstream
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw EVAL "local t=redis.call('TIME'); return tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)" 0
```

If the value is malformed or more than one interval in the future, set the
**exact key** to Redis's current time. Doing this atomically in one script
avoids a read-then-write race with a live grant:

```bash
docker compose -f infra/docker-compose.yml exec redis \
  redis-cli --raw EVAL "
    local t = redis.call('TIME')
    local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
    redis.call('SET', KEYS[1], now)
    return now
  " 1 clutchd:geocoder:budget:upstream
```

Why this is safe and narrow:

- It touches only `clutchd:geocoder:budget:upstream`, never another key.
- It preserves the current second's budget: the next request still waits out
  the normal interval instead of being granted immediately.
- It cannot race a concurrent grant: Redis executes the script atomically.
- It does not change ownership, outbox state or any other application data.

Do not `DEL` the key as a "reset": a missing key is first use and briefly allows
an extra upstream call. Do not use `FLUSHDB`, `FLUSHALL`, `KEYS *` or a wildcard
delete. If you need to disable outbound geocoding during an incident, unset
`GEOCODER_UPSTREAM` / `GEOCODER_REVERSE_UPSTREAM` in the web/API environment and
restart those services; that fails closed without touching Redis.

---

## 6. Redis persistence, memory and eviction

The budget key is a single small string and **must not be evicted**. Losing it is
safe in the fail-closed sense (a missing key is first use), but eviction during
normal operation means the application silently loses its rate memory until the
next grant; that can permit an extra provider request. Treat eviction as an
incident, not a cache miss.

- **Maxmemory policy.** Do not use `allkeys-lru` / `allkeys-random` /
  `volatile-*` on an instance shared with this key. Prefer `noeviction` with
  enough headroom, or a dedicated Redis database/instance for the budget.
  `noeviction` still fails closed (the script's `SET` errors and the request is
  refused), but it is safe rather than silently permissive. Monitor
  `used_memory` against `maxmemory` and keep a margin.
- **Persistence.** The compose service runs `redis-server --appendonly yes`.
  Keep AOF enabled (and a backup/RDB policy if your platform requires it).
  Restoring an older timestamp can permit one extra request; it cannot bypass
  the provider policy for long because the next claim re-stamps the key.
- **No TTL.** `PTTL` must stay `-1`. Do not add an expiry to the budget key: the
  Lua script relies on an absent key meaning "first use", and an expiring key
  would turn a live budget into periodic first-use grants.
- **Shared instance.** If the application Redis is also a cache, see the
  eviction warning above. The safest shape is a Redis instance (or logical DB)
  whose eviction policy is compatible with a durable one-key budget.

---

## 7. Monitoring and detection

The repository does **not** provision a metrics backend, Prometheus exporter or
alerting rules. What it does provide is structured, location-free logging from
both tiers. Do not assume an alert exists until your deployment platform has a
rule attached to these events.

### What the application emits

API (JSON logs on stdout, `apps/api/app/core/logging.py`):

```json
{
  "level": "WARNING",
  "logger": "clutchd.geocoding.budget",
  "message": "geocoder_budget_degraded",
  "event": "geocoder_budget_degraded",
  "reason": "unavailable",
  "path": "/api/v1/geocode"
}
```

`reason` is `unavailable` for a connection/timeout/unconfigured budget and
`corrupt` for an unreadable or implausible stored value. No query, coordinate,
key value or exception text is included.

Web (Next.js server console, `apps/web/src/lib/geocoder-budget.ts`):

```
geocoder_budget_degraded { event: 'geocoder_budget_degraded', reason: 'unavailable' | 'corrupt', path: '/api/geocode' }
```

### Suggested detection (wire these in your log platform)

These are examples, not pre-provisioned alerts:

- **Repeated budget failure.** Alert when `event:geocoder_budget_degraded`
  appears more than a handful of times in five minutes for either service, or
  when either `reason` is sustained. A single event can be a transient Redis
  blip; sustained events mean the shared budget is down or the key is corrupt.
- **Abnormal 429 volume.** Count `429` responses for `/api/geocode` and
  `/api/v1/geocode` at the edge or in the access log. A small, steady rate is
  normal (the provider allows one request per second application-wide). A spike
  well above baseline can mean a client is retrying aggressively, a cache is
  cold, or multiple deployments are not sharing one Redis. The repo does not
  currently enable Caddy access logs; enable them (or the platform's equivalent)
  before relying on this signal.
- **503 volume.** Any sustained `503` on geocode routes is the infrastructure
  case above. Pair it with the `geocoder_budget_degraded` event to distinguish a
  budget outage from an upstream provider failure (the latter is a `200`
  `degraded` answer and does not produce this event).
- **Redis health.** Monitor `PING`, `used_memory`/`maxmemory`, evicted-keys
  count and AOF last-write status. A rising evicted-keys count on a shared cache
  is a warning for this key even if Redis is otherwise healthy.

### Do not

- Do not add alert rules that are only documented here and claim they run.
- Do not log query text, coordinates, `GET` values or raw Redis exceptions.
- Do not sample the budget key by printing it in a dashboard visible to support
  staff; the timestamp is benign, but keep the inspection path narrow anyway.

---

## 8. Recovery verification

After a repair or a Redis restart:

1. `redis-cli PING` returns `PONG`.
2. The exact key exists as a string with `PTTL -1`, and its value is within one
   interval of Redis's clock (section 3).
3. The canary check in section 4 still succeeds from both tiers.
4. One controlled search from a browser or test client returns `200` with
   results (or an empty `200` result set), not `503`.
5. A second immediate search returns `429` with a bounded `Retry-After` — this
   proves the budget is shared and enforcing again.
6. The web and API logs stop emitting `geocoder_budget_degraded`.
7. The map still lists local providers and can set a pin while geocoding is
   unavailable; confirm this was true during the incident too.

If step 5 does not happen, the tiers are not sharing the budget. Re-check
section 4 and each service's `GEOCODER_REDIS_URL` / `REDIS_URL`.

---

## 9. Deployment requirements

- Set a real `GEOCODER_CONTACT_URL` (or `GEOCODER_USER_AGENT`) owned by the
  deployment. Without it the web/API tier refuses to call out by design.
- Use a licensed or self-hosted geocoder in production. The public Nominatim
  instance is development-only: it forbids autocomplete and allows one request
  per second. Proxying does not anonymise the query or coordinates.
- Give web and API the same Redis, and give that Redis an eviction policy that
  cannot drop the budget key (`noeviction` or dedicated instance/database).
- Keep AOF (or equivalent) on, monitor memory headroom, and alert on the
  structured events in section 7 in whatever platform actually runs.
- Tile licensing is separate from geocoding: `MAP_TILE_UPSTREAM` defaults to the
  public OSM tile server for development; production needs a licensed tile plan
  and correct attribution.
