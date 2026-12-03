import assert from "node:assert/strict";
import test from "node:test";
import type { Vehicle } from "@clutchd/contracts";
import {
  actionableOffers,
  bookingAmountPaise,
  canCustomerCancel,
  canProviderCancel,
  cancellationNotice,
  isActiveBooking,
  isClosedBooking,
  isOfferExpired,
  providerBookingRole,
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
