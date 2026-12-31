import type {
  Booking,
  BookingOffer,
  Provider,
  ProviderKind,
  Quote,
} from "@clutchd/contracts";
import type { ApiClient } from "@clutchd/mobile-core/api";

export interface CreateProviderInput {
  kind: ProviderKind;
  displayName: string;
  lat: number;
  lon: number;
  city: string;
  phone?: string | null;
  description?: string | null;
  addressLine?: string | null;
  /** Canonical expertise ids implied by the selected services. */
  expertise: readonly string[];
  /** Canonical service ids the provider offers. */
  services: readonly string[];
  /** Virtual Garage only: stored vehicle capacity. */
  storageCapacity?: number | null;
  /** Virtual Garage only: free-text access hours (max 80 chars server-side). */
  accessHours?: string | null;
  /** Virtual Garage only: pickup service availability. */
  pickupAvailable?: boolean | null;
}

/**
 * Sorted, de-duplicated ids for the wire.
 *
 * Ordering is deliberate: the API persists both lists sorted, so a caller that
 * compares request and response does not see a spurious difference.
 */
function canonicalIds(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export interface KycRecord {
  id: string;
  document_type: string;
  status: string;
  upload_status?: string;
  scan_status?: string;
  is_legacy?: boolean;
  mime_type?: string | null;
  size_bytes?: number | null;
  rejection_reason?: string | null;
  uploaded_at?: string | null;
  notes: string | null;
  created_at: string;
}

export interface KycUploadFile {
  uri: string;
  name: string;
  mimeType: string;
}

export interface UploadKycDocumentInput {
  documentType: string;
  identifierMasked?: string;
  file: KycUploadFile;
  idempotencyKey?: string;
}

export function fetchMyProviders(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<Provider[]> {
  return api.get<Provider[]>("/api/v1/providers/me", { signal });
}

export function createProvider(
  api: ApiClient,
  input: CreateProviderInput,
  signal?: AbortSignal,
): Promise<Provider> {
  return api.post<Provider>("/api/v1/providers", {
    signal,
    body: {
      kind: input.kind,
      display_name: input.displayName.trim(),
      lat: input.lat,
      lon: input.lon,
      city: input.city.trim() || "Coimbatore",
      phone: input.phone?.trim() || null,
      description: input.description?.trim() || null,
      address_line: input.addressLine?.trim() || null,
      expertise: canonicalIds(input.expertise),
      services: canonicalIds(input.services),
      ...(input.kind === "virtual_garage"
        ? {
            storage_capacity: input.storageCapacity ?? 0,
            access_hours: input.accessHours?.trim() || null,
            pickup_available: Boolean(input.pickupAvailable),
          }
        : {}),
    },
  });
}

/**
 * Replace one provider's capabilities.
 *
 * Uses the existing owner-only `PATCH /providers/{id}` route. The API validates
 * every id against the canonical taxonomy and re-derives the expertise union,
 * so a client cannot widen its own dispatch eligibility with an unknown id.
 */
export function updateCapabilities(
  api: ApiClient,
  providerId: string,
  input: { services: readonly string[]; expertise?: readonly string[] },
  signal?: AbortSignal,
): Promise<Provider> {
  const body: Record<string, unknown> = {
    services: canonicalIds(input.services),
  };
  if (input.expertise !== undefined) {
    body.expertise = canonicalIds(input.expertise);
  }
  return api.patch<Provider>(`/api/v1/providers/${providerId}`, {
    signal,
    body,
  });
}

export interface UpdateProviderProfileInput {
  displayName?: string;
  city?: string;
  addressLine?: string | null;
  phone?: string | null;
  description?: string | null;
  lat?: number;
  lon?: number;
  storageCapacity?: number;
  accessHours?: string | null;
  pickupAvailable?: boolean;
  services?: readonly string[];
  expertise?: readonly string[];
}

/**
 * Partial profile update via `PATCH /providers/{id}`. Only keys the caller
 * actually provides are sent, so unspecified fields keep their saved values
 * server-side. Coordinates are sent only when the caller changed them.
 */
export function updateProviderProfile(
  api: ApiClient,
  providerId: string,
  input: UpdateProviderProfileInput,
  signal?: AbortSignal,
): Promise<Provider> {
  const body: Record<string, unknown> = {};
  if (input.displayName !== undefined) body.display_name = input.displayName.trim();
  if (input.city !== undefined) body.city = input.city.trim();
  if (input.addressLine !== undefined) body.address_line = input.addressLine?.trim() || null;
  if (input.phone !== undefined) body.phone = input.phone?.trim() || null;
  if (input.description !== undefined) body.description = input.description?.trim() || null;
  if (input.lat !== undefined) body.lat = input.lat;
  if (input.lon !== undefined) body.lon = input.lon;
  if (input.storageCapacity !== undefined) body.storage_capacity = input.storageCapacity;
  if (input.accessHours !== undefined) body.access_hours = input.accessHours?.trim() || null;
  if (input.pickupAvailable !== undefined) body.pickup_available = input.pickupAvailable;
  if (input.services !== undefined) body.services = canonicalIds(input.services);
  if (input.expertise !== undefined) body.expertise = canonicalIds(input.expertise);
  return api.patch<Provider>(`/api/v1/providers/${providerId}`, { signal, body });
}

export function updateAvailability(
  api: ApiClient,
  providerId: string,
  available: boolean,
  signal?: AbortSignal,
): Promise<Provider> {
  return api.patch<Provider>(`/api/v1/providers/${providerId}`, {
    signal,
    body: { available },
  });
}

export function fetchOffers(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BookingOffer[]> {
  return api.get<BookingOffer[]>("/api/v1/offers/mine", { signal });
}

export function acceptOffer(
  api: ApiClient,
  offerId: string,
): Promise<Booking> {
  return api.post<Booking>(`/api/v1/offers/${offerId}/accept`, {});
}

export function declineOffer(
  api: ApiClient,
  offerId: string,
): Promise<void> {
  return api.post<void>(`/api/v1/offers/${offerId}/decline`, {});
}

export function fetchProviderJobs(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<Booking[]> {
  return api.get<Booking[]>("/api/v1/bookings", {
    query: { as_role: "provider", limit: 50 },
    signal,
  });
}

export function fetchBooking(
  api: ApiClient,
  bookingId: string,
  signal?: AbortSignal,
): Promise<Booking> {
  return api.get<Booking>(`/api/v1/bookings/${bookingId}`, { signal });
}

/**
 * Load a booking only when the route supplied an id.
 *
 * A missing route param must not trigger `GET /api/v1/bookings/`, which is the
 * collection path rather than a detail path. Returning null keeps the screen in
 * its existing not-found state without an API call.
 */
export function fetchBookingOrNull(
  api: ApiClient,
  bookingId: string | null | undefined,
  signal?: AbortSignal,
): Promise<Booking | null> {
  if (!bookingId) return Promise.resolve(null);
  return fetchBooking(api, bookingId, signal);
}

export function updateJobStatus(
  api: ApiClient,
  bookingId: string,
  status: string,
  signal?: AbortSignal,
): Promise<Booking> {
  return api.post<Booking>(`/api/v1/bookings/${bookingId}/status`, {
    signal,
    body: { status },
  });
}

/**
 * Finalise the server-owned invoice.
 *
 * `servicePaise` is the only client money field allowed here. Distance,
 * convenience, cancellation and GST are computed and persisted by the API; the
 * caller must never send or derive the total.
 */
export function finalizeInvoice(
  api: ApiClient,
  bookingId: string,
  servicePaise: number,
  signal?: AbortSignal,
): Promise<Quote> {
  return api.post<Quote>(`/api/v1/bookings/${bookingId}/finalize`, {
    signal,
    body: { service_paise: servicePaise },
  });
}

export function fetchKyc(
  api: ApiClient,
  providerId: string,
  signal?: AbortSignal,
): Promise<KycRecord[]> {
  return api.get<KycRecord[]>(`/api/v1/providers/${providerId}/kyc`, {
    signal,
  });
}

export function uploadKycDocument(
  api: ApiClient,
  providerId: string,
  input: UploadKycDocumentInput,
  signal?: AbortSignal,
): Promise<KycRecord> {
  const form = new FormData();
  form.append("document_type", input.documentType);
  const masked = input.identifierMasked?.trim();
  if (masked) {
    form.append("identifier_masked", masked);
  }
  // React Native FormData expects a { uri, name, type } descriptor.
  form.append(
    "file",
    {
      uri: input.file.uri,
      name: input.file.name,
      type: input.file.mimeType,
    } as unknown as Blob,
  );
  const headers: Record<string, string> = {};
  if (input.idempotencyKey?.trim()) {
    headers["Idempotency-Key"] = input.idempotencyKey.trim();
  }
  return api.post<KycRecord>(
    `/api/v1/providers/${providerId}/kyc/upload`,
    {
      signal,
      headers,
      body: form,
    },
  );
}

/** @deprecated Use uploadKycDocument for VG-02 evidence-backed KYC uploads. */
export function submitKyc(
  api: ApiClient,
  providerId: string,
  documentType: string,
  identifierMasked: string,
  signal?: AbortSignal,
): Promise<{ id: string; status: string }> {
  return api.post<{ id: string; status: string }>(
    `/api/v1/providers/${providerId}/kyc`,
    {
      signal,
      body: {
        document_type: documentType,
        identifier_masked: identifierMasked.trim() || null,
      },
    },
  );
}
