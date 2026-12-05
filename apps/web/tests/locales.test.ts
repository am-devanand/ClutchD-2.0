import assert from "node:assert/strict";
import test from "node:test";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

test("the Tamil dictionary mirrors every English key", () => {
  const englishKeys = Object.keys(en).sort();
  const tamilKeys = Object.keys(ta).sort();
  assert.deepEqual(tamilKeys, englishKeys);
});

test("no translation is left blank", () => {
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value.trim().length > 0, `English key ${key} is empty`);
  }
  for (const [key, value] of Object.entries(ta)) {
    assert.ok(value.trim().length > 0, `Tamil key ${key} is empty`);
  }
});

test("interpolation placeholders match between languages", () => {
  const placeholders = (value: string) =>
    [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

  for (const key of Object.keys(en) as Array<keyof typeof en>) {
    assert.deepEqual(
      placeholders(ta[key]),
      placeholders(en[key]),
      `Placeholder mismatch for ${key}`,
    );
  }
});

// ── Phase 3 H2/M3 strings ─────────────────────────────────────────────────

const phase3Keys = [
  "booking.pay.restoredTitle",
  "booking.pay.restoredBody",
  "booking.pay.existing",
  "booking.pay.status",
  "booking.pay.continue",
  "booking.pay.continueRazorpay",
  "booking.pay.changeMethod",
  "booking.pay.switchTitle",
  "booking.pay.switchBody",
  "booking.pay.switchConfirm",
  "booking.pay.switching",
  "booking.pay.creating",
  "booking.pay.switchDone",
  "booking.pay.cancelledAttempt",
  "booking.pay.switchFailed",
  "booking.pay.resumeFailed",
  "booking.pay.dismissed",
  "booking.pay.awaitingProviderCash",
  "booking.pay.alreadyPaidFocus",
  "booking.pay.reconciliationTitle",
  "booking.pay.reconciliationBody",
  "booking.pay.lateCaptureTitle",
  "booking.pay.lateCaptureBody",
  "booking.pay.refundPendingBody",
  "booking.pay.refundedBody",
  "booking.pay.manualReview",
  "booking.pay.reconciliationRefresh",
  "booking.pay.gatewayRef",
  "booking.pay.attemptRef",
  "provider.member.invoiceTitle",
  "provider.member.invoiceBody",
  "provider.member.ownerLabel",
  "provider.member.unknownOwner",
  "provider.member.invoiceAcknowledge",
  "provider.member.invoiceAckRequired",
  "provider.member.restrictedTitle",
  "provider.member.restrictedBody",
  "provider.jobs.ownerInvoice",
  "error.payment_method_conflict",
  "error.idempotency_closed",
  "error.idempotency_conflict",
  "error.payment_conflict",
  "error.provider_upi_missing",
  "error.not_collected",
] as const;

test("every Phase 3 H2/M3 key exists in both dictionaries", () => {
  for (const key of phase3Keys) {
    assert.ok(key in en, `missing English key ${key}`);
    assert.ok(key in ta, `missing Tamil key ${key}`);
  }
});

test("Phase 3 Tamil strings are translated, not copied from English", () => {
  for (const key of phase3Keys) {
    assert.notEqual(ta[key], en[key], `${key} is still English in Tamil`);
    assert.match(
      ta[key],
      /[\u0B80-\u0BFF]/u,
      `${key} does not contain Tamil script`,
    );
  }
});

test("the late-capture copy never promises an automatic refund", () => {
  const english = en["booking.pay.lateCaptureBody"].toLowerCase();
  assert.ok(english.includes("no refund has been issued automatically"));
  assert.ok(english.includes("do not pay again"));
  // Tamil must also name the manual resolution step rather than claiming it
  // happened; this guards against a future machine translation regression.
  assert.ok(ta["booking.pay.lateCaptureBody"].includes("தானாக"));
});

test("geocoder failure copy separates a real wait from an outage", () => {
  const limited = "map.searchLimited" as const;
  const unavailable = "map.searchUnavailable" as const;

  for (const key of [limited, unavailable]) {
    assert.ok(en[key].trim().length > 0, `${key} is empty in English`);
    assert.ok(ta[key].trim().length > 0, `${key} is empty in Tamil`);
    assert.notEqual(ta[key], en[key], `${key} is still English in Tamil`);
    assert.match(ta[key], /[\u0B80-\u0BFF]/u, `${key} lacks Tamil script`);
  }

  // A genuine rate limit names the wait; an outage must not pretend a short
  // pause fixes it.
  assert.match(en[limited], /\{seconds\}/);
  assert.match(ta[limited], /\{seconds\}/);
  assert.doesNotMatch(en[unavailable], /\{seconds\}/);
  assert.notEqual(en[limited], en[unavailable]);
});

test("the password maximum is localised and matches the API limit", () => {
  assert.match(en["auth.error.passwordMax"], /128/);
  assert.match(ta["auth.error.passwordMax"], /128/);
  assert.notEqual(ta["auth.error.passwordMax"], en["auth.error.passwordMax"]);
  assert.match(en["auth.passwordHint"], /128/);
  assert.match(ta["auth.passwordHint"], /128/);
});

test("KYC copy never claims an original document is checked or stored", () => {
  const kycKeys = [
    "home.trust.kyc.body",
    "provider.kyc.reviewNote",
    "provider.kyc.note",
    "provider.kyc.identifierNote",
    "admin.kyc.note",
    "admin.kyc.approved",
    "admin.kyc.rejected",
    "error.kyc_required",
  ] as const;
  for (const key of kycKeys) {
    assert.doesNotMatch(
      en[key].toLowerCase(),
      /original document|reviews documents|document approved|document rejected/,
      `${key} still implies an uploaded document is verified`,
    );
    assert.doesNotMatch(
      ta[key],
      /அசல் ஆவணத்தை|ஆவணங்களைப் பரிசீலிக்கிறார்/,
      `${key} still implies an original document is verified`,
    );
  }
  // The disclosure must be explicit where a provider enters KYC data.
  assert.match(en["provider.kyc.note"].toLowerCase(), /no document file is uploaded or stored/);
  assert.match(ta["provider.kyc.note"], /ஆவணக் கோப்பு எதுவும் பதிவேற்றப்படவோ சேமிக்கப்படவோ இல்லை/);
});
