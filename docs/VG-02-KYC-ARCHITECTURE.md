# VG-02 — Secure KYC Evidence Architecture Specification

**Status:** Closed for M2a implementation (subject to adversarial review in [VG-02-SECURITY-REVIEW.md](./VG-02-SECURITY-REVIEW.md))  
**Baseline:** `origin/main` @ `88f17e90cdb893827e521bb90c7c3ff5754cc0fc` (migrations `0001`–`0009`, HEAD `0009_auth_session_mfa_verified`)  
**Next Migration:** `0010_kyc_evidence_lifecycle`  
**Scope:** All three provider kinds (`mechanic`, `virtual_garage`, `physical_garage`)  
**Author:** Autonomous engineering lead (reconstructed from handoff context, source inspection at `88f17e9`, and the 12 documented blockers; no external OpenCode attachment was present in Git)

---

## 1. Scope & Non-Negotiable Invariants

This architecture replaces the current identifier-only KYC placeholder (`POST /api/v1/providers/{id}/kyc`, demo-only mobile picker in `apps/mobile-provider/app/(app)/kyc.tsx`) with an end-to-end evidence-backed verification pipeline.

1. **Applies uniformly** to `mechanic`, `virtual_garage`, and `physical_garage`.
2. **Server-owned authority:** Clients never supply `storage_key`, `storage_version_id`, `mime_type`, `size_bytes`, `scan_status`, `upload_status`, `is_legacy`, or verification status.
3. **Separate state dimensions:** Review decision (`status`), upload lifecycle (`upload_status`), and malware/integrity lifecycle (`scan_status`) are independent columns — never collapsed into one field.
4. **Evidence-backed verification gate:** `providers.verified = true` requires at least one **non-legacy** KYC document with `status = 'approved'`, `upload_status = 'completed'`, `scan_status = 'clean'`, `storage_version_id IS NOT NULL`, `sha256_hex IS NOT NULL`, and `deleted_at IS NULL`.
5. **Legacy rows are historical only:** Pre-existing identifier-only rows are permanently marked `is_legacy = true`, `upload_status = 'legacy'`, `scan_status = 'legacy'`. Legacy `file_key` values are opaque historical audit strings and are **never** dereferenced.
6. **Canonical taxonomy:** Every status, upload state, scan state, and rejection reason lives in `packages/domain/taxonomy.json` with both English and Tamil (`en`, `ta`) labels.
7. **Dual-database parity:** Alembic migration `0010_kyc_evidence_lifecycle` works on both PostgreSQL 16 + PostGIS and SQLite (`aiosqlite`). PostgreSQL-only triggers and role grants are gated cleanly on `bind.dialect.name == "postgresql"`.
8. **No unapproved external spend or legal fabrication:** Local testing uses MinIO / fake adapter. Production storage target is AWS S3 Mumbai (`ap-south-1`), adapter-configured via environment variables. Retention deletion is disabled by default until owner/legal sign-off.
9. **Session-level admin MFA:** Already implemented on `origin/main` (`0009_auth_session_mfa_verified`, `app/api/deps.py::require_roles`). Admin KYC queue, preview, review, and provider verification endpoints inherit `Depends(require_roles("admin"))` without duplicating MFA logic.

---

## 2. State Dimensions & Canonical Taxonomy

Updates to `packages/domain/taxonomy.json` (both `en` and `ta` labels required):

| Registry | Values |
| --- | --- |
| `kyc_statuses` | `pending`, `approved`, `rejected`, `superseded` |
| `kyc_upload_statuses` | `initiated`, `completed`, `failed`, `expired`, `legacy` |
| `kyc_scan_statuses` | `pending`, `clean`, `infected`, `error`, `legacy` |
| `kyc_rejection_reasons` | `unreadable_document`, `expired_document`, `mismatch_identity`, `wrong_document_type`, `incomplete_document`, `suspected_tampering`, `other` |

### Pure Domain State Machine (`apps/api/app/domain/kyc_state.py`)

No FastAPI or SQLAlchemy imports.

```text
Review status transitions:
  pending  ──► approved   (requires: is_legacy=False, upload_status='completed',
                           scan_status='clean', storage_version_id!=None,
                           sha256_hex!=None, deleted_at=None)
  pending  ──► rejected   (requires: rejection_reason in kyc_rejection_reasons)
  approved ──► superseded (requires: is_legacy=False,
                           superseded_by_document_id pointing to another
                           approved non-legacy evidence-backed document for
                           the same provider, superseded_by_user_id!=None,
                           superseded_at!=None)
  rejected   ──► terminal (no transitions)
  superseded ──► terminal (no transitions)
  legacy     ──► immutable historical record (no transitions)
```

- `pending → superseded` is explicitly forbidden.
- Approving an `infected`, `error`, `pending`-scan, `failed`-upload, `deleted`, or `is_legacy=true` document fails closed with `409 kyc_evidence_not_eligible`.
- Rejecting without a valid canonical `rejection_reason` fails closed with `422 validation_error`.

---

## 3. Resolution Matrix — All 12 Documented Blockers

| # | Blocker | Architecture Resolution |
| --- | --- | --- |
| **1** | Historical reviewer metadata & CHECK constraint | Add `reviewer_user_id_snapshot UUID NULL`, `reviewer_email_snapshot VARCHAR(255) NULL`, and `historical_reviewer_unavailable BOOLEAN NOT NULL DEFAULT FALSE`. Decided legacy rows without a reviewer user ID are backfilled with `historical_reviewer_unavailable = TRUE` (never inventing an identity). New decisions strictly enforce `reviewer_user_id_snapshot IS NOT NULL AND historical_reviewer_unavailable = FALSE`. |
| **2** | Grandfather snapshot enforcement | Add table `kyc_grandfather_snapshot (document_id UUID PRIMARY KEY, provider_id UUID NOT NULL, provider_kind VARCHAR(30) NOT NULL, captured_at TIMESTAMPTZ NOT NULL)`. Migration `0010` populates it once from pre-existing rows joined to `providers`. PostgreSQL trigger `trg_kyc_grandfather_guard` requires exact `(NEW.id, provider.kind)` membership in `kyc_grandfather_snapshot` for any row carrying `is_legacy = TRUE` or `'legacy'` upload/scan state, and makes legacy rows immutable. `REVOKE INSERT, UPDATE, DELETE ON kyc_grandfather_snapshot FROM clutchd_kyc_app`. |
| **3** | Hard storage limits & repeated-POST / version abuse | **Decision: Bounded Server-Streamed Upload** (`POST /api/v1/providers/{provider_id}/kyc/upload`) instead of presigned POST. Reason: the Moto spike proved presigned POST did not enforce checksum or byte-size policy conditions and allowed repeated POSTs to bloat object versions. Streaming through the API in 64 KiB chunks aborts hard at `8_388_608` bytes (8 MiB) with `413 payload_too_large` **before** calling object storage. Per-provider quotas are enforced under `providers` row lock (`FOR UPDATE`): max **10** active/pending documents and max **20** uploads per 24 hours, plus `Idempotency-Key` deduplication. |
| **4** | Exact-version server-side magic-byte MIME validation | Two-stage verification owned explicitly by the API & scanner worker (`app/domain/kyc_media.py`): (1) **API at upload** sniffs the buffered/streamed bytes before writing to storage (allowing only `%PDF-`, JPEG `\xff\xd8\xff`, PNG `\x89PNG\r\n\x1a\n`), computes exact SHA-256, verifies optional `X-Content-SHA256` via `hmac.compare_digest`, writes once with content-type derived from magic bytes, and pins the returned `storage_version_id`. (2) **Scanner worker** downloads the **exact pinned `storage_version_id`**, recomputes SHA-256 (integrity mismatch → terminal `scan_status='error'` + operator alert), re-sniffs magic bytes, and scans with ClamAV. Never trusts HEAD metadata, client MIME, or ETag. |
| **5** | Secure sandboxed admin document preview | Eliminates untrusted cross-origin iframe/cookie complexity by serving **server-side rasterized PNG pages only**. A bounded subprocess rasterizer (CPU/memory/wall-time limits, max 10 pages, max 2000 px longest side, EXIF stripped) converts clean pinned PDF/JPEG/PNG bytes to sanitized PNGs. `GET /api/v1/admin/kyc/{id}/preview/pages/{page}` requires admin + MFA, re-checks `is_legacy=False`, `upload_status='completed'`, `scan_status='clean'`, `deleted_at IS NULL`, `storage_version_id IS NOT NULL`, logs `AuditLog(action='kyc.preview_accessed')`, and returns `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store, private`. Admin UI fetches with credentials and renders `<img src={blobUrl}>` (revoked on unmount). Original PDFs are **never** served inline in the app origin. Conversion failure fails closed with `422 preview_unavailable`. |
| **6** | SQLite-compatible migrations & constraints | Every CHECK constraint uses portable ANSI SQL (`IN (...)`, `IS NOT NULL`, `> 0`, boolean comparisons). Zero `octet_length`, regex, or PG-only operators. Partial unique indexes use `sqlite_where` + `postgresql_where`. PG triggers and role grants execute only when `op.get_bind().dialect.name == "postgresql"`. |
| **7** | Review / verification concurrency | Single global lock order: **always lock `providers` row `FOR UPDATE` FIRST, then `provider_kyc_documents` row(s) `FOR UPDATE`**. Both `review_kyc` and `verify_provider` obey this order, making it impossible to verify a provider against a concurrently rejected or superseded document. |
| **8** | Dedicated PostgreSQL migrator & app roles in CI | Introduce `clutchd_migrator` (owns schema / runs `alembic upgrade head`) and `clutchd_kyc_app` (non-superuser DML role; no write grants on `kyc_grandfather_snapshot`, no DDL). CI adds a dedicated `kyc-pg-roles` job that bootstraps both roles and asserts via pytest that `clutchd_kyc_app` cannot forge grandfather rows, mutate legacy rows, or alter the snapshot table. |
| **9** | Downgrade policy | Migration `0010` downgrade **fails closed** with a clear `RuntimeError` if any row has `status = 'superseded'` or non-legacy `upload_status = 'completed'`, preventing silent lossy collapse of evidence-backed records. On an empty DB (or legacy-only DB), downgrade cleanly removes the new table, trigger, constraints, and columns so CI upgrade → downgrade → re-upgrade passes. |
| **10** | Retention & DPDP erasure policy | Fully configurable settings (`KYC_RETENTION_ENFORCEMENT_ENABLED=false` by default). No document (especially `infected` or `approved` audit evidence) is ever auto-deleted unless the owner activates enforcement with legally approved retention windows. Recommended draft windows are documented in §8 and marked **Pending Legal Review**. |
| **11** | Object storage selection & regional config | Adapter protocol `KycObjectStore` with: (a) `S3KycObjectStore` targeting **AWS S3 Mumbai (`ap-south-1`)** in production and **local MinIO** in CI/integration tests, and (b) `LocalFakeKycObjectStore` for unit tests/dev only. Production `Settings` validator fails closed if `KYC_STORAGE_BACKEND != "s3"`, bucket/region is missing, or `KYC_REQUIRE_VERSIONING` is false. No cloud resources created until owner authorizes. |
| **12** | Retirement of identifier-only submissions | Controlled by `KYC_ALLOW_LEGACY_IDENTIFIER_ONLY` flag (`True` during rollout window before M2d adoption, `False` once mobile update is mandatory). When `False`, `POST /api/v1/providers/{id}/kyc` returns `410 Gone` with error code `kyc_upload_required`. While `True`, compatibility submissions are stored with `is_legacy = False, upload_status = 'initiated', scan_status = 'pending', storage_key = NULL` and returned with `"evidence_required": true`. They **cannot** be approved by `review_kyc` or satisfy the verification gate because both `ck_kyc_evidence_completed` and `kyc_state.py` require `upload_status = 'completed' AND scan_status = 'clean' AND storage_version_id IS NOT NULL`. |

---

## 4. Database Schema Specification (`0010_kyc_evidence_lifecycle.py`)

### 4.1 New Columns on `provider_kyc_documents`

| Column | Type | Nullable | Default | Purpose |
| --- | --- | --- | --- | --- |
| `upload_status` | `VARCHAR(20)` | NO | `'initiated'` | `initiated \| completed \| failed \| expired \| legacy` |
| `scan_status` | `VARCHAR(20)` | NO | `'pending'` | `pending \| clean \| infected \| error \| legacy` |
| `is_legacy` | `BOOLEAN` | NO | `FALSE` | Immutable grandfather marker for pre-`0010` rows |
| `storage_key` | `VARCHAR(255)` | YES | `NULL` | Server-generated `kyc/{provider_id}/{document_id}/{random_hex}` |
| `storage_version_id` | `VARCHAR(128)` | YES | `NULL` | Pinned S3/MinIO object version ID |
| `mime_type` | `VARCHAR(64)` | YES | `NULL` | Server-sniffed MIME (`application/pdf`, `image/jpeg`, `image/png`) |
| `size_bytes` | `INTEGER` | YES | `NULL` | Exact byte count (1 to `8_388_608`) |
| `sha256_hex` | `VARCHAR(64)` | YES | `NULL` | Lowercase hex SHA-256 of uploaded bytes |
| `idempotency_key` | `VARCHAR(80)` | YES | `NULL` | Client-supplied printable-ASCII upload dedupe key |
| `uploaded_by_user_id` | `UUID` FK `users.id` (`SET NULL`) | YES | `NULL` | Actor who uploaded the evidence |
| `uploaded_at` | `TIMESTAMPTZ` | YES | `NULL` | Server timestamp of completed upload |
| `scan_lease_token` | `VARCHAR(64)` | YES | `NULL` | Unique fencing token for active scan worker |
| `scan_leased_until` | `TIMESTAMPTZ` | YES | `NULL` | Lease expiry timestamp |
| `scan_attempts` | `INTEGER` | NO | `0` | Bounded retry counter |
| `scanned_at` | `TIMESTAMPTZ` | YES | `NULL` | Last completed scan timestamp |
| `scan_engine_version` | `VARCHAR(128)` | YES | `NULL` | ClamAV engine + signature database version |
| `scan_error` | `TEXT` | YES | `NULL` | Bounded sanitized error / malware signature name |
| `rejection_reason` | `VARCHAR(40)` | YES | `NULL` | Canonical ID from `kyc_rejection_reasons` |
| `reviewer_user_id_snapshot` | `UUID` | YES | `NULL` | Immutable reviewer ID (survives user deletion) |
| `reviewer_email_snapshot` | `VARCHAR(255)` | YES | `NULL` | Immutable reviewer email at decision time |
| `historical_reviewer_unavailable` | `BOOLEAN` | NO | `FALSE` | Explicit marker only for pre-`0010` decided rows lacking reviewer ID |
| `superseded_by_document_id` | `UUID` FK `provider_kyc_documents.id` (`RESTRICT`) | YES | `NULL` | Replacement evidence document |
| `superseded_by_user_id` | `UUID` FK `users.id` (`SET NULL`) | YES | `NULL` | Admin who superseded the document |
| `superseded_at` | `TIMESTAMPTZ` | YES | `NULL` | Timestamp of supersession |
| `deleted_at` | `TIMESTAMPTZ` | YES | `NULL` | Logical erasure timestamp |
| `deletion_reason` | `VARCHAR(40)` | YES | `NULL` | `retention_expired \| user_erasure \| provider_replaced \| infected_quarantine \| admin_purge` |
| `storage_deleted_at` | `TIMESTAMPTZ` | YES | `NULL` | Confirmed physical version deletion timestamp |

*Existing `file_key` column is retained untouched as an opaque historical column and is never read by upload, scanner, preview, or deletion code.*

### 4.2 New Table: `kyc_grandfather_snapshot`

| Column | Type | Nullable | Notes |
| --- | --- | --- | --- |
| `document_id` | `UUID` | NO | PRIMARY KEY, FK `provider_kyc_documents.id` (`ON DELETE CASCADE` for test teardown; app role has no DELETE) |
| `provider_id` | `UUID` | NO | Provider owning the grandfathered row |
| `provider_kind` | `VARCHAR(30)` | NO | Exact `providers.kind` snapshot at migration time |
| `captured_at` | `TIMESTAMPTZ` | NO | Migration execution timestamp |

### 4.3 Portable CHECK Constraints (ANSI SQL — PG + SQLite)

- `ck_kyc_status`: `status IN ('pending', 'approved', 'rejected', 'superseded')`
- `ck_kyc_upload_status`: `upload_status IN ('initiated', 'completed', 'failed', 'expired', 'legacy')`
- `ck_kyc_scan_status`: `scan_status IN ('pending', 'clean', 'infected', 'error', 'legacy')`
- `ck_kyc_size_bytes`: `size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 8388608)`
- `ck_kyc_scan_attempts`: `scan_attempts >= 0`
- `ck_kyc_reviewer_identity`:
  `status NOT IN ('approved', 'rejected') OR (reviewer_user_id_snapshot IS NOT NULL AND historical_reviewer_unavailable = FALSE) OR (is_legacy = TRUE AND historical_reviewer_unavailable = TRUE)`
- `ck_kyc_rejection_reason`:
  `status <> 'rejected' OR is_legacy = TRUE OR rejection_reason IS NOT NULL`
- `ck_kyc_superseded_fields`:
  `status <> 'superseded' OR (is_legacy = FALSE AND superseded_by_document_id IS NOT NULL AND superseded_at IS NOT NULL)`
- `ck_kyc_evidence_completed`:
  `is_legacy = TRUE OR upload_status <> 'completed' OR (storage_key IS NOT NULL AND storage_version_id IS NOT NULL AND sha256_hex IS NOT NULL AND size_bytes IS NOT NULL AND size_bytes > 0 AND mime_type IS NOT NULL)`
- `ck_kyc_legacy_paired`:
  `(is_legacy = FALSE AND upload_status <> 'legacy' AND scan_status <> 'legacy') OR (is_legacy = TRUE AND upload_status = 'legacy' AND scan_status = 'legacy')`

### 4.4 Unique Index

- `uq_kyc_provider_idempotency`: unique on `(provider_id, idempotency_key)` WHERE `idempotency_key IS NOT NULL` (`sqlite_where` + `postgresql_where`).
- `ix_kyc_scan_queue`: index on `(scan_status, scan_leased_until, created_at)` for bounded scanner claim queries.

### 4.5 PostgreSQL Grandfather Trigger (`trg_kyc_grandfather_guard`)

Runs `BEFORE INSERT OR UPDATE` on `provider_kyc_documents`:
1. If `NEW.is_legacy = TRUE` (or `NEW.upload_status = 'legacy'` or `NEW.scan_status = 'legacy'`):
   - On `INSERT`: look up `(NEW.id, p.kind)` in `kyc_grandfather_snapshot` joined to `providers p ON p.id = NEW.provider_id`. Raise exception if no exact match exists.
   - On `UPDATE`: if `OLD.is_legacy = FALSE`, raise exception (cannot convert a non-legacy row into a grandfathered row). If `OLD.is_legacy = TRUE`, forbid any change to `status`, `upload_status`, `scan_status`, `storage_key`, `storage_version_id`, `file_key`, `is_legacy`, `provider_id`, `document_type`, `identifier_masked`, `reviewer_user_id_snapshot`, `reviewer_email_snapshot`, `historical_reviewer_unavailable`.
2. If `OLD.is_legacy = TRUE` and `NEW.is_legacy = FALSE`, raise exception (cannot un-grandfather a historical row).

---

## 5. Upload Pipeline & Storage Adapter (M2a)

### Endpoint

`POST /api/v1/providers/{provider_id}/kyc/upload`
- Auth: `AuthDep` + `owned_provider(db, provider_id, auth.user_id)` (owner or team member).
- Rate limit: `settings.rate_limit_upload` (`20/minute`; **no `from __future__ import annotations`** in router module if decorated with `@limiter.limit`).
- Request: `multipart/form-data` with fields:
  - `document_type` (canonical `kyc_document_types`)
  - `identifier_masked` (optional, max 40 chars)
  - `file` (UploadFile; streamed in 64 KiB chunks)
- Optional headers:
  - `Idempotency-Key` (1–80 printable ASCII chars)
  - `X-Content-SHA256` (64-char hex or base64 SHA-256 verified with `hmac.compare_digest`)

### Transaction & Storage Flow

1. Validate `document_type`, `identifier_masked`, and `Idempotency-Key`.
2. Acquire `SELECT ... FROM providers WHERE id = :provider_id FOR UPDATE`.
3. Check idempotency: if `(provider_id, idempotency_key)` exists, return the existing document payload (`200 OK`) — never create a duplicate object.
4. Enforce quotas under lock:
   - Active non-deleted documents (`status IN ('pending', 'approved') AND is_legacy = FALSE AND deleted_at IS NULL`) < `kyc_max_active_docs_per_provider` (default `10`).
   - Uploads in last 24h (`created_at >= now - 24h`) < `kyc_max_uploads_per_24h` (default `20`).
   - Otherwise return `429 kyc_upload_quota_exceeded`.
5. Stream `file` into a bounded in-memory / `SpooledTemporaryFile` buffer (max `8_388_608` bytes). Abort immediately with `413 payload_too_large` if size exceeds limit. Reject empty file with `422 invalid_file`.
6. Sniff magic bytes (`app/domain/kyc_media.py`):
   - `%PDF-` → `application/pdf`
   - `\xff\xd8\xff` → `image/jpeg`
   - `\x89PNG\r\n\x1a\n` → `image/png`
   - Anything else → `422 unsupported_media_type`.
7. Compute SHA-256 over exact bytes. If `X-Content-SHA256` provided and does not match (constant-time compare) → `422 checksum_mismatch`.
8. Generate server key: `kyc/{provider_id}/{document_id}/{secrets.token_hex(16)}`. Never include client filename or extension.
9. Call `object_store.put_object(key=..., body=..., content_type=sniffed_mime, sha256_hex=...)`:
   - Returns `PutResult(version_id=..., size_bytes=..., sha256_hex=...)`.
   - If `settings.kyc_require_versioning` and `not result.version_id` → delete object and fail closed with `503 storage_versioning_required`.
10. Persist `ProviderKYCDocument` with `upload_status='completed'`, `scan_status='pending'`, `status='pending'`, `is_legacy=False`, pinned `storage_key` + `storage_version_id` + `sha256_hex` + `size_bytes` + `mime_type` + `uploaded_by_user_id` + `uploaded_at`.
11. If DB commit fails after `put_object`, perform best-effort delete of the exact `(storage_key, storage_version_id)` and enqueue an orphan cleanup record for M2e.

### `KycObjectStore` Protocol

```python
class KycObjectStore(Protocol):
    async def put_object(self, *, key: str, data: bytes, content_type: str, sha256_hex: str) -> StoredObject: ...
    async def get_object_version(self, *, key: str, version_id: str, max_bytes: int) -> bytes: ...
    async def delete_object_version(self, *, key: str, version_id: str) -> None: ...
    async def list_keys(self, *, prefix: str, limit: int = 1000) -> list[StoredObjectRef]: ...
```

- `S3KycObjectStore`: uses `boto3`/`aioboto3` (or `run_in_executor` over `boto3` S3 client with strict timeouts, TLS required, server-side encryption `AES256`, no public ACL). Supports AWS S3 `ap-south-1` and custom `endpoint_url` for local MinIO.
- `LocalFakeKycObjectStore`: deterministic versioned in-memory/tempdir store for dev/unit tests only. Refused by `Settings` when `app_env == "production"`.

---

## 6. Malware Scanner & Durable Lease Worker (M2b)

- Module: `apps/api/app/jobs/scan_kyc.py` and `apps/api/app/jobs/scan_kyc_worker.py` (mirrors `expire_offers.py` pattern).
- Adapter protocol `MalwareScanner`:
  - `ClamAvScanner`: connects to `clamd` via TCP/Unix socket (`INSTREAM` command, `VERSION` command for signature freshness).
  - `FakeMalwareScanner`: dev/test only (detects standard EICAR test string); refused in production.
- **Signature freshness gate:** Before claiming work, query `clamd` `VERSION` and verify signature DB timestamp is within `KYC_SCAN_MAX_SIGNATURE_AGE_HOURS` (default `48`). If stale or `clamd` unreachable, **do not mark any file `clean`** — leave rows `pending` and surface degraded status in `/health/ready` and structured logs.
- **Claiming with lease fencing:**
  1. Select rows where `upload_status = 'completed'`, `is_legacy = FALSE`, `deleted_at IS NULL`, `scan_status = 'pending'`, `scan_attempts < kyc_scan_max_attempts` (default `5`), and `(scan_leased_until IS NULL OR scan_leased_until < now)`.
  2. Set `scan_lease_token = secrets.token_hex(16)`, `scan_leased_until = now + lease_seconds`, `scan_attempts = scan_attempts + 1` under conditional `UPDATE` / `FOR UPDATE SKIP LOCKED`.
- **Scan execution:**
  1. Download exact `(storage_key, storage_version_id)` with hard byte cap (`max_bytes = 8_388_608`).
  2. Recompute SHA-256 and re-sniff magic bytes. On mismatch → fenced update to `scan_status = 'error'`, `scan_error = 'integrity_mismatch'`, `AuditLog` / operator alert log event (terminal; no retry).
  3. Stream bytes to ClamAV.
     - `OK` → fenced update to `scan_status = 'clean'`, `scanned_at = now`, `scan_engine_version = version`, clear lease.
     - `FOUND <sig>` → fenced update to `scan_status = 'infected'`, `scan_error = sanitized_sig`, `scanned_at = now`, clear lease, emit `kyc.infected_detected` audit/log event. Quarantine: infected files are **never** previewable, **never** approvable, and **never** auto-deleted until retention policy permits.
     - Transient scanner failure → clear lease; remain `pending` until `scan_attempts >= max_attempts`, then terminal `scan_status = 'error'`.
- **Fencing check:** Every result update includes `WHERE id = :id AND scan_lease_token = :token AND scan_status = 'pending'`. Stale workers silently abort without clobbering newer state.

---

## 7. Admin Review, Verification Gate & Safe Preview (M2c)

### Lock Ordering

Every mutation that reads or writes KYC eligibility or `providers.verified`:
1. `SELECT * FROM providers WHERE id = :provider_id FOR UPDATE`
2. `SELECT * FROM provider_kyc_documents WHERE provider_id = :provider_id [AND id = :doc_id] FOR UPDATE`

### Admin Endpoints (all under `require_roles("admin")` with session MFA)

- `GET /api/v1/admin/kyc?status=&upload_status=&scan_status=&limit=&offset=`
  - Returns safe metadata only (no `file_key`, no raw `storage_key`). Includes `evidence_eligible: bool`, `preview_available: bool`, `is_legacy: bool`, `rejection_reason`, `reviewer_email_snapshot`, `historical_reviewer_unavailable`, `scan_engine_version`, `scanned_at`.
- `GET /api/v1/admin/kyc/{document_id}/preview`
  - Returns `{page_count, mime_type, size_bytes, sha256_hex}` after re-verifying clean pinned non-legacy evidence and recording `AuditLog(action='kyc.preview_accessed')`.
- `GET /api/v1/admin/kyc/{document_id}/preview/pages/{page}`
  - Runs bounded rasterizer subprocess (`pdftoppm` for PDF / `Pillow` with `Image.MAX_IMAGE_PIXELS` cap for JPEG/PNG, stripping metadata/EXIF), returns `image/png` with:
    - `X-Content-Type-Options: nosniff`
    - `Content-Security-Policy: default-src 'none'; sandbox`
    - `Cache-Control: no-store, private`
    - `Content-Disposition: inline; filename="page.png"`
  - Logs `AuditLog(action='kyc.preview_page_viewed', payload={'page': page})`.
  - Fails closed with `422 preview_unavailable` if rasterizer missing/fails/times out.
- `POST /api/v1/admin/kyc/{document_id}/review`
  - Accepts `status: "approved" | "rejected" | "superseded"`, optional `notes` (max 500), required `rejection_reason` when `rejected`, required `superseded_by_document_id` when `superseded`.
  - Enforces `kyc_state.py` transition rules under `providers → document` lock.
  - Snapshots `reviewer_user_id_snapshot = auth.user_id`, `reviewer_email_snapshot = auth.user.email`, `historical_reviewer_unavailable = False`.
  - Writes `AuditLog(action=f"kyc.{status}", ...)`.
- `POST /api/v1/admin/providers/{provider_id}/verify`
  - Locks `providers` row `FOR UPDATE`, queries count of eligible documents:
    `provider_id = :id AND is_legacy = FALSE AND status = 'approved' AND upload_status = 'completed' AND scan_status = 'clean' AND storage_version_id IS NOT NULL AND sha256_hex IS NOT NULL AND deleted_at IS NULL`.
  - Rejects `verified=True` with `409 kyc_required` if count is 0.

---

## 8. Retention & DPDP Erasure (M2e — Configurable, Non-Destructive by Default)

> [!WARNING]
> **Pending Human / Legal Review.** The durations below are proposed operational defaults only. `KYC_RETENTION_ENFORCEMENT_ENABLED` defaults to `false`, so **no automated deletion runs in production** until the owner and legal counsel approve final windows under India's DPDP Act and tax/law-enforcement obligations.

| Document Category | Proposed Retention Window (Configurable) | Setting |
| --- | --- | --- |
| Incomplete / abandoned (`initiated`, `failed`, `expired`) | 7 days | `KYC_RETENTION_DAYS_INCOMPLETE` |
| Rejected documents | 90 days | `KYC_RETENTION_DAYS_REJECTED` |
| Superseded documents | 180 days | `KYC_RETENTION_DAYS_SUPERSEDED` |
| Approved documents | While provider active + 3 years (tax/audit) | `KYC_RETENTION_DAYS_APPROVED_AFTER_DEACTIVATION` |
| Infected documents | **Hold** (never auto-delete; operator review) | `KYC_AUTO_DELETE_INFECTED = false` |

- **Version-aware deletion worker** (`app/jobs/kyc_retention.py`): deletes exact `(storage_key, storage_version_id)` only after marking `deleted_at` + `deletion_reason`, then records `storage_deleted_at` with durable retry and `AuditLog(action='kyc.storage_deleted')`.
- **Orphan sweeper:** Lists `kyc/` prefix keys older than `24h` not referenced by any `provider_kyc_documents.storage_key`; records dry-run log events when `KYC_RETENTION_ENFORCEMENT_ENABLED=false` and deletes only when explicitly enabled.

---

## 9. Implementation Breakdown (M2a–M2e)

| Slice | Branch / PR Scope | Key Deliverables |
| --- | --- | --- |
| **M2a** | Schema, PG roles, storage adapter & upload | `taxonomy.json` updates, `kyc_state.py`, `kyc_media.py`, migration `0010_kyc_evidence_lifecycle.py`, `services/kyc_storage.py`, `POST /providers/{id}/kyc/upload`, PG role CI job, SQLite + MinIO/fake storage tests |
| **M2b** | Malware scanner & durable worker | `services/kyc_scanner.py`, `jobs/scan_kyc.py`, `jobs/scan_kyc_worker.py`, Compose `clamav` + `scan-kyc` optional profile, signature-freshness health check, lease-fencing & EICAR tests |
| **M2c** | Admin review, verification gate & safe preview | `services/kyc_preview.py` (bounded rasterizer), updated `admin.py` routes & lock ordering, admin web KYC queue/preview UI (EN/TA), Playwright browser security tests, PG review-vs-verify concurrency tests |
| **M2d** | Native Provider KYC upload & retirement | Replace demo picker in `apps/mobile-provider/app/(app)/kyc.tsx` with real camera/doc upload, progress/retry/rejection UI, EN/TA copy, `KYC_ALLOW_LEGACY_IDENTIFIER_ONLY` retirement flag & `410 kyc_upload_required` |
| **M2e** | Retention, deletion & orphan sweeper | `jobs/kyc_retention.py`, version-aware deletion retry, orphan sweeper, dry-run default enforcement tests, retention runbook |
