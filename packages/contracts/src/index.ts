/**
 * Shared API contract types (transport shapes only).
 *
 * Kept in sync with apps/api/app/schemas/__init__.py. Money fields are always
 * integer paise. Field names are snake_case to match the wire format; the web
 * UI formats them at the edge.
 */

export type Locale = "en" | "ta";
export type ProviderKind = "mechanic" | "virtual_garage" | "physical_garage";
export type BookingStatus =
  | "searching"
  | "assigned"
  | "en_route"
  | "in_progress"
  | "payment_pending"
  | "completed"
  | "cancelled"
  | "expired";

export interface User {
  id: string;
  email: string;
  phone: string | null;
  full_name: string;
  locale: string;
  is_active: boolean;
  mfa_enabled: boolean;
  roles: string[];
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  refresh_token?: string | null;
  csrf_token?: string | null;
  user: User;
}

export interface Vehicle {
  id: string;
  make: string;
  model: string;
  year: number | null;
  fuel_type: string | null;
  transmission: string | null;
  colour: string | null;
  plate: string;
  odometer_km: number | null;
  nickname: string | null;
  created_at: string;
}

export interface VirtualGarageDetails {
  storage_capacity: number;
  access_hours: string | null;
  pickup_available: boolean;
}

export interface Provider {
  id: string;
  owner_user_id: string;
  kind: ProviderKind;
  display_name: string;
  status: string;
  verified: boolean;
  available: boolean;
  penalized: boolean;
  rating: number;
  rating_count: number;
  base_lat: number;
  base_lon: number;
  address_line: string | null;
  city: string;
  phone: string | null;
  upi_id: string | null;
  description: string | null;
  expertise: string[];
  services: string[];
  /** Present only for Virtual Garage providers with a details row. */
  virtual_garage_details: VirtualGarageDetails | null;
  created_at: string;
}

export interface ProviderMatch extends Provider {
  distance_m: number;
  score: number;
}

export interface Booking {
  id: string;
  customer_id: string;
  vehicle_id: string;
  provider_id: string | null;
  /** Server-derived: true only for the owner of the assigned provider. */
  can_invoice?: boolean;
  /** Server-derived owner of the assigned provider profile, when there is one. */
  provider_owner_user_id?: string | null;
  /** Public provider identity shown to the customer once a provider is assigned. */
  provider_name?: string | null;
  provider_kind?: string | null;
  provider_rating?: number | null;
  provider_city?: string | null;
  status: BookingStatus;
  issue_tag: string | null;
  service_id: string | null;
  description: string | null;
  location_lat: number;
  location_lon: number;
  address: string | null;
  scheduled_at: string | null;
  assigned_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  currency: string;
  service_paise: number;
  distance_m: number;
  distance_km: number;
  distance_rate_paise_per_km: number;
  distance_fee_paise: number;
  convenience_fee_paise: number;
  cancellation_fee_paise: number;
  subtotal_paise: number;
  gst_rate_bp: number;
  gst_paise: number;
  total_paise: number;
  created_at: string;
  updated_at: string;
}

export interface OfferBooking {
  id: string;
  issue_tag: string | null;
  service_id: string | null;
  scheduled_at: string | null;
  created_at: string;
}

export interface BookingOffer {
  id: string;
  booking_id: string;
  provider_id: string;
  status: string;
  score: number;
  distance_m: number;
  expires_at: string;
  created_at: string;
  /** The job a provider is deciding on. Never includes customer identity. */
  booking?: OfferBooking | null;
}

/**
 * Inputs for the pre-booking estimate. No money field is accepted: the server
 * derives the band, distance and fees from the taxonomy and the provider
 * network.
 */
export interface EstimateInput {
  vehicle_id?: string | null;
  issue_tag?: string | null;
  service_id?: string | null;
  lat: number;
  lon: number;
  scheduled_at?: string | null;
}

/**
 * An honest pre-booking price band. This is never a confirmed invoice; the
 * confirmed `Quote` is produced after the provider submits the real amount.
 */
export interface Estimate {
  kind: "estimate";
  currency: string;
  issue_tag: string | null;
  service_id: string | null;
  service_paise_min: number;
  service_paise_max: number;
  distance_km_min: number;
  distance_km_max: number;
  distance_rate_paise_per_km: number;
  distance_fee_paise_min: number;
  distance_fee_paise_max: number;
  convenience_fee_paise: number;
  gst_rate_bp: number;
  gst_paise_min: number;
  gst_paise_max: number;
  subtotal_paise_min: number;
  subtotal_paise_max: number;
  total_paise_min: number;
  total_paise_max: number;
  is_night: boolean;
  provider_available: boolean;
  nearest_provider_distance_m: number | null;
  search_radius_km: number;
  service_area_min_lat: number;
  service_area_max_lat: number;
  service_area_min_lon: number;
  service_area_max_lon: number;
  /** Advance notice a scheduled booking needs, derived from the offer TTL. */
  scheduled_min_lead_minutes: number;
}

export interface Quote {
  booking_id: string;
  currency: string;
  service_paise: number;
  distance_km: number;
  distance_rate_paise_per_km: number;
  distance_fee_paise: number;
  convenience_fee_paise: number;
  cancellation_fee_paise: number;
  subtotal_paise: number;
  gst_rate_bp: number;
  gst_paise: number;
  total_paise: number;
}

export interface PaymentIntent {
  payment_id: string;
  method: "razorpay" | "cash" | "qr";
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  razorpay_key_id: string | null;
  upi_uri: string | null;
}

export interface Payment {
  id: string;
  booking_id: string;
  method: "razorpay" | "cash" | "qr";
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  gateway_amount_paise?: number | null;
  gateway_currency?: string | null;
  gateway_captured_at?: string | null;
  manual_reference?: string | null;
  manual_reconciliation_required?: boolean;
  failure_reason?: string | null;
  captured_at?: string | null;
  refunded_at?: string | null;
  created_at: string;
}

export interface Review {
  id: string;
  booking_id: string;
  provider_id: string;
  rating: number;
  comment: string | null;
  created_at: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
  request_id: string;
}
