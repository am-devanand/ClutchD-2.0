/**
 * Deterministic fixtures for the browser suite.
 *
 * Every id and timestamp is fixed so failures are reproducible. Nothing here
 * talks to a real account, the API process or Razorpay: the values only have
 * to match the documented wire shapes in `packages/contracts`.
 */

export const BOOKING_ID = "11111111-1111-4111-8111-111111111111";
export const PAYMENT_ID = "22222222-2222-4222-8222-222222222222";
export const CASH_PAYMENT_ID = "22222222-2222-4222-8222-333333333333";
export const PROVIDER_ID = "33333333-3333-4333-8333-333333333333";
export const OWNER_ID = "44444444-4444-4444-8444-444444444444";
export const MEMBER_ID = "55555555-5555-4555-8555-555555555555";
export const CUSTOMER_ID = "66666666-6666-4666-8666-666666666666";
export const ADMIN_ID = "77777777-7777-4777-8777-777777777777";
export const VEHICLE_ID = "88888888-8888-4888-8888-888888888888";

export const CREATED_AT = "2026-12-01T09:30:00Z";
export const CAPTURED_AT = "2026-12-01T10:15:00Z";

export const TOTAL_PAISE = 118_000; // ₹1,180.00 including GST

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

export type BookingStatus =
  | "searching"
  | "assigned"
  | "en_route"
  | "in_progress"
  | "payment_pending"
  | "completed"
  | "cancelled"
  | "expired";

export interface Booking {
  id: string;
  customer_id: string;
  vehicle_id: string;
  provider_id: string | null;
  can_invoice?: boolean | string;
  provider_owner_user_id?: string | null;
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

export type PaymentMethod = "razorpay" | "cash" | "qr";

export interface Payment {
  id: string;
  booking_id: string;
  method: PaymentMethod;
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

export interface PaymentIntent {
  payment_id: string;
  method: PaymentMethod;
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  razorpay_key_id: string | null;
  upi_uri: string | null;
}

export interface Provider {
  id: string;
  owner_user_id: string;
  kind: "mechanic" | "virtual_garage" | "physical_garage";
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
  created_at: string;
}

export interface QrPendingPayment {
  id: string;
  booking_id: string;
  status: string;
  amount_paise: number;
  currency: string;
  booking_total_paise: number;
  booking_currency: string;
  booking_status: string;
  created_at: string;
}

export interface AdminBooking {
  id: string;
  status: string;
  customer_id: string;
  provider_id: string | null;
  total_paise: number;
  issue_tag: string | null;
  created_at: string;
}

export interface ReconciliationPayment {
  id: string;
  booking_id: string;
  method: string;
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  gateway_amount_paise: number | null;
  gateway_currency: string | null;
  gateway_captured_at: string | null;
  manual_reference: string | null;
  manual_reconciliation_required: boolean;
  failure_reason: string | null;
  captured_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

export interface ReconciliationOutbox {
  id: string;
  topic: string;
  dedupe_key: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
  published_at: string | null;
}

export type InvestigationCategory =
  | "webhook_unmatched"
  | "webhook_unknown_order"
  | "manual_reference_duplicate";

export interface InvestigationItem {
  id: string;
  topic: string;
  category: InvestigationCategory;
  state: "pending" | "terminal" | "manual_review";
  created_at: string;
  published_at: string | null;
  payment_id: string | null;
  booking_id: string | null;
  payment_status: string | null;
  booking_status: string | null;
  event_type: string | null;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  attempts: number | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  terminal: boolean | null;
  webhook: {
    event_id: string;
    event_type: string;
    status: string;
    outcome: string | null;
    attempts: number;
    processed_at: string | null;
    last_seen_at: string | null;
  } | null;
  reason: string | null;
  manual_reference: string | null;
  kept_manual_reference: string | null;
  normalized_reference: string | null;
  kept_payment_id: string | null;
  manual_reconciliation_required: boolean | null;
  refund_executed: boolean | null;
}

export interface InvestigationPage {
  items: InvestigationItem[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export function user(overrides: Partial<User> = {}): User {
  return {
    id: CUSTOMER_ID,
    email: "customer@example.test",
    phone: null,
    full_name: "Meera Customer",
    locale: "en",
    is_active: true,
    mfa_enabled: false,
    roles: ["customer"],
    created_at: CREATED_AT,
    ...overrides,
  };
}

export const adminUser = (): User =>
  user({
    id: ADMIN_ID,
    email: "admin@example.test",
    full_name: "Asha Admin",
    roles: ["admin"],
  });

export const ownerUser = (): User =>
  user({
    id: OWNER_ID,
    email: "owner@example.test",
    full_name: "Owen Owner",
    roles: ["provider"],
  });

export const memberUser = (): User =>
  user({
    id: MEMBER_ID,
    email: "member@example.test",
    full_name: "Mala Member",
    roles: ["provider"],
  });

export function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: BOOKING_ID,
    customer_id: CUSTOMER_ID,
    vehicle_id: VEHICLE_ID,
    provider_id: PROVIDER_ID,
    status: "payment_pending",
    issue_tag: "brake_issue",
    service_id: null,
    description: "Front brake pads are squealing.",
    location_lat: 11.0168,
    location_lon: 76.9558,
    address: "RS Puram, Coimbatore",
    scheduled_at: null,
    assigned_at: CREATED_AT,
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    cancelled_by: null,
    cancel_reason: null,
    currency: "INR",
    service_paise: 80_000,
    distance_m: 4_200,
    distance_km: 4.2,
    distance_rate_paise_per_km: 100,
    distance_fee_paise: 4_200,
    convenience_fee_paise: 15_800,
    cancellation_fee_paise: 0,
    subtotal_paise: 100_000,
    gst_rate_bp: 1800,
    gst_paise: 18_000,
    total_paise: TOTAL_PAISE,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
}

export function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    method: "razorpay",
    status: "created",
    amount_paise: TOTAL_PAISE,
    currency: "INR",
    gateway_order_id: "order_test_existing",
    gateway_payment_id: null,
    manual_reference: null,
    manual_reconciliation_required: false,
    failure_reason: null,
    captured_at: null,
    created_at: CREATED_AT,
    ...overrides,
  };
}

export function provider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: PROVIDER_ID,
    owner_user_id: OWNER_ID,
    kind: "physical_garage",
    display_name: "Kovai Motor Works",
    status: "verified",
    verified: true,
    available: true,
    penalized: false,
    rating: 4.8,
    rating_count: 42,
    base_lat: 11.0168,
    base_lon: 76.9558,
    address_line: "12 Cross Cut Road",
    city: "Coimbatore",
    phone: null,
    upi_id: "kovai@upi",
    description: null,
    expertise: ["brakes", "engine"],
    services: [],
    created_at: CREATED_AT,
    ...overrides,
  };
}

export function qrPending(overrides: Partial<QrPendingPayment> = {}): QrPendingPayment {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    status: "pending",
    amount_paise: TOTAL_PAISE,
    currency: "INR",
    booking_total_paise: TOTAL_PAISE,
    booking_currency: "INR",
    booking_status: "payment_pending",
    created_at: CREATED_AT,
    ...overrides,
  };
}

export function adminBooking(overrides: Partial<AdminBooking> = {}): AdminBooking {
  return {
    id: BOOKING_ID,
    status: "payment_pending",
    customer_id: CUSTOMER_ID,
    provider_id: PROVIDER_ID,
    total_paise: TOTAL_PAISE,
    issue_tag: "brakes",
    created_at: CREATED_AT,
    ...overrides,
  };
}

export function reconciliationPayment(
  overrides: Partial<ReconciliationPayment> = {},
): ReconciliationPayment {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    method: "razorpay",
    status: "refund_pending",
    amount_paise: TOTAL_PAISE,
    currency: "INR",
    gateway_order_id: "order_test_existing",
    gateway_payment_id: "pay_test_late",
    gateway_amount_paise: TOTAL_PAISE,
    gateway_currency: "INR",
    gateway_captured_at: CAPTURED_AT,
    manual_reference: null,
    manual_reconciliation_required: true,
    failure_reason: "payment_not_active",
    captured_at: null,
    refunded_at: null,
    created_at: CREATED_AT,
    ...overrides,
  };
}

export function outboxItem(
  overrides: Partial<ReconciliationOutbox> = {},
): ReconciliationOutbox {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    topic: "payment.manual_settlement_conflict",
    dedupe_key: "payment.manual_settlement_conflict:test",
    payload: {
      reason: "duplicate_manual_reference",
      payment_id: PAYMENT_ID,
      booking_id: BOOKING_ID,
    },
    created_at: CREATED_AT,
    published_at: null,
    ...overrides,
  };
}

export function investigation(
  overrides: Partial<InvestigationItem> = {},
): InvestigationItem {
  return {
    id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    topic: "payment.webhook_unknown_order",
    category: "webhook_unknown_order",
    state: "terminal",
    created_at: CAPTURED_AT,
    published_at: null,
    payment_id: null,
    booking_id: null,
    payment_status: null,
    booking_status: null,
    event_type: "order.paid",
    gateway_order_id: "order_unmatched_1",
    gateway_payment_id: "pay_unmatched_1",
    attempts: 8,
    first_seen_at: "2026-12-01T09:45:00Z",
    last_seen_at: "2026-12-01T10:00:00Z",
    terminal: true,
    webhook: {
      event_id: "evt_unknown_1",
      event_type: "order.paid",
      status: "ignored",
      outcome: "unknown_order",
      attempts: 8,
      processed_at: CAPTURED_AT,
      last_seen_at: "2026-12-01T10:00:00Z",
    },
    reason: "retry_exhausted",
    manual_reference: null,
    kept_manual_reference: null,
    normalized_reference: null,
    kept_payment_id: null,
    manual_reconciliation_required: null,
    refund_executed: null,
    ...overrides,
  };
}

export function investigationPage(
  items: InvestigationItem[],
  overrides: Partial<InvestigationPage> = {},
): InvestigationPage {
  return {
    items,
    total: items.length,
    limit: 25,
    offset: 0,
    has_more: false,
    ...overrides,
  };
}

export function intentFor(method: PaymentMethod): PaymentIntent {
  return {
    payment_id: method === "cash" ? CASH_PAYMENT_ID : PAYMENT_ID,
    method,
    status: "created",
    amount_paise: TOTAL_PAISE,
    currency: "INR",
    gateway_order_id: method === "razorpay" ? "order_test_existing" : null,
    razorpay_key_id: null,
    upi_uri: null,
  };
}

/* ── Customer application fixtures ─────────────────────────────────────── */

export const UPCOMING_BOOKING_ID = "11111111-1111-4111-8111-222222222222";
export const HISTORY_BOOKING_ID = "11111111-1111-4111-8111-333333333333";
export const SECOND_VEHICLE_ID = "88888888-8888-4888-8888-999999999999";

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

export interface Review {
  id: string;
  booking_id: string;
  provider_id: string;
  rating: number;
  comment: string | null;
  created_at: string;
}

/**
 * Relative to the run, not to a fixed date: "upcoming" is a product rule, so a
 * pinned timestamp would start failing the moment the fixture aged past it.
 *
 * The *time of day* is pinned to 09:30 IST (04:00 UTC) on the target date. Using
 * the wall clock would make the rendered appointment time drift by the hour the
 * suite happens to run, which flakes the screenshot comparison for a reason that
 * has nothing to do with the UI.
 */
function isoDaysFromNow(days: number): string {
  const target = new Date(Date.now() + days * 86_400_000);
  target.setUTCHours(4, 0, 0, 0);
  return target.toISOString();
}

export function vehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return {
    id: VEHICLE_ID,
    make: "Maruti Suzuki",
    model: "Swift",
    year: 2021,
    fuel_type: "petrol",
    transmission: "manual",
    colour: "Pearl white",
    plate: "TN38AB1234",
    odometer_km: 41_250,
    nickname: "The blue one",
    created_at: CREATED_AT,
    ...overrides,
  };
}

export const secondVehicle = (): Vehicle =>
  vehicle({
    id: SECOND_VEHICLE_ID,
    make: "Tata",
    model: "Nexon EV",
    year: 2023,
    fuel_type: "electric",
    transmission: "automatic",
    colour: "Teal",
    plate: "TN38EV9876",
    odometer_km: null,
    nickname: null,
  });

/**
 * A booking the customer already scheduled in the future. It stays open-ended
 * ("assigned", not "payment_pending") so opening its detail page does not pull
 * the payment fixtures into an unrelated assertion.
 */
export const upcomingBooking = (): Booking =>
  booking({
    id: UPCOMING_BOOKING_ID,
    status: "assigned",
    issue_tag: "flat_tire",
    service_id: null,
    description: "Rear tyre keeps losing pressure.",
    scheduled_at: isoDaysFromNow(3),
    total_paise: 0,
  });

/** A closed booking with an invoice, used by the History screen. */
export const historyBooking = (): Booking =>
  booking({
    id: HISTORY_BOOKING_ID,
    status: "completed",
    issue_tag: "brake_issue",
    service_id: null,
    completed_at: CREATED_AT,
    scheduled_at: null,
  });

export interface ProviderMatch extends Provider {
  distance_m: number;
  score: number;
}

export function providerMatch(overrides: Partial<ProviderMatch> = {}): ProviderMatch {
  return {
    ...provider(),
    distance_m: 4_200,
    score: 3.5,
    ...overrides,
  };
}

export function review(overrides: Partial<Review> = {}): Review {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    booking_id: HISTORY_BOOKING_ID,
    provider_id: PROVIDER_ID,
    rating: 5,
    comment: "Done in one visit.",
    created_at: CREATED_AT,
    ...overrides,
  };
}

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  booking_id: string | null;
  read: boolean;
  created_at: string;
}

export function notification(overrides: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    type: "booking.assigned",
    title: "A provider accepted your request",
    body: "Kovai Motor Works is on the way.",
    booking_id: BOOKING_ID,
    read: false,
    created_at: CREATED_AT,
    ...overrides,
  };
}

export interface SessionRow {
  id: string;
  current: boolean;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
  expires_at: string;
}

export function session(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb",
    current: true,
    user_agent: "Playwright Chromium",
    ip_address: "127.0.0.1",
    created_at: CREATED_AT,
    expires_at: isoDaysFromNow(30),
    ...overrides,
  };
}
