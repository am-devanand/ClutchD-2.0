import type {
  Booking,
  BookingOffer,
  Provider,
  ProviderKind,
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
}

export interface KycRecord {
  id: string;
  document_type: string;
  status: string;
  notes: string | null;
  created_at: string;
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
    },
  });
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

export function updateJobStatus(
  api: ApiClient,
  bookingId: string,
  status: string,
): Promise<Booking> {
  return api.post<Booking>(`/api/v1/bookings/${bookingId}/status`, {
    body: { status },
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
