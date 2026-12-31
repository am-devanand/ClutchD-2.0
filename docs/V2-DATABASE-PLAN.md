# V2 Database Plan

**Engine:** PostgreSQL 16 + PostGIS 3.4 in production and Docker. SQLite
(`aiosqlite`) is used only for the test suite and must remain portable.

**Authority:** `apps/api/migrations/versions/0001_initial.py` is the single
initial migration. Models under `apps/api/app/models/` and the migration are
kept in sync; `alembic check` must report no drift before a migration commit.

---

## 1. Conventions

- Primary keys are UUIDs (`uuid.uuid4`), except type-specific detail tables
  which use `provider_id` as their primary key.
- `created_at`/`updated_at` are timezone-aware UTC (`TIMESTAMPTZ` in
  PostgreSQL).
- Foreign keys are explicit about deletion: `CASCADE` for owned children,
  `RESTRICT` where history must survive (bookings, payments), `SET NULL` for
  optional reviewers/actors.
- **Money is `INTEGER` paise.** No `FLOAT`, `NUMERIC` rupees or currency
  strings in arithmetic. The only non-integer money field is none.
- Distances are `FLOAT` metres/kilometres for display; fees are integer paise.
- Tax is stored as basis points (`gst_rate_bp = 1800`) plus the resolved
  `gst_paise`.
- Enumerations are short strings validated in the domain layer, not PostgreSQL
  enums, so adding a value does not require a type migration. `taxonomy.json`
  is the single vocabulary source.
- No raw document bytes, full government identifiers or secrets are stored.

---

## 2. Table catalogue

### 2.1 Identity and security

| Table | Key columns | Constraints / notes |
| --- | --- | --- |
| `users` | `email`, `phone`, `full_name`, `password_hash`, `locale`, `is_active`, `mfa_secret_encrypted`, `mfa_enabled` | unique email, unique phone (nullable), Argon2id hash, encrypted TOTP |
| `role_assignments` | `user_id`, `role`, `granted_at` | `UNIQUE(user_id, role)`, cascade on user delete |
| `auth_sessions` | `user_id`, `family_id`, `refresh_hash`, `mfa_verified`, `user_agent`, `ip_address`, `expires_at`, `revoked_at`, `revoked_reason`, `replaced_by_id` | unique `refresh_hash`; indexes on user, family, expiry; `mfa_verified` set only by a TOTP-completed login, preserved by rotation, defaults `false` (legacy rows never upgraded) |
| `password_reset_tokens` | `user_id`, `code_hash`, `attempts`, `expires_at`, `used_at` | hash only, no plaintext code |

Roles are additive: `customer`, `mechanic`, `virtual_garage`,
`physical_garage`, `admin`. Registration grants `customer`; provider roles are
granted when the provider is created.

### 2.2 Providers

| Table | Key columns | Constraints / notes |
| --- | --- | --- |
| `providers` | `owner_user_id`, `kind`, `display_name`, `status`, `verified`, `available`, `penalized`, `rating`, `rating_count`, `base_lat`, `base_lon`, `address_line`, `city`, `phone`, `upi_id`, `description` | `UNIQUE(owner_user_id, kind)`; indexes on kind/status/verified/available/owner |
| `provider_members` | `provider_id`, `user_id`, `member_role` | `UNIQUE(provider_id, user_id)` |
| `provider_expertise` | `provider_id`, `expertise_id` | `UNIQUE(provider_id, expertise_id)`; id validated against taxonomy |
| `provider_services` | `provider_id`, `service_id`, `base_price_paise` | `UNIQUE(provider_id, service_id)`; base price optional |
| `provider_kyc_documents` | `provider_id`, `document_type`, `identifier_masked`, `file_key` (legacy opaque), `status`, `upload_status`, `scan_status`, `is_legacy`, `storage_key`, `storage_version_id`, `mime_type`, `size_bytes`, `sha256_hex`, `idempotency_key`, `uploaded_by_user_id`, `uploaded_at`, `scan_lease_token`, `scan_leased_until`, `scan_attempts`, `scanned_at`, `scan_engine_version`, `scan_error`, `rejection_reason`, `reviewed_by_user_id`, `reviewer_user_id_snapshot`, `reviewer_email_snapshot`, `historical_reviewer_unavailable`, `reviewed_at`, `superseded_by_document_id`, `superseded_by_user_id`, `superseded_at`, `deleted_at`, `deletion_reason`, `storage_deleted_at`, `notes` | VG-02 evidence lifecycle (`0010_kyc_evidence_lifecycle`); ANSI CHECKs + `uq_kyc_provider_idempotency` + PG `trg_kyc_grandfather_guard` |
| `kyc_grandfather_snapshot` | `document_id` (PK, FK), `provider_id`, `provider_kind`, `captured_at` | Immutable snapshot of pre-`0010` rows eligible for legacy flags; write-revoked from `clutchd_kyc_app` |
| `virtual_garage_details` | `provider_id` (PK), `storage_capacity`, `access_hours`, `pickup_available` | one row per virtual garage |
| `physical_garage_details` | `provider_id` (PK), `bay_count`, `opening_hours` | one row per physical garage |

`kind` is one of `mechanic`, `virtual_garage`, `physical_garage`. One account
may own one provider of each kind (requirement: one account, multiple
capabilities).

### 2.3 Customers and vehicles

| Table | Key columns | Constraints / notes |
| --- | --- | --- |
| `vehicles` | `owner_user_id`, `make`, `model`, `year`, `fuel_type`, `transmission`, `colour`, `plate_normalized`, `odometer_km`, `nickname` | `UNIQUE(owner_user_id, plate_normalized)`; index on plate |

`plate_normalized` is the canonical form produced by
`domain/plate.py`/`packages/domain/src/plate.ts`; display formatting is
separate. A vehicle is owned by exactly one customer; soft deletion is not
used — deleting a vehicle with bookings is blocked by `RESTRICT`.

### 2.4 Bookings and dispatch

| Table | Key columns | Constraints / notes |
| --- | --- | --- |
| `bookings` | `customer_id`, `vehicle_id`, `provider_id`, `status`, `issue_tag`, `service_id`, `description`, `client_request_id`, `location_lat`, `location_lon`, `address`, `scheduled_at`, `assigned_at`, `started_at`, `completed_at`, `cancelled_at`, `cancelled_by`, `cancel_reason`, money breakdown | `RESTRICT` on customer/vehicle, `SET NULL` on provider; index on status/customer/provider; `UNIQUE(customer_id, client_request_id)` when non-null |
| `booking_offers` | `booking_id`, `provider_id`, `status`, `score`, `distance_m`, `expires_at`, `responded_at` | `UNIQUE(booking_id, provider_id)`; indexes on booking/provider/status |
| `booking_events` | `booking_id`, `actor_user_id`, `actor_role`, `from_status`, `to_status`, `event_type`, `note`, `created_at` | append-only timeline; index on booking/created |

Booking money columns (all integer paise):

```
service_paise
distance_m, distance_km, distance_rate_paise_per_km, distance_fee_paise
convenience_fee_paise
cancellation_fee_paise
subtotal_paise
gst_rate_bp, gst_paise
total_paise
currency (INR)
```

The breakdown is written only by `domain/pricing.py` through
`services/bookings.py`; no endpoint accepts these fields.

`client_request_id` is optional and purely an idempotency key for a retried
create. The unique `(customer_id, client_request_id)` constraint (when
non-null) means two concurrent requests with the same id cannot open two jobs;
the loser of the race rolls back and returns the existing booking. It is never
used as a price, status or provider hint.

### 2.5 Payments, reviews and messaging

| Table | Key columns | Constraints / notes |
| --- | --- | --- |
| `payments` | `booking_id`, `method`, `status`, `amount_paise`, `currency`, `gateway_order_id`, `gateway_payment_id`, `gateway_amount_paise`, `gateway_currency`, `gateway_captured_at`, `manual_reference`, `manual_reference_normalized`, `manual_reconciliation_required`, `idempotency_key`, `failure_reason`, `captured_at`, `refunded_at` | CHECK on `status`/`method`; unique idempotency key; **partial unique** `(booking_id)` over `created/pending/captured`; **partial unique** non-null gateway order/payment ids; **partial unique** non-null `manual_reference_normalized`; `RESTRICT` on booking |
| `payment_webhook_events` | `event_id`, `event_type`, `gateway_order_id`, `gateway_payment_id`, `status`, `outcome`, `attempts`, `last_seen_at`, `processed_at` | CHECK on `status`; unique `event_id`; durable Razorpay dedupe; bounded unmatched-order retry bookkeeping; stores ids only, never the payload |
| `payment_checkout_sessions` | `payment_id`, `booking_id`, `customer_id`, `token_hash`, `method`, `amount_paise`, `currency`, `expires_at`, `consumed_at`, `created_at` | unique `token_hash` (SHA-256 hex only, raw token never stored); CHECK `method = 'razorpay'` and `amount_paise > 0`; FKs with `CASCADE`; indexes on payment/booking/customer/expiry; single-use 15-minute capability for the native hosted checkout bridge |
| `reviews` | `booking_id`, `customer_id`, `provider_id`, `rating`, `comment` | `UNIQUE(booking_id)` — one review per booking |
| `notifications` | `user_id`, `type`, `title`, `body`, `booking_id`, `read_at` | indexes on user/created |
| `device_tokens` | `user_id`, `token`, `platform`, `enabled`, `last_seen_at` | unique token; delivery not implemented |
| `audit_logs` | `actor_user_id`, `action`, `entity_type`, `entity_id`, `ip_address`, `payload` (JSON) | indexes on actor/action/entity/created |
| `deployment_identity` | singleton `id = 1`, `environment`, `initialized_at`, `initialized_by` | CHECK `id = 1` and `environment IN ('staging','production')`; written once on a newly provisioned database by `app.cli.init_deployment_identity`, never updated; the first-admin bootstrap requires a `staging` row as an independent guard against a command-line `DEPLOYMENT_ENV` override |
| `outbox_events` | `topic`, `payload` (JSON), `dedupe_key`, `attempts`, `available_at`, `published_at`, `last_error` | transactional-outbox seam; indexes on topic/available_at; **partial unique** `dedupe_key` over non-null values so one financial incident cannot create duplicate instructions |

`payments.amount_paise` is copied from `bookings.total_paise` server-side. It
is never accepted from the client (V1 issue P-2).

#### Payment lifecycle

`created → pending → captured` is the successful path. `failed` and `cancelled`
are terminal attempts that release the single active slot, so the customer can
retry with a new attempt. `refund_pending` and `refunded` are reconciliation
states.

The partial unique index `uq_payments_active_booking` allows at most one
`created`/`pending`/`captured` row per booking. `refund_pending` is deliberately
excluded: if the gateway confirmed an extra or late charge while a legitimate
payment already holds the slot, the extra charge is recorded beside it for an
operator to refund. A successful capture completes the booking and writes one
`booking.completed` outbox event; a charge that cannot be settled writes a
durable `payment.refund_required` or `payment.reconciliation_required` outbox
event instead. A pure gateway-identifier conflict writes
`payment.gateway_id_conflict` because it is not proof of a second collection.

`payments.amount_paise`/`currency` are the invoice values copied at intent
time. `gateway_amount_paise`/`gateway_currency`/`gateway_captured_at` are the
values the gateway independently reported at capture, retained even when they
disagree with the invoice. Refund/reconciliation payloads act on the gateway
values; the expected invoice values stay alongside them. Legacy rows whose
gateway amount was never recorded keep `gateway_amount_paise = NULL`,
`manual_reconciliation_required = true`, and use the expected invoice amount
explicitly marked `amount_source: "invoice_expected"`.

#### Hosted checkout sessions

`payment_checkout_sessions` is a short-lived, single-use browser capability
bound to one server-created Razorpay intent. `token_hash` stores only the
SHA-256 hex digest of a 256-bit token; the raw token exists only in the
`/pay#t=...` URL returned once to the authenticated native app. Each row copies
`amount_paise`/`currency` as a snapshot so the public exchange can reject an
invoice that changed after the link was issued. `expires_at` is 15 minutes from
creation; `consumed_at` records atomic consumption. The exchange locks booking,
then payment, then the session row, revalidates the binding and live state, and
stamps `consumed_at`. Rotating to a fresh token consumes older unused rows for
the same payment rather than trying to recover an unrecoverable raw token. The
row never participates in pricing or capture; the signed webhook remains the
only capture authority.

Refund and reconciliation instructions are idempotent per actual gateway
charge, not per webhook event id. `outbox_events.dedupe_key` is
`<topic>:charge:<gateway_payment_id>` (falling back to the payment id when no
gateway id exists) and is enforced by `uq_outbox_events_dedupe_key`. Therefore
`payment.captured` followed by `order.paid` for the same charge produces one
instruction, while a genuinely different gateway charge gets its own row. A
manual UPI/bank reference is stored exactly as entered and also in a normalised
form (casefold plus collapsed whitespace). The partial unique index
`uq_payments_manual_reference_normalized` allows at most one non-null normalised
reference, so one real transfer cannot settle two payments. A replay of the same
reference on the same settled payment stays idempotent; a different reference,
or the same reference on another payment, produces a durable conflict instead of
overwriting evidence. A signed webhook for an unknown order is retried for at
most eight deliveries or fifteen minutes, then becomes a terminal
`unknown_order` event with durable outbox evidence rather than retrying forever.
A second charge that arrives after the row is already `refund_pending` is
recorded as extra-charge evidence and never overwrites the original gateway id,
amount, currency or capture timestamp.

Legacy migration repair keeps at most one legitimate captured payment per
booking. Additional captured rows become `refund_pending` (never `failed`),
preserve their payment/booking/gateway identifiers, and get a durable outbox
event. The retained settlement also gets a
`payment.reconciliation_required` event when its real gateway amount is unknown
or differs from the invoice; the migration never invents a gateway amount.
Duplicate gateway identifiers may be released to satisfy the unique indexes
only after a `payment.gateway_id_conflict` event records the original
identifier and both database references.

Operators can list the queue through
`GET /api/v1/admin/payments/reconciliation` (admin only), or with the
equivalent database queries. The primary query starts from the outbox so a
refund instruction is never hidden just because the payment row is still
`captured` (for example a cash-settled booking that later receives an extra
gateway charge):

```sql
-- One row per durable financial instruction, regardless of payment status.
SELECT o.id AS outbox_id,
       o.topic,
       o.dedupe_key,
       o.payload,
       o.created_at AS instruction_created_at,
       o.published_at,
       p.id AS payment_id,
       p.booking_id,
       p.status,
       p.gateway_payment_id,
       p.gateway_amount_paise,
       p.gateway_currency,
       p.manual_reconciliation_required
FROM outbox_events o
LEFT JOIN payments p
  ON p.id::text = o.payload->>'payment_id'
WHERE o.topic IN (
        'payment.refund_required',
        'payment.reconciliation_required',
        'payment.manual_settlement_conflict'
      )
ORDER BY o.created_at DESC;
```

That query returns one row per outbox event: the `payments` join is on the
primary key, so it never multiplies instructions, and a payment may legitimately
have more than one distinct instruction (one per real gateway charge or manual
conflict).

Some legacy or manually flagged payments have no outbox instruction at all.
List those separately so they are not lost by the outbox-first query:

```sql
-- Flagged/refund-pending payments with no refund or reconciliation instruction.
SELECT p.id, p.booking_id, p.status, p.gateway_payment_id,
       p.gateway_amount_paise, p.gateway_currency,
       p.manual_reconciliation_required, p.failure_reason, p.created_at
FROM payments p
WHERE (p.manual_reconciliation_required
       OR p.status IN ('refund_pending', 'refunded'))
  AND NOT EXISTS (
      SELECT 1
      FROM outbox_events o
      WHERE o.payload->>'payment_id' = p.id::text
        AND o.topic IN (
              'payment.refund_required',
              'payment.reconciliation_required'
            )
  )
ORDER BY p.created_at DESC;
```

The endpoint and queries are read-only; none of them performs a refund.

**Refund limitation:** the application records that a refund is required and
persists the gateway identifiers and actual collected amount. It does not call
the refund API, does not set `refunded_at`, and must never be described as
having refunded money. Refund execution is a documented next phase.

---

## 3. Relationships (simplified)

```
users 1─* role_assignments
users 1─* auth_sessions
users 1─* vehicles
users 1─* providers (owner)
users *─* providers (provider_members)

providers 1─* provider_expertise
providers 1─* provider_services
providers 1─* provider_kyc_documents
providers 1─1 virtual_garage_details
providers 1─1 physical_garage_details

bookings *─1 users (customer)
bookings *─1 vehicles
bookings *─0..1 providers
bookings 1─* booking_offers
bookings 1─* booking_events
bookings 1─* payments
payments 1─* payment_checkout_sessions
bookings 1─* payment_checkout_sessions
bookings 1─0..1 reviews

users 1─* notifications
users 1─* device_tokens
users 1─* audit_logs (actor)
```

---

## 4. Indexes and geography

Beyond primary/foreign-key indexes:

- `ix_providers_geog` — GiST on
  `geography(ST_SetSRID(ST_MakePoint(base_lon, base_lat), 4326))`.
- `ix_bookings_geog` — GiST on
  `geography(ST_SetSRID(ST_MakePoint(location_lon, location_lat), 4326))`.
- Partial/plain indexes on `providers.kind/status/verified/available`,
  `bookings.status`, `booking_offers.status/expires_at` (expiry queries),
  `auth_sessions.expires_at/family_id`, `payment_webhook_events.event_id/status`,
  and `payment_checkout_sessions.payment_id/booking_id/customer_id/expires_at`
  plus the unique `token_hash`.
- Partial unique indexes on `payments`: one active/settled row per booking, and
  non-null `gateway_order_id`/`gateway_payment_id` uniqueness. They replaced the
  non-unique gateway lookups from `0001_initial`.
- Partial unique index `uq_outbox_events_dedupe_key` over non-null
  `outbox_events.dedupe_key`, making refund/reconciliation instructions
  idempotent per gateway charge at the database level.
- CHECK constraints enforce the payment lifecycle values
  (`created/pending/captured/failed/cancelled/refund_pending/refunded`), the
  payment methods (`razorpay/cash/qr`) and webhook event statuses
  (`pending/processed/ignored`). Their exact names are
  `ck_payments_status_valid`, `ck_payments_method_valid` and
  `ck_payment_webhook_events_status_valid`; the migration uses `op.f(...)` so
  the naming convention cannot double the prefix.
- Functional indexes are created only when the dialect is PostgreSQL; SQLite
  tests skip them, so no `geoalchemy2` types are imported by models.
- The scheduled dispatch/expiry change (PR #8) adds no index. The sweep's
  candidate filter uses the existing `ix_bookings_status` and
  `ix_booking_offers_booking_id`; the added cutoff predicate
  (`scheduled_at IS NULL OR scheduled_at <= now + TTL`) is a comparison on rows
  already selected by status/offer existence, and the support query is a
  per-candidate `EXISTS`. A composite `(status, scheduled_at)` index was
  considered but not justified at the current data volume; re-evaluate if the
  candidate scan becomes measurable.

Search uses a bounding box/radius filter in SQL where possible and falls back
to haversine in `domain/geo.py`; the pure Python path is what unit tests cover.

---

## 5. Data integrity rules

1. A booking can only be assigned to a provider of an eligible kind/expertise;
   enforced in the service and covered by tests.
2. A booking has at most one accepted offer; competing offers are declined in
   the same transaction as accept.
3. A review requires a completed booking owned by the caller; duplicate reviews
   are blocked by the unique constraint and return 409.
4. A payment's amount must equal the booking total at intent creation and again
   at capture, together with the currency. Capture locks the booking and payment
   rows (booking first), allows only `created`/`pending` to settle, and refuses
   a second payment for a booking that already has a captured one. A gateway
   charge that arrives late or duplicates is stored as `refund_pending` and
   queued for refund/reconciliation; it is never counted as settled. The
   gateway-reported amount/currency/ids are persisted even on mismatch, and a
   stale active intent is cancelled and re-minted when the invoice changes.
   A settled/reconciliation-required intent can never be resumed as a live
   payment. A normalised manual UPI/bank reference can settle at most one
   payment; the partial unique index is the concurrency authority, while a
   same-reference replay on the same settled payment remains idempotent.
5. Role assignments are additive and unique per `(user, role)`.
6. Provider KYC documents never store raw bytes or complete document numbers.
7. Deleting a user cascades sessions/roles/vehicles/tokens but is restricted by
   bookings and payments, preserving financial history.

---

## 6. Money and rounding

- Inputs and outputs are integer paise. `₹1 = 100 paise`.
- Distance is rounded to two decimal kilometres (10 m) before multiplying.
- Fee rounding uses `Decimal(...).quantize(Decimal("1"), ROUND_HALF_UP)`.
- GST is computed on the subtotal with `percentage_bp`, which multiplies by
  basis points and rounds half-up.
- Display conversion happens only at the edge (`formatMoney`) and never feeds
  back into storage.
- The quote stores the policy values used (`gst_rate_bp`,
  `distance_rate_paise_per_km`) for auditability.

---

## 7. Migration policy

- `0001_initial` created the full foundation schema; it is immutable once
  applied. `0004_manual_reference_retry` adds the normalised manual-reference
  column and partial unique index, repairs historical duplicates before the
  index is created, and adds webhook retry bookkeeping; its downgrade removes
  only those additions and leaves duplicate-report outbox history intact.
  `0005_duplicate_reference_reason` is a data-only, reversible backfill: it sets
  `payments.failure_reason = "duplicate_manual_reference"` on rows that have a
  durable duplicate report and are still flagged for manual reconciliation. The
  value already exists in the canonical taxonomy and `failure_reason` has no
  CHECK constraint, so no new enum or column is introduced.
  `0006_booking_client_request` adds the nullable booking idempotency key and
  its unique constraint; its downgrade removes only those two objects.
  `0007_payment_checkout_sessions` adds the hashed single-use checkout-capability
  table with its FKs, unique token hash, CHECK constraints and indexes; its
  downgrade drops only that table.
  `0008_deployment_identity` adds the singleton database-identity table. It is
  created empty on purpose: a new database has no identity until the one-time
  initialisation command runs, and the bootstrap fails closed while it is
  missing. Its downgrade drops only that table.
  `0009_auth_session_mfa_verified` adds the per-session MFA assurance flag,
  backfilled `false` for every existing session. Its downgrade drops the
  column; re-upgrading backfills `false` again, so trust is never restored.
- PostgreSQL-only steps run in dependency order: `CREATE EXTENSION postgis`
  first, application tables next, the two functional GiST indexes last. An
  index cannot be created before the table it indexes.
- Constraint names must differ from their table name: PostgreSQL keeps tables
  and constraints in one namespace (`provider_expertise_unique`, not
  `provider_expertise`).
- `migrations/env.py` filters the objects the database owns out of
  autogenerate: the `spatial_ref_sys` table and `ix_providers_geog` /
  `ix_bookings_geog`, which are maintained as raw SQL. Everything else must
  still match the models.
- PostGIS is a database-level infrastructure dependency, not application
  state. `upgrade` installs it with `CREATE EXTENSION IF NOT EXISTS postgis`;
  `downgrade` removes application tables and their GiST indexes but leaves the
  extension installed. It may have been provisioned by a DBA or shared with
  other schemas, so migrations never drop it and never use `CASCADE`.
- Each environment needs a dedicated database (or schema) for ClutchD. The
  migration role must be allowed to run `CREATE EXTENSION postgis`, or a DBA
  must pre-install PostGIS in the target database. The disposable databases
  used by the migration tests inherit PostGIS from the `postgis/postgis`
  server image.
- New changes: `alembic revision --autogenerate -m "..."`; review the generated
  file (Alembic misses functional indexes and enum/string check intent).
- Run `alembic upgrade head` against PostgreSQL, then
  `alembic check` (must be clean) and the SQLite test suite. The CI
  `migrations` job does this on `postgis/postgis:16-3.4` from an empty database,
  then `downgrade base`, asserts table/index teardown and extension retention,
  re-upgrades and checks again; `make verify-migrations` runs the same lifecycle
  locally via `TEST_POSTGRES_URL` (and fails if the variable is unset).
- Destructive changes require a two-step migration (add → backfill → switch →
  drop) and a note in `docs/MIGRATION-LOG.md`.
- Never edit an applied migration; never deploy a migration that has not been
  replayed from an empty database.
- PostGIS statements are guarded by dialect so SQLite can create the same
  logical schema.

---

## 8. Retention and privacy

- Bookings and payments are financial history: retain; do not cascade from
  users.
- Auth sessions: expired/revoked rows can be pruned after the refresh TTL.
- Password reset tokens: prune after expiry; only hashes exist.
- Audit logs: retain for admin accountability.
- KYC: store masked identifiers and object keys; delete the object when the
  provider is removed, keep the review record.
- Backups must be encrypted; no credentials in the database beyond Argon2id
  hashes, refresh hashes and encrypted TOTP secrets.

---

## 9. Deliberately deferred tables

Not scaffolded, to avoid dead schema: marketplace products/sellers/fitment,
fleet, warranty claims, certifications, disputes/tickets, payout ledger,
settlement batches, chat messages, referral codes. Each will get its own
migration when the feature is built and tested.

---

## 10. Verification checklist

```bash
cd apps/api
.venv/bin/alembic upgrade head        # PostgreSQL
.venv/bin/alembic check               # no model drift
.venv/bin/pytest -q                   # SQLite portability + business rules
```

The test suite builds the schema from SQLAlchemy metadata against SQLite
(`Base.metadata.create_all`) and exercises the business rules; keeping the
models and `0001_initial` in sync is a review requirement (`alembic check`).
The PostgreSQL/PostGIS migration path is run by the Docker Compose `migrate`
service. Results are recorded in `docs/MIGRATION-LOG.md`.
