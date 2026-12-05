# Interservice shared state.

Files in this directory are the small, deliberately boring pieces of state that
more than one process needs to agree on, and that therefore must not live inside
either process's memory.

Each file is documented at its use site:

- `geocoder-tokens/` — the cross-process lease that keeps outbound geocoder
  traffic inside the configured budget. Read and written by both the Next.js
  server (`apps/web/src/lib/geocoder-gate.ts`) and the FastAPI process
  (`apps/api/app/core/geocoding.py`), which share one bucket so search and
  reverse cannot each spend their own second. In compose this path is the
  `geocoder-gate` volume mounted into `web` and `api`; `GEOCODER_GATE_DIR`
  points at it.

Rules for anything added here:

1. **No secrets.** These files are mounted into containers and may be readable by
   more than one service. Tokens, keys and personal data do not belong here.
2. **No unbounded growth.** Every file must be replaced, not appended to, and the
   store must prune itself.
3. **No dependency on a specific process being alive.** A stale file must always
   fail *closed* (refuse the request) rather than open.
