import type {
  Booking,
  BookingOffer,
  Estimate,
  EstimateInput,
} from "@clutchd/contracts";
import type { ApiClient } from "@clutchd/mobile-core/api";

export interface CreateBookingInput {
  vehicle_id: string;
  issue_tag?: string | null;
  service_id?: string | null;
  description?: string | null;
  lat: number;
  lon: number;
  address?: string | null;
  scheduled_at?: string | null;
  /** Generated once per wizard session so a retried confirm is idempotent. */
  client_request_id: string;
}

export interface BookingEvent {
  id: string;
  actor_role: string;
  from_status: string | null;
  to_status: string | null;
  event_type: string;
  note: string | null;
  created_at: string;
}

export interface GeocodePlace {
  label: string;
  lat: number;
  lon: number;
}

export interface GeocodeSearchResponse {
  results: GeocodePlace[];
  tooShort?: boolean;
  notConfigured?: boolean;
  degraded?: boolean;
}

export interface ReverseGeocodeResponse {
  address: string | null;
  outOfArea?: boolean;
  notConfigured?: boolean;
  degraded?: boolean;
}

export type CancelReason =
  | "changed_mind"
  | "found_other_provider"
  | "provider_too_late"
  | "price_too_high"
  | "emergency"
  | "other";

export function fetchEstimate(
  api: ApiClient,
  input: EstimateInput,
  signal?: AbortSignal,
): Promise<Estimate> {
  return api.post<Estimate>("/api/v1/bookings/estimate", {
    body: input,
    signal,
  });
}

export function createBooking(
  api: ApiClient,
  input: CreateBookingInput,
  signal?: AbortSignal,
): Promise<Booking> {
  return api.post<Booking>("/api/v1/bookings", { body: input, signal });
}

export function fetchBooking(
  api: ApiClient,
  bookingId: string,
  signal?: AbortSignal,
): Promise<Booking> {
  return api.get<Booking>(`/api/v1/bookings/${bookingId}`, { signal });
}

export function fetchBookingEvents(
  api: ApiClient,
  bookingId: string,
  signal?: AbortSignal,
): Promise<BookingEvent[]> {
  return api.get<BookingEvent[]>(`/api/v1/bookings/${bookingId}/events`, {
    signal,
  });
}

export function cancelBooking(
  api: ApiClient,
  bookingId: string,
  reason: CancelReason,
  note?: string | null,
  signal?: AbortSignal,
): Promise<Booking> {
  return api.post<Booking>(`/api/v1/bookings/${bookingId}/cancel`, {
    signal,
    body: { reason, note: note?.trim() || null },
  });
}

export function fetchMyOffers(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BookingOffer[]> {
  return api.get<BookingOffer[]>("/api/v1/offers/mine", { signal });
}

/**
 * Explicit place search. The API sets one request per second for the whole
 * application, so this is never called as you type; the screen submits a
 * complete query (see ADR-0002 / geocoding policy).
 */
export function searchPlaces(
  api: ApiClient,
  query: string,
  signal?: AbortSignal,
): Promise<GeocodeSearchResponse> {
  return api.get<GeocodeSearchResponse>("/api/v1/geocode", {
    query: { q: query.trim() },
    signal,
  });
}

export function reverseGeocode(
  api: ApiClient,
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<ReverseGeocodeResponse> {
  return api.get<ReverseGeocodeResponse>("/api/v1/geocode", {
    query: { lat, lon },
    signal,
  });
}

/** Stable, non-secret request id for the idempotent booking create call. */
export function newClientRequestId(): string {
  const cryptoApi = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  // React Native's Hermes runtime may not ship crypto.randomUUID. A timestamp
  // plus random suffix is sufficient for idempotency (it is not a secret).
  const random = Math.random().toString(16).slice(2, 10);
  return `req-${Date.now().toString(16)}-${random}`;
}
