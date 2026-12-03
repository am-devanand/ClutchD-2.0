/**
 * Pure booking presentation helpers shared by the customer, provider and
 * dashboard screens.
 */

import type { Booking, Vehicle } from "@clutchd/contracts";

export const ACTIVE_BOOKING_STATUSES = [
  "searching",
  "assigned",
  "en_route",
  "in_progress",
  "payment_pending",
] as const;

const ACTIVE = new Set<string>(ACTIVE_BOOKING_STATUSES);
const CLOSED = new Set(["completed", "cancelled", "expired"]);

export function isActiveBooking(status: string | null | undefined): boolean {
  return Boolean(status && ACTIVE.has(status));
}

export function isClosedBooking(status: string | null | undefined): boolean {
  return Boolean(status && CLOSED.has(status));
}

/**
 * The API leaves pricing at zero until the provider invoices the job. Showing
 * `₹0` during `searching` reads like a free service, so callers should show an
 * estimate-pending label instead.
 */
export function bookingAmountPaise(
  booking: Pick<Booking, "total_paise">,
): number | null {
  return booking.total_paise > 0 ? booking.total_paise : null;
}

/** Human label for a booking's vehicle, or null when it is not loaded yet. */
export function vehicleLabel(
  vehicles: readonly Vehicle[] | null | undefined,
  vehicleId: string | null | undefined,
): string | null {
  if (!vehicles || !vehicleId) return null;
  const vehicle = vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return null;
  const name = vehicle.nickname?.trim() || `${vehicle.make} ${vehicle.model}`;
  return `${name} · ${vehicle.plate}`;
}

/** An offer past `expires_at` cannot be accepted even if the list is stale. */
export function isOfferExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  if (Number.isNaN(time)) return false;
  return time <= now;
}

/**
 * Keep only offers a provider can still accept. Polling can race with expiry,
 * so expired rows are removed before they reach an action button.
 */
export function actionableOffers<T extends { expires_at: string | null | undefined }>(
  offers: readonly T[],
  now = Date.now(),
): T[] {
  return offers.filter((offer) => !isOfferExpired(offer.expires_at, now));
}

export type ProviderBookingRole = "owner" | "member" | null;

/**
 * Distinguish a provider who owns the assigned profile from a team member.
 * Membership is proven by the server listing the booking under
 * `/bookings?as_role=provider`; the UI never invents access on its own.
 */
export function providerBookingRole(
  bookingId: string | null | undefined,
  providerId: string | null | undefined,
  ownedProviders: readonly { id: string }[] | null | undefined,
  providerJobs: readonly { id: string }[] | null | undefined,
): ProviderBookingRole {
  if (!bookingId) return null;
  if (providerId && ownedProviders?.some((provider) => provider.id === providerId)) {
    return "owner";
  }
  if (providerJobs?.some((job) => job.id === bookingId)) return "member";
  return null;
}

export type InvoiceAccess = "owner" | "member" | "unknown";

/**
 * Invoice rights come from the server-derived `can_invoice` field, never from
 * a local role name and never from `/providers/me`. Missing or malformed
 * capabilities fail closed: anything other than the literal `true` is no
 * invoice access.
 */
export function invoiceAccess(
  booking: Pick<Booking, "can_invoice"> | null | undefined,
  providerRole: ProviderBookingRole,
): InvoiceAccess {
  if (providerRole === null) return "unknown";
  if (booking?.can_invoice === true) return "owner";
  return providerRole === "member" ? "member" : "unknown";
}

/** The safe boolean gate for rendering invoice/finalize controls. */
export function canInvoiceBooking(
  booking: Pick<Booking, "can_invoice"> | null | undefined,
): boolean {
  return booking?.can_invoice === true;
}

/** Only a trusted string owner id is displayed; anything else is unknown. */
export function providerOwnerUserId(
  booking: Pick<Booking, "provider_owner_user_id"> | null | undefined,
): string | null {
  const value = booking?.provider_owner_user_id;
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/**
 * A provider party without the server capability must acknowledge the
 * owner-only invoice rule before starting work. Owners whose capability is
 * missing also fail closed, but they see the generic restricted message.
 */
export function requiresInvoiceAcknowledgement(
  booking: Pick<Booking, "can_invoice"> | null | undefined,
  providerRole: ProviderBookingRole,
): boolean {
  return providerRole !== null && booking?.can_invoice !== true;
}

export function canCustomerCancel(status: string | null | undefined): boolean {
  return status === "searching" || status === "assigned" || status === "en_route";
}

export function canProviderCancel(status: string | null | undefined): boolean {
  return status === "assigned" || status === "en_route" || status === "in_progress";
}

export type CancellationNotice = "searching" | "assigned" | "none";

/**
 * The server charges a cancellation fee only when the customer cancels after a
 * provider committed and with less than two hours' notice.
 */
export function cancellationNotice(status: string | null | undefined): CancellationNotice {
  if (status === "searching") return "searching";
  if (status === "assigned" || status === "en_route" || status === "in_progress") {
    return "assigned";
  }
  return "none";
}
