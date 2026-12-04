import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";
import {
  amountInputFromPaise,
  bookingHref,
  classifyQrFailure,
  investigationCategory,
  investigationState,
  investigationTone,
  isPresent,
  loadSection,
  parseAmountToPaise,
  payloadEntries,
  reconciliationMismatch,
  shouldRefreshQrQueue,
  validateQrSettlement,
} from "../src/lib/admin.ts";

test("one failed admin section does not reject the other sections", async () => {
  const failing = Promise.reject(new Error("stats unavailable"));
  const working = Promise.resolve({ users: 12 });

  const [stats, kyc] = await Promise.all([
    loadSection(() => failing),
    loadSection(() => working),
  ]);

  assert.equal(stats.data, null);
  assert.ok(stats.error instanceof Error);
  assert.deepEqual(kyc.data, { users: 12 });
  assert.equal(kyc.error, null);
});

test("a failed section can be retried without touching other sections", async () => {
  let attempts = 0;
  const loader = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("temporary");
    return { ok: true };
  };

  const first = await loadSection(loader);
  const second = await loadSection(loader);

  assert.equal(attempts, 2);
  assert.equal(first.data, null);
  assert.deepEqual(second.data, { ok: true });
  assert.equal(second.error, null);
});

test("reconciliation mismatch only reports real gateway evidence", () => {
  assert.deepEqual(
    reconciliationMismatch({
      amount_paise: 100_000,
      currency: "INR",
      gateway_amount_paise: null,
      gateway_currency: null,
    }),
    { amount: false, currency: false, differencePaise: null },
  );

  assert.deepEqual(
    reconciliationMismatch({
      amount_paise: 100_000,
      currency: "INR",
      gateway_amount_paise: 100_000,
      gateway_currency: "INR",
    }),
    { amount: false, currency: false, differencePaise: 0 },
  );

  assert.deepEqual(
    reconciliationMismatch({
      amount_paise: 100_000,
      currency: "INR",
      gateway_amount_paise: 150_000,
      gateway_currency: "USD",
    }),
    { amount: true, currency: true, differencePaise: 50_000 },
  );
});

test("booking links point at the booking detail route", () => {
  assert.equal(
    bookingHref("b0000000-0000-0000-0000-000000000001"),
    "/bookings/b0000000-0000-0000-0000-000000000001",
  );
  assert.equal(bookingHref("id/with space"), "/bookings/id%2Fwith%20space");
});

test("isPresent treats blanks and nulls as unavailable but keeps zero and false", () => {
  assert.equal(isPresent(null), false);
  assert.equal(isPresent(undefined), false);
  assert.equal(isPresent("   "), false);
  assert.equal(isPresent(""), false);
  assert.equal(isPresent("INR"), true);
  assert.equal(isPresent(0), true);
  assert.equal(isPresent(false), true);
});

test("rupee input converts to integer paise without float drift", () => {
  assert.equal(parseAmountToPaise("1045.48"), 104_548);
  assert.equal(parseAmountToPaise("800"), 80_000);
  assert.equal(parseAmountToPaise("0.05"), 5);
  assert.equal(parseAmountToPaise(" 1.5 "), 150);
  assert.equal(parseAmountToPaise(""), null);
  assert.equal(parseAmountToPaise("0"), null);
  assert.equal(parseAmountToPaise("1.999"), null);
  assert.equal(parseAmountToPaise("1,000"), null);
  assert.equal(parseAmountToPaise("-5"), null);
  assert.equal(parseAmountToPaise("1e3"), null);
});

test("paise render as plain editable rupee values", () => {
  assert.equal(amountInputFromPaise(104_548), "1045.48");
  assert.equal(amountInputFromPaise(80_000), "800");
  assert.equal(amountInputFromPaise(5), "0.05");
  assert.equal(amountInputFromPaise(-1), "");
});

test("QR settlement requires the exact amount, a reference and an acknowledgement", () => {
  const valid = {
    amount: "1045.48",
    reference: "UPI-123456",
    acknowledged: true,
    expectedPaise: 104_548,
  };
  assert.equal(validateQrSettlement(valid), null);

  assert.equal(
    validateQrSettlement({ ...valid, amount: "" }),
    "amount_required",
  );
  assert.equal(
    validateQrSettlement({ ...valid, amount: "abc" }),
    "amount_invalid",
  );
  assert.equal(
    validateQrSettlement({ ...valid, amount: "1000" }),
    "amount_mismatch",
  );
  assert.equal(
    validateQrSettlement({ ...valid, reference: "   " }),
    "reference_required",
  );
  assert.equal(
    validateQrSettlement({ ...valid, reference: "123" }),
    "reference_too_short",
  );
  assert.equal(
    validateQrSettlement({ ...valid, acknowledged: false }),
    "acknowledgement_required",
  );
});

test("QR failures map to duplicate, already-settled and conflict states", () => {
  assert.equal(
    classifyQrFailure({ status: 400, code: "amount_mismatch" }),
    "amount_mismatch",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "already_paid" }),
    "already_settled",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "duplicate_capture" }),
    "duplicate",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "manual_reference_conflict" }),
    "reference_conflict",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "booking_not_payable" }),
    "booking_closed",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "invalid_status" }),
    "booking_closed",
  );
  assert.equal(
    classifyQrFailure({ status: 409, code: "invalid_payment" }),
    "invalid_payment",
  );
  assert.equal(
    classifyQrFailure({ status: 422, code: "validation_error" }),
    "validation",
  );
  assert.equal(classifyQrFailure({ status: 403 }), "forbidden");
  assert.equal(classifyQrFailure({ status: 404 }), "not_found");
  assert.equal(classifyQrFailure(null), "network");
  assert.equal(classifyQrFailure({ status: 500 }), "unknown");
});

test("a reused UPI reference is a distinct conflict, never a success", () => {
  const kind = classifyQrFailure({
    status: 409,
    code: "manual_reference_conflict",
  });
  assert.equal(kind, "reference_conflict");
  // The payment stays actionable with a different reference, so the queue does
  // not need to be refreshed; the copy must never imply settlement.
  assert.equal(shouldRefreshQrQueue(kind), false);
  assert.match(en["admin.qr.error.referenceConflict"], /already used/i);
  assert.doesNotMatch(en["admin.qr.error.referenceConflict"], /settlement recorded/i);
  assert.match(ta["admin.qr.error.referenceConflict"], /[\u0B80-\u0BFF]/);
});

test("a gateway-settled payment is never shown as a manual success", () => {
  // The API returns `already_paid` for a manual attempt against a gateway
  // settlement; there is no separate wire code, so the shared copy must be
  // accurate and must not reuse the success heading.
  assert.equal(
    classifyQrFailure({ status: 409, code: "already_paid" }),
    "already_settled",
  );
  assert.match(en["admin.qr.error.alreadySettled"], /gateway/);
  assert.match(en["admin.qr.error.alreadySettled"], /do not collect again/i);
  assert.doesNotMatch(en["admin.qr.error.alreadySettled"], /settlement recorded/i);
  assert.match(ta["admin.qr.error.alreadySettled"], /கேட்வே/);
});

test("stale or mismatched QR rows trigger a queue refresh", () => {
  assert.equal(shouldRefreshQrQueue("already_settled"), true);
  assert.equal(shouldRefreshQrQueue("duplicate"), true);
  assert.equal(shouldRefreshQrQueue("not_found"), true);
  assert.equal(shouldRefreshQrQueue("amount_mismatch"), true);
  assert.equal(shouldRefreshQrQueue("reference_conflict"), false);
  assert.equal(shouldRefreshQrQueue("booking_closed"), true);
  assert.equal(shouldRefreshQrQueue("invalid_payment"), true);
  assert.equal(shouldRefreshQrQueue("validation"), false);
  assert.equal(shouldRefreshQrQueue("forbidden"), false);
});

test("outbox payload entries stay readable as evidence", () => {
  assert.deepEqual(payloadEntries(null), []);
  assert.deepEqual(payloadEntries({ reason: "amount_mismatch", attempt: 2 }), [
    { key: "reason", value: "amount_mismatch" },
    { key: "attempt", value: "2" },
  ]);
  assert.deepEqual(
    payloadEntries({ gateway: { id: "pay_1" } }),
    [{ key: "gateway", value: '{"id":"pay_1"}' }],
  );
});

test("only the three investigation topics are accepted", () => {
  assert.equal(
    investigationCategory("payment.webhook_unmatched"),
    "webhook_unmatched",
  );
  assert.equal(
    investigationCategory("payment.webhook_unknown_order"),
    "webhook_unknown_order",
  );
  assert.equal(
    investigationCategory("payment.manual_reference_duplicate"),
    "manual_reference_duplicate",
  );
  assert.equal(investigationCategory("payment.refund_required"), null);
  assert.equal(investigationCategory("payment.webhook_malformed"), null);
  assert.equal(investigationCategory("arbitrary.event"), null);
});

test("terminal unknown orders are distinguished from pending investigations", () => {
  assert.equal(investigationState("webhook_unmatched", false), "pending");
  assert.equal(investigationState("webhook_unmatched", null), "pending");
  assert.equal(investigationState("webhook_unknown_order", false), "pending");
  assert.equal(investigationState("webhook_unknown_order", true), "terminal");
  assert.equal(
    investigationState("manual_reference_duplicate", false),
    "manual_review",
  );
  assert.equal(investigationTone("pending"), "progress");
  assert.equal(investigationTone("terminal"), "danger");
  assert.equal(investigationTone("manual_review"), "warning");
});

test("the investigation section is read-only and never claims automatic resolution", () => {
  const source = readFileSync(
    new URL("../src/app/admin/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /\/api\/v1\/admin\/payments\/investigations\?limit=/);
  assert.match(source, /investigationCategory\(item\.topic\)/);
  assert.match(source, /investigationState\(category, item\.terminal\)/);
  assert.match(source, /investigationTone\(state\)/);
  assert.match(source, /admin\.investigations\.readonly/);
  assert.match(source, /admin\.investigations\.explain\.unmatched/);
  assert.match(source, /admin\.investigations\.explain\.unknownOrder/);
  assert.match(source, /admin\.investigations\.explain\.duplicateReference/);
  assert.doesNotMatch(source, /automatically refunded/i);
  assert.doesNotMatch(source, /refund is complete/i);
});

test("new investigation strings have Tamil translations", () => {
  const localised: Array<keyof typeof en> = [
    "admin.nav.investigations",
    "admin.investigations.title",
    "admin.investigations.subtitle",
    "admin.investigations.readonly",
    "admin.investigations.empty",
    "admin.investigations.range",
    "admin.investigations.previous",
    "admin.investigations.next",
    "admin.investigations.state.pending",
    "admin.investigations.state.terminal",
    "admin.investigations.state.manualReview",
    "admin.investigations.category.unmatched",
    "admin.investigations.category.unknownOrder",
    "admin.investigations.category.duplicateReference",
    "admin.investigations.explain.unmatched",
    "admin.investigations.explain.unknownOrder",
    "admin.investigations.explain.duplicateReference",
    "admin.investigations.normalizedReference",
    "admin.investigations.keptReference",
    "admin.investigations.keptPaymentId",
    "admin.investigations.refundExecuted",
  ];

  for (const key of localised) {
    assert.ok(key in en, `${key} is missing from English`);
    assert.ok(key in ta, `${key} is missing from Tamil`);
    assert.match(
      ta[key],
      /[\u0B80-\u0BFF]/,
      `${key} still looks English in Tamil`,
    );
  }
});

test("new admin and QR strings have Tamil translations", () => {
  const localised: Array<keyof typeof en> = [
    "admin.section.error",
    "admin.reconciliation.unavailable",
    "admin.reconciliation.amountMismatch",
    "admin.reconciliation.bookingId",
    "admin.qr.title",
    "admin.qr.warning",
    "admin.qr.acknowledge",
    "admin.qr.error.alreadySettled",
    "admin.qr.error.duplicate",
    "admin.qr.error.referenceConflict",
    "admin.qr.error.bookingClosed",
    "admin.qr.error.invalidPayment",
    "admin.qr.error.forbidden",
    "error.amount_mismatch",
    "error.already_paid",
    "error.manual_reference_conflict",
    "error.duplicate_capture",
  ];

  for (const key of localised) {
    assert.ok(key in en, `${key} is missing from English`);
    assert.ok(key in ta, `${key} is missing from Tamil`);
    assert.match(
      ta[key],
      /[\u0B80-\u0BFF]/,
      `${key} still looks English in Tamil`,
    );
  }
});

test("admin page stays gated and submits the documented QR fields", () => {
  const source = readFileSync(
    new URL("../src/app/admin/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /<AdminGate>/);
  assert.match(source, /roles\?\.includes\("admin"\)/);
  assert.match(source, /\/api\/v1\/payments\/\$\{payment\.id\}\/confirm-qr/);
  assert.match(source, /amount_paise: amountPaise/);
  assert.match(source, /upi_reference: reference\.trim\(\)/);
  assert.match(source, /type="checkbox"/);
});

test("KYC cards never expose file_key as document evidence", () => {
  const source = readFileSync(
    new URL("../src/app/admin/page.tsx", import.meta.url),
    "utf8",
  );

  // The key is an internal storage handle, not proof that a document exists.
  assert.doesNotMatch(source, /file_key/);
  assert.doesNotMatch(source, /`ref \$\{/);
  // Every KYC card states that no document file is available in this build.
  assert.match(source, /t\("admin\.kyc\.fileUnavailable"\)/);
});

test("manual-settlement evidence localises the reason value", () => {
  const source = readFileSync(
    new URL("../src/app/admin/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /entry\.key === "reason"/);
  assert.match(source, /paymentFailureReasonLabel\(entry\.value, locale\)/);
});
