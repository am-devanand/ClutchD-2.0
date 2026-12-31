import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  actorRoleLabel,
  allServices,
  bookingEventNoteLabel,
  bookingEventTypeLabel,
  bookingStatusLabel,
  cancellationReasonLabel,
  cancellationReasons,
  estimateForIssue,
  fuelTypeLabel,
  fuelTypes,
  getService,
  issueTags,
  issueTagToExpertise,
  kycDocumentTypeLabel,
  kycDocumentTypes,
  kycRejectionReasonLabel,
  kycRejectionReasons,
  kycScanStatusLabel,
  kycStatusLabel,
  kycUploadStatusLabel,
  outboxTopicLabel,
  paymentFailureReasonLabel,
  paymentMethodLabel,
  paymentStatusLabel,
  providerKindLabel,
  providerStatusLabel,
  statusLabel,
  taxonomy,
  transmissionLabel,
  transmissions,
  urgencyLabel,
} from "../src/taxonomy.ts";

/** The V1 issue→expertise contract, preserved verbatim in V2. */
const V1_EXPECTED: Record<string, string | null> = {
  flat_tire: "tires",
  engine_failure: "engine",
  battery_dead: "battery",
  overheating: "engine",
  brake_issue: "brakes",
  oil_leak: "oil",
  electrical: "electrical",
  ac_not_working: "ac",
  transmission: "transmission",
  starting_issue: "engine",
  noise: "diagnostics",
  other: null,
};

/** Machine ids persisted by the API and contracts. Do not rename casually. */
const CANONICAL_ENUMS: Record<string, string[]> = {
  provider_kinds: ["mechanic", "virtual_garage", "physical_garage"],
  provider_statuses: ["draft", "pending_verification", "verified", "suspended"],
  booking_statuses: [
    "searching",
    "assigned",
    "en_route",
    "in_progress",
    "payment_pending",
    "completed",
    "cancelled",
    "expired",
  ],
  fuel_types: ["petrol", "diesel", "cng", "electric", "hybrid"],
  transmissions: ["manual", "automatic"],
  urgencies: ["low", "medium", "high", "critical"],
  kyc_document_types: ["aadhaar", "driving_licence", "gst", "shop_licence", "other"],
  kyc_statuses: ["pending", "approved", "rejected", "superseded"],
  kyc_upload_statuses: ["initiated", "completed", "failed", "expired", "legacy"],
  kyc_scan_statuses: ["pending", "clean", "infected", "error", "legacy"],
  kyc_rejection_reasons: [
    "unreadable_document",
    "expired_document",
    "mismatch_identity",
    "wrong_document_type",
    "incomplete_document",
    "suspected_tampering",
    "other",
  ],
  payment_methods: ["razorpay", "cash", "qr"],
  payment_statuses: [
    "created",
    "pending",
    "captured",
    "failed",
    "cancelled",
    "refund_pending",
    "refunded",
  ],
  payment_failure_reasons: [
    "cancelled_by_customer",
    "invoice_changed",
    "booking_cancelled",
    "payment_not_active",
    "booking_not_payable",
    "amount_mismatch",
    "currency_mismatch",
    "duplicate_capture",
    "duplicate_gateway_payment_id",
    "duplicate_manual_settlement",
    "duplicate_manual_reference",
    "extra_charge_after_refund_pending",
    "already_settled_by_gateway",
    "payment_awaiting_refund",
    "extra_charge_after_settlement",
  ],
  cancellation_reasons: [
    "changed_mind",
    "found_other_provider",
    "provider_too_late",
    "price_too_high",
    "emergency",
    "other",
  ],
  actor_roles: ["customer", "provider", "admin", "system"],
  booking_event_types: ["status_change"],
  booking_event_notes: ["created", "offer accepted", "invoice finalized"],
  outbox_topics: [
    "payment.refund_required",
    "payment.reconciliation_required",
    "payment.gateway_id_conflict",
    "payment.webhook_malformed",
    "payment.manual_settlement_conflict",
    "payment.webhook_unmatched",
    "payment.webhook_unknown_order",
    "payment.manual_reference_duplicate",
  ],
};

const enumCategories = Object.keys(CANONICAL_ENUMS) as Array<
  keyof typeof CANONICAL_ENUMS
>;

describe("taxonomy integrity", () => {
  it("preserves the V1 issue taxonomy and mapping", () => {
    assert.equal(issueTags.length, 12);
    assert.deepEqual(Object.keys(V1_EXPECTED).sort(), issueTags.map((t) => t.id).sort());
    for (const [tag, expertise] of Object.entries(V1_EXPECTED)) {
      assert.equal(issueTagToExpertise(tag), expertise, `${tag} mapping drifted`);
    }
  });

  it("normalises unknown issue tags to null (unfiltered dispatch)", () => {
    for (const value of ["", "bogus", null, undefined]) {
      assert.equal(issueTagToExpertise(value as string | null | undefined), null);
    }
  });

  it("has a valid expertise target for every non-null mapping", () => {
    const expertiseIds = new Set(taxonomy.expertise.map((e) => e.id));
    for (const tag of issueTags) {
      if (tag.expertise !== null) {
        assert.ok(expertiseIds.has(tag.expertise), `${tag.id} -> ${tag.expertise}`);
      }
    }
  });

  it("has a valid expertise target for every service", () => {
    const expertiseIds = new Set(taxonomy.expertise.map((e) => e.id));
    for (const service of allServices()) {
      if (service.expertise !== null) {
        assert.ok(expertiseIds.has(service.expertise), `${service.id} -> ${service.expertise}`);
      }
    }
  });

  it("defines every service exactly once", () => {
    const ids = allServices().map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(getService("oil_change"));
    assert.equal(getService("nope"), null);
  });

  it("has non-empty English and Tamil labels everywhere", () => {
    const labelled = [
      ...taxonomy.issue_tags,
      ...taxonomy.expertise,
      ...taxonomy.service_categories,
      ...taxonomy.provider_kinds,
      ...taxonomy.booking_statuses,
      ...allServices(),
    ];
    for (const item of labelled) {
      assert.ok(item.label.en.trim().length > 0);
      assert.ok(item.label.ta.trim().length > 0, `${item.id} missing Tamil label`);
    }
  });

  it("keeps estimate bands ordered and positive", () => {
    for (const tag of issueTags) {
      assert.ok(Number.isInteger(tag.estimate_paise.min));
      assert.ok(Number.isInteger(tag.estimate_paise.max));
      assert.ok(tag.estimate_paise.min > 0);
      assert.ok(tag.estimate_paise.max >= tag.estimate_paise.min);
    }
    assert.deepEqual(estimateForIssue("flat_tire"), { min: 20000, max: 80000 });
    assert.deepEqual(estimateForIssue("unknown"), { min: 50000, max: 500000 });
  });

  it("exposes localised status labels", () => {
    assert.equal(bookingStatusLabel("assigned", "en"), "Provider assigned");
    assert.equal(bookingStatusLabel("assigned", "ta"), "சேவை வழங்குநர் ஒதுக்கப்பட்டார்");
    assert.equal(providerKindLabel("virtual_garage", "en"), "Virtual Garage");
    assert.equal(providerKindLabel("virtual_garage", "ta"), "மெய்நிகர் கேரேஜ்");
  });

  it("localises manual-settlement conflict evidence reasons", () => {
    assert.equal(
      paymentFailureReasonLabel("already_settled_by_gateway", "en"),
      "Already settled through the gateway",
    );
    assert.match(
      paymentFailureReasonLabel("already_settled_by_gateway", "ta"),
      /[\u0B80-\u0BFF]/,
    );
    assert.equal(
      paymentFailureReasonLabel("duplicate_manual_reference", "en"),
      "UPI/bank reference already used for another payment",
    );
    assert.match(
      paymentFailureReasonLabel("duplicate_manual_reference", "ta"),
      /[\u0B80-\u0BFF]/,
    );
  });

  it("localises vehicle fuel and transmission values", () => {
    assert.equal(fuelTypeLabel("petrol", "en"), "Petrol");
    assert.equal(fuelTypeLabel("petrol", "ta"), "பெட்ரோல்");
    assert.equal(fuelTypeLabel(null, "en"), "");
    assert.equal(transmissionLabel("automatic", "en"), "Automatic");
    assert.equal(transmissionLabel("automatic", "ta"), "தானியங்கி");
    assert.equal(transmissionLabel(undefined, "en"), "");
  });

  it("localises urgency labels used on issue cards", () => {
    assert.equal(urgencyLabel("high", "en"), "High urgency");
    assert.equal(urgencyLabel("high", "ta"), "அதிக அவசரம்");
    assert.equal(urgencyLabel("unknown", "en"), "unknown");
  });

  it("registers every canonical enum category with the exact backend ids", () => {
    for (const category of enumCategories) {
      const items = (taxonomy as unknown as Record<string, Array<{ id: string }>>)[category];
      assert.ok(Array.isArray(items), `${category} is not a taxonomy array`);
      assert.deepEqual(
        items.map((item) => item.id).sort(),
        [...CANONICAL_ENUMS[category]].sort(),
        `${category} drifted from the persisted ids`,
      );
    }
  });

  it("has a non-empty English and Tamil label for every enum value", () => {
    for (const category of enumCategories) {
      const items = (taxonomy as unknown as Record<
        string,
        Array<{ id: string; label: { en: string; ta: string } }>
      >)[category];
      for (const item of items) {
        assert.ok(item.label.en.trim().length > 0, `${category}.${item.id} missing English`);
        assert.ok(item.label.ta.trim().length > 0, `${category}.${item.id} missing Tamil`);
        assert.match(
          item.label.ta,
          /[\u0B80-\u0BFF]/,
          `${category}.${item.id} Tamil label still looks English`,
        );
      }
    }
  });

  it("maps every status used by admin, booking and provider screens", () => {
    const bookingStatuses = [
      "searching",
      "assigned",
      "en_route",
      "in_progress",
      "payment_pending",
      "completed",
      "cancelled",
      "expired",
    ];
    for (const status of bookingStatuses) {
      assert.notEqual(bookingStatusLabel(status, "ta"), status);
    }
    for (const status of CANONICAL_ENUMS.payment_statuses) {
      assert.notEqual(paymentStatusLabel(status, "ta"), status);
    }
    for (const status of CANONICAL_ENUMS.kyc_statuses) {
      assert.notEqual(kycStatusLabel(status, "ta"), status);
    }
    for (const status of CANONICAL_ENUMS.provider_statuses) {
      assert.notEqual(providerStatusLabel(status, "ta"), status);
    }
    for (const method of CANONICAL_ENUMS.payment_methods) {
      assert.notEqual(paymentMethodLabel(method, "ta"), method);
    }
  });

  it("localises KYC, payment, cancellation, role and timeline values", () => {
    assert.equal(kycDocumentTypeLabel("driving_licence", "en"), "Driving licence");
    assert.equal(kycDocumentTypeLabel("driving_licence", "ta"), "ஓட்டுநர் உரிமம்");
    assert.equal(paymentMethodLabel("cash", "ta"), "முடிந்ததும் பணம்");
    assert.equal(paymentStatusLabel("refund_pending", "ta"), "பணத்திருப்பம் நிலுவையில்");
    assert.equal(
      paymentFailureReasonLabel("amount_mismatch", "ta"),
      "தொகை விலைப்பட்டியலுடன் பொருந்தவில்லை",
    );
    assert.equal(cancellationReasonLabel("price_too_high", "ta"), "விலை மிக அதிகம்");
    assert.equal(actorRoleLabel("provider", "ta"), "சேவை வழங்குநர்");
    assert.equal(bookingEventTypeLabel("status_change", "ta"), "நிலை புதுப்பிக்கப்பட்டது");
    assert.equal(outboxTopicLabel("payment.refund_required", "ta"), "பணத்திருப்பம் தேவை");
    assert.equal(bookingEventNoteLabel("created", "ta"), "கோரிக்கை உருவாக்கப்பட்டது");
    // A free-text note is not an enum and must pass through untouched.
    assert.equal(bookingEventNoteLabel("customer called", "ta"), "customer called");
    assert.equal(bookingEventNoteLabel(null, "ta"), "");
  });

  it("resolves the same status id in the correct registry", () => {
    // ``pending`` means different things for a payment and a KYC document.
    assert.equal(statusLabel("payment", "pending", "en"), "Awaiting confirmation");
    assert.equal(statusLabel("kyc", "pending", "en"), "Pending review");
    assert.equal(statusLabel("provider", "pending_verification", "ta"), "சரிபார்ப்பு நிலுவையில்");
    assert.equal(statusLabel("booking", "assigned", "ta"), "சேவை வழங்குநர் ஒதுக்கப்பட்டார்");
  });

  it("returns unknown ids unchanged instead of mislabelling them", () => {
    assert.equal(statusLabel("booking", "mystery", "ta"), "mystery");
    assert.equal(kycDocumentTypeLabel("mystery", "ta"), "mystery");
    assert.equal(kycStatusLabel("mystery", "ta"), "mystery");
    assert.equal(kycUploadStatusLabel("mystery", "ta"), "mystery");
    assert.equal(kycScanStatusLabel("mystery", "ta"), "mystery");
    assert.equal(kycRejectionReasonLabel("mystery", "ta"), "mystery");
    assert.equal(kycUploadStatusLabel("completed", "en"), "Uploaded");
    assert.equal(kycScanStatusLabel("clean", "en"), "Verified clean");
    assert.match(kycRejectionReasonLabel("unreadable_document", "ta"), /[\u0B80-\u0BFF]/);
    assert.equal(paymentMethodLabel("mystery", "ta"), "mystery");
    assert.equal(paymentStatusLabel("mystery", "ta"), "mystery");
    assert.equal(paymentFailureReasonLabel("mystery", "ta"), "mystery");
    assert.equal(cancellationReasonLabel("mystery", "ta"), "mystery");
    assert.equal(actorRoleLabel("mystery", "ta"), "mystery");
    assert.equal(bookingEventTypeLabel("mystery", "ta"), "mystery");
    assert.equal(outboxTopicLabel("mystery", "ta"), "mystery");
    assert.equal(urgencyLabel("mystery", "ta"), "mystery");
    assert.equal(fuelTypeLabel("mystery", "ta"), "mystery");
    assert.equal(transmissionLabel("mystery", "ta"), "mystery");
  });

  it("exposes the canonical fuel, transmission and KYC option lists", () => {
    assert.deepEqual(
      fuelTypes.map((item) => item.id),
      CANONICAL_ENUMS.fuel_types,
    );
    assert.deepEqual(
      transmissions.map((item) => item.id),
      CANONICAL_ENUMS.transmissions,
    );
    assert.deepEqual(
      kycDocumentTypes.map((item) => item.id),
      CANONICAL_ENUMS.kyc_document_types,
    );
    assert.deepEqual(
      kycRejectionReasons.map((item) => item.id),
      CANONICAL_ENUMS.kyc_rejection_reasons,
    );
    assert.deepEqual(
      cancellationReasons.map((item) => item.id),
      CANONICAL_ENUMS.cancellation_reasons,
    );
  });
});
