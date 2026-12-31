# ClutchD 2.0 — Autonomous Progress Log

Updated as milestones verify and advance. Every claim reflects executed commands
or verified GitHub PR/CI state; no skipped or unrun checks are marked passing.

## Active PR Stack (2026-12-31)

| Milestone | PR | Branch | Status |
| --- | --- | --- | --- |
| M0 — Docs reconciliation & baseline | #25 | `docs/m0-reconcile-baseline` | **Merged** (`5bcfc2d`, 14/14 CI green) |
| M1 — VG-02 KYC architecture & security self-review | #26 | `docs/m1-vg02-kyc-architecture` | **Merged** (`7f03a4d`, 14/14 CI green) |
| M2a — VG-02 schema `0010`, PG role isolation, storage adapter, bounded upload | #27 | `feat/m2a-kyc-schema-upload` | **Merged** (`2db9caf`, 14/14 CI green, `--merge`) |
| M2b — ClamAV malware scanner & durable lease worker | #28 | `feat/m2b-kyc-malware-scanner` | **Merged** (`2c82600`, 14/14 CI green, `--merge`) |
| M2c — Admin KYC review, lock gate, safe preview, admin web UI | #29 | `feat/m2c-kyc-admin-preview` | **CI running on `main`** (`37b396d`, 8/14 passed, 0 failed) |
| M2d — Native provider KYC upload & EN/TA status UX | #30 | `feat/m2d-kyc-mobile-upload` | Open (stacked on #29) |
| M2e — Configurable DPDP retention & orphan sweeper | #31 | `feat/m2e-kyc-retention` | Open (stacked on #30) |
| M3 — Physical Garage PATCH, owner-only `payment-summary`, team perms, penalties | #32 | `feat/m3-provider-ops` | Open (stacked on #31; `880f52a`) |
| M4 — Refund hardening (`0011`), manual attestation, IST settlement summary, PG concurrency | #33 | `feat/m4-payments-refund-recon` | Open (stacked on #32; `3478271`) |
| M5 — Notification worker, Compose/systemd, producers, Expo/MSG91/SMTP, Redis WS pub/sub | #34 | `feat/m5-notifications-realtime` | Open (stacked on #33; `d6981d6`) |
| M6 — Admin booking inspection/override, DPDP export/deletion, draft EN/TA legal pages | #35 | `feat/m6-admin-legal` | Open (stacked on #34; `1e9d871`) |
| M7 — Production operations runbooks & launch readiness | (this PR) | `feat/m7-ops-runbooks` | In progress (stacked on #35) |

## Preserved Repository State
- Original checkout `/home/darkdevil/ClutchD-2.0` (`feat/scheduling-dispatch-reliability` @ `c16cda7`, untracked `docs/PHASE-1-1-ARCHITECTURE-ASSESSMENT.md`) was NOT modified, reset, stashed, or cleaned.
- All merges use `--merge` to preserve exact stacked-PR ancestry. No force-pushes used.

## External Dependencies (Pending Owner Action)
- Razorpay sandbox/live keys & webhook secret (for real gateway refund API & live sandbox E2E).
- AWS S3 `ap-south-1` versioned private KYC bucket credentials.
- ClamAV (`clamd` + `freshclam`) production host/sidecar.
- SMTP, India DLT MSG91, and Expo/FCM push credentials.
- Human/legal approval for `/legal/terms`, `/legal/privacy`, `/legal/cancellation` and KYC retention windows (`KYC_RETENTION_ENFORCEMENT_ENABLED=false` by default).
- Physical Android device QA, iOS Simulator QA, and app-store submission metadata.
- Explicit authorization before any staging or production deployment.
