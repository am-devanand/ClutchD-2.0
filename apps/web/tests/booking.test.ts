import assert from "node:assert/strict";
import test from "node:test";
import type { Vehicle } from "@clutchd/contracts";
import {
  actionableOffers,
  bookingAmountPaise,
  canCustomerCancel,
  canProviderCancel,
  canInvoiceBooking,
  cancellationNotice,
  invoiceAccess,
  isActiveBooking,
  isClosedBooking,
  isOfferExpired,
  providerBookingRole,
  providerOwnerUserId,
  requiresInvoiceAcknowledgement,
  vehicleLabel,
} from "../src/lib/booking.ts";

test("active and closed booking statuses are disjoint", () => {
  assert.equal(isActiveBooking("searching"), true);
  assert.equal(isActiveBooking("payment_pending"), true);
  assert.equal(isActiveBooking("completed"), false);
  assert.equal(isClosedBooking("completed"), true);
  assert.equal(isClosedBooking("cancelled"), true);
  assert.equal(isClosedBooking("assigned"), false);
});

test("bookingAmountPaise hides the server's zero placeholder", () => {
  assert.equal(bookingAmountPaise({ total_paise: 0 }), null);
  assert.equal(bookingAmountPaise({ total_paise: 123_400 }), 123_400);
});

const vehicles: Vehicle[] = [
  {
    id: "v1",
    make: "Maruti Suzuki",
    model: "Swift",
    year: 2021,
    fuel_type: "petrol",
    transmission: "manual",
    colour: null,
    plate: "TN38AB1234",
    odometer_km: 41250,
    nickname: "The blue one",
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "v2",
    make: "Honda",
    model: "Activa",
    year: null,
    fuel_type: null,
    transmission: null,
    colour: null,
    plate: "TN38XY4321",
    odometer_km: null,
    nickname: null,
    created_at: "2026-01-01T00:00:00Z",
  },
];

test("vehicleLabel prefers the nickname and falls back to make/model", () => {
  assert.equal(vehicleLabel(vehicles, "v1"), "The blue one · TN38AB1234");
  assert.equal(vehicleLabel(vehicles, "v2"), "Honda Activa · TN38XY4321");
  assert.equal(vehicleLabel(vehicles, "missing"), null);
  assert.equal(vehicleLabel(null, "v1"), null);
});

test("offer expiry compares against the supplied clock", () => {
  const now = new Date("2026-06-01T10:00:00Z").getTime();
  assert.equal(isOfferExpired("2026-06-01T09:59:59Z", now), true);
  assert.equal(isOfferExpired("2026-06-01T10:00:01Z", now), false);
  assert.equal(isOfferExpired(null, now), false);
});

test("actionableOffers drops expired rows and preserves the rest", () => {
  const now = new Date("2026-06-01T10:00:00Z").getTime();
  const offers = [
    { id: "a", expires_at: "2026-06-01T10:05:00Z" },
    { id: "b", expires_at: "2026-06-01T09:00:00Z" },
    { id: "c", expires_at: null },
  ];
  assert.deepEqual(
    actionableOffers(offers, now).map((offer) => offer.id),
    ["a", "c"],
  );
});

test("providerBookingRole distinguishes owner, member and outsider", () => {
  const owned = [{ id: "p1" }];
  const jobs = [{ id: "b1" }];
  assert.equal(providerBookingRole("b1", "p1", owned, jobs), "owner");
  assert.equal(providerBookingRole("b1", "p2", owned, jobs), "member");
  assert.equal(providerBookingRole("b2", "p2", owned, jobs), null);
  assert.equal(providerBookingRole(null, "p1", owned, jobs), null);
});

test("cancellation rules mirror the server-side policy", () => {
  assert.equal(canCustomerCancel("searching"), true);
  assert.equal(canCustomerCancel("assigned"), true);
  assert.equal(canCustomerCancel("in_progress"), false);
  assert.equal(canProviderCancel("in_progress"), true);
  assert.equal(canProviderCancel("payment_pending"), false);
  assert.equal(cancellationNotice("searching"), "searching");
  assert.equal(cancellationNotice("assigned"), "assigned");
  assert.equal(cancellationNotice("completed"), "none");
});

// ── M3: server-derived invoice capability ─────────────────────────────────

test("invoice rights come only from the literal can_invoice true", () => {
  assert.equal(canInvoiceBooking({ can_invoice: true }), true);
  assert.equal(canInvoiceBooking({ can_invoice: false }), false);
  assert.equal(canInvoiceBooking({}), false);
  assert.equal(canInvoiceBooking(null), false);
  // Malformed wire values fail closed rather than being coerced.
  assert.equal(
    canInvoiceBooking({ can_invoice: "true" as unknown as boolean }),
    false,
  );
  assert.equal(
    canInvoiceBooking({ can_invoice: 1 as unknown as boolean }),
    false,
  );
});

test("invoiceAccess distinguishes owner, member and unknown capability", () => {
  assert.equal(invoiceAccess({ can_invoice: true }, "owner"), "owner");
  assert.equal(invoiceAccess({ can_invoice: false }, "owner"), "unknown");
  assert.equal(invoiceAccess({ can_invoice: false }, "member"), "member");
  assert.equal(invoiceAccess({}, "member"), "member");
  assert.equal(invoiceAccess({ can_invoice: true }, "member"), "owner");
  assert.equal(invoiceAccess({ can_invoice: true }, null), "unknown");
  assert.equal(invoiceAccess({ can_invoice: false }, null), "unknown");
});

test("a missing or malformed capability fails closed for owners", () => {
  assert.equal(requiresInvoiceAcknowledgement({}, "owner"), true);
  assert.equal(requiresInvoiceAcknowledgement({ can_invoice: false }, "owner"), true);
  assert.equal(
    requiresInvoiceAcknowledgement(
      { can_invoice: "yes" as unknown as boolean },
      "owner",
    ),
    true,
  );
  assert.equal(requiresInvoiceAcknowledgement({ can_invoice: true }, "owner"), false);
  assert.equal(requiresInvoiceAcknowledgement({}, null), false);
});

test("members must acknowledge the owner-only rule before starting", () => {
  assert.equal(requiresInvoiceAcknowledgement({ can_invoice: false }, "member"), true);
  assert.equal(requiresInvoiceAcknowledgement({}, "member"), true);
  assert.equal(
    requiresInvoiceAcknowledgement({ can_invoice: true }, "member"),
    false,
  );
});

test("providerOwnerUserId accepts only a non-empty string", () => {
  assert.equal(providerOwnerUserId({ provider_owner_user_id: "u1" }), "u1");
  assert.equal(providerOwnerUserId({ provider_owner_user_id: "" }), null);
  assert.equal(providerOwnerUserId({ provider_owner_user_id: "   " }), null);
  assert.equal(providerOwnerUserId({ provider_owner_user_id: null }), null);
  assert.equal(providerOwnerUserId({}), null);
  assert.equal(providerOwnerUserId(null), null);
  assert.equal(
    providerOwnerUserId({
      provider_owner_user_id: 42 as unknown as string,
    }),
    null,
  );
});
