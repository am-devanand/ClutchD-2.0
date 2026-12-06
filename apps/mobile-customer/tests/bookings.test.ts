import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { Booking } from "@clutchd/contracts";

import { findActiveBooking, isActiveBooking } from "../src/lib/bookings.ts";

function booking(id: string, status: Booking["status"]): Booking {
  return {
    id,
    customer_id: "c",
    vehicle_id: "v",
    provider_id: null,
    status,
    issue_tag: null,
    service_id: null,
    description: null,
    location_lat: 11,
    location_lon: 77,
    address: null,
    scheduled_at: null,
    assigned_at: null,
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    cancelled_by: null,
    cancel_reason: null,
    currency: "INR",
    service_paise: 0,
    distance_m: 0,
    distance_km: 0,
    distance_rate_paise_per_km: 0,
    distance_fee_paise: 0,
    convenience_fee_paise: 0,
    cancellation_fee_paise: 0,
    subtotal_paise: 0,
    gst_rate_bp: 1800,
    gst_paise: 0,
    total_paise: 0,
    created_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:00:00Z",
  };
}

describe("active booking selection", () => {
  it("treats completed, cancelled and expired bookings as terminal", () => {
    assert.equal(isActiveBooking(booking("1", "completed")), false);
    assert.equal(isActiveBooking(booking("2", "cancelled")), false);
    assert.equal(isActiveBooking(booking("3", "expired")), false);
    assert.equal(isActiveBooking(booking("4", "in_progress")), true);
  });

  it("returns the first non-terminal booking", () => {
    const result = findActiveBooking([
      booking("done", "completed"),
      booking("live", "en_route"),
      booking("later", "searching"),
    ]);
    assert.equal(result?.id, "live");
  });

  it("returns null when every booking is terminal", () => {
    assert.equal(
      findActiveBooking([booking("a", "completed"), booking("b", "cancelled")]),
      null,
    );
  });
});
