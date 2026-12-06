import type { Booking } from "@clutchd/contracts";

const TERMINAL_STATUSES = new Set(["completed", "cancelled", "expired"]);

export function isActiveBooking(booking: Booking): boolean {
  return !TERMINAL_STATUSES.has(booking.status);
}

export function findActiveBooking(bookings: readonly Booking[]): Booking | null {
  return bookings.find(isActiveBooking) ?? null;
}
