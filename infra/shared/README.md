# Interservice shared state.

Files in this directory are the small, deliberately boring pieces of state that
more than one process needs to agree on, and that therefore must not live inside
either process's memory.

Each file is documented at its use site:

- The geocoder budget now lives in **Redis**, not on a shared filesystem: one
  key (`clutchd:geocoder:budget:upstream`) is reserved atomically by
  `scripts/geocoder-budget.lua`, executed by both the Next.js server
  (`apps/web/src/lib/geocoder-budget.ts`) and the FastAPI process
  (`apps/api/app/core/geocoder_budget.py`). Search and reverse share the bucket,
  so they cannot each spend their own second. `GEOCODER_REDIS_URL` points at the
  instance. Nothing in this directory is needed for it any more.

Rules for anything added here:

1. **No secrets.** These files are mounted into containers and may be readable by
   more than one service. Tokens, keys and personal data do not belong here.
2. **No unbounded growth.** Every file must be replaced, not appended to, and the
   store must prune itself.
3. **No dependency on a specific process being alive.** A stale file must always
   fail *closed* (refuse the request) rather than open.
