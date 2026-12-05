import type { Page, Route } from "@playwright/test";
import {
  ADMIN_ID,
  BOOKING_ID,
  CAPTURED_AT,
  CASH_PAYMENT_ID,
  PAYMENT_ID,
  PROVIDER_ID,
  adminBooking,
  booking as bookingFixture,
  intentFor,
  investigation as investigationFixture,
  investigationPage,
  payment as paymentFixture,
  provider as providerFixture,
  providerMatch as providerMatchFixture,
  qrPending,
  notification,
  session,
  user as userFixture,
  vehicle as vehicleFixture,
  type AdminBooking,
  type Booking,
  type InvestigationPage,
  type Payment,
  type PaymentIntent,
  type PaymentMethod,
  type NotificationRow,
  type Provider,
  type QrPendingPayment,
  type ReconciliationOutbox,
  type ReconciliationPayment,
  type SessionRow,
  type User,
  type Vehicle,
} from "./data";

export interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  body: unknown;
}

export interface MockState {
  requests: RecordedRequest[];
}

export interface RouteContext {
  route: Route;
  url: URL;
  body: unknown;
  state: MockState;
}

export interface RouteOverride {
  method: string;
  /** Matched against `pathname + search`, e.g. "/api/v1/me" or a RegExp. */
  path: string | RegExp;
  handler: (context: RouteContext) => Promise<void> | void;
}

export interface MockApiOptions {
  user?: User | null;
  /** Customer garage. Defaults to one vehicle so home/booking screens render. */
  vehicles?: Vehicle[];
  /** Every customer booking, newest first. */
  bookings?: import("./data").Booking[];
  /** Rows returned by `GET /api/v1/providers/search` (a list, not an object). */
  providerMatches?: import("./data").ProviderMatch[];
  notifications?: NotificationRow[];
  sessions?: SessionRow[];
  reviews?: import("./data").Review[];
  booking?: Booking;
  payments?: Payment[];
  providers?: Provider[];
  providerJobs?: Booking[];
  qrPending?: QrPendingPayment[];
  adminBookings?: AdminBooking[];
  reconciliation?: {
    payments: ReconciliationPayment[];
    outbox: ReconciliationOutbox[];
  };
  investigations?: InvestigationPage;
  intent?: (method: PaymentMethod) => PaymentIntent;
  overrides?: RouteOverride[];
}

export interface MockApi extends MockState {
  requestsFor(method: string, path: string | RegExp): RecordedRequest[];
  count(method: string, path: string | RegExp): number;
}

const API_GLOB = "**/api/v1/**";

function matches(path: string | RegExp, candidate: string): boolean {
  return typeof path === "string" ? path === candidate : path.test(candidate);
}

export function json(
  route: Route,
  body: unknown,
  status = 200,
): Promise<void> {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
    body: JSON.stringify(body),
  });
}

export function apiError(
  route: Route,
  status: number,
  code: string,
  message = code,
): Promise<void> {
  return json(route, { error: { code, message }, request_id: "e2e-request" }, status);
}

/**
 * Install one deterministic API mock for the whole page.
 *
 * The web app is started with `NEXT_PUBLIC_API_URL` pointing at its own origin,
 * so these routes never leave the browser and no API process is required.
 * Overrides run first and can await a gate to test "success only after the
 * server confirms" without arbitrary sleeps.
 */
export async function mockApi(
  page: Page,
  options: MockApiOptions = {},
): Promise<MockApi> {
  const state: MockState = { requests: [] };
  const user = options.user === undefined ? userFixture() : options.user;

  await page.route(API_GLOB, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const candidate = `${url.pathname}${url.search}`;
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postData() ?? null;
    }
    state.requests.push({ method, pathname: url.pathname, search: url.search, body });

    for (const override of options.overrides ?? []) {
      if (override.method !== method) continue;
      if (!matches(override.path, candidate)) continue;
      await override.handler({ route, url, body, state });
      return;
    }

    await defaultHandler(route, method, url, body, options, user);
  });

  return {
    ...state,
    requestsFor(method, path) {
      return state.requests.filter(
        (request) =>
          request.method === method &&
          matches(path, `${request.pathname}${request.search}`),
      );
    },
    count(method, path) {
      return state.requests.filter(
        (request) =>
          request.method === method &&
          matches(path, `${request.pathname}${request.search}`),
      ).length;
    },
  };
}

async function defaultHandler(
  route: Route,
  method: string,
  url: URL,
  body: unknown,
  options: MockApiOptions,
  user: User | null,
): Promise<void> {
  const path = url.pathname;

  if (method === "GET" && path === "/api/v1/me") {
    if (!user) return apiError(route, 401, "unauthenticated", "Please sign in again.");
    return json(route, user);
  }

  if (method === "POST" && path === "/api/v1/auth/refresh") {
    return apiError(route, 401, "unauthenticated", "Please sign in again.");
  }

  if (method === "POST" && path === "/api/v1/auth/logout") {
    return route.fulfill({ status: 204, body: "" });
  }

  if (method === "GET" && path === "/api/v1/admin/stats") {
    return json(route, {
      users: 12,
      providers: 4,
      verified_providers: 3,
      bookings: 9,
      open_bookings: 2,
      captured_revenue_paise: 540_000,
    });
  }

  if (method === "GET" && path === "/api/v1/admin/kyc") {
    return json(route, []);
  }

  if (method === "GET" && path === "/api/v1/admin/providers") {
    return json(route, options.providers ?? [providerFixture()]);
  }

  if (method === "GET" && path === "/api/v1/admin/bookings") {
    return json(route, options.adminBookings ?? [adminBooking()]);
  }

  if (method === "GET" && path === "/api/v1/admin/payments/reconciliation") {
    return json(
      route,
      options.reconciliation ?? { payments: [], outbox: [] },
    );
  }

  if (method === "GET" && path === "/api/v1/admin/payments/qr-pending") {
    return json(route, options.qrPending ?? [qrPending()]);
  }

  if (method === "GET" && path === "/api/v1/admin/payments/investigations") {
    return json(
      route,
      options.investigations ??
        investigationPage([investigationFixture()]),
    );
  }

  if (method === "GET" && path === "/api/v1/admin/audit") {
    return json(route, [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        actor_user_id: ADMIN_ID,
        action: "payment.qr_confirmed",
        entity_type: "payment",
        entity_id: PAYMENT_ID,
        payload: null,
        created_at: CAPTURED_AT,
      },
    ]);
  }

  if (method === "GET" && path === "/api/v1/providers/me") {
    return json(route, options.providers ?? []);
  }

  if (method === "GET" && path === "/api/v1/offers/mine") {
    return json(route, []);
  }

  if (method === "GET" && path === "/api/v1/bookings") {
    if (url.searchParams.get("as_role") === "provider") {
      return json(route, options.providerJobs ?? []);
    }
    if (options.bookings) return json(route, options.bookings);
    return json(route, options.booking ? [options.booking] : []);
  }

  if (method === "GET" && /^\/api\/v1\/bookings\/[^/]+\/review$/.test(path)) {
    const bookingId = path.split("/")[4]!;
    const found = (options.reviews ?? []).find((item) => item.booking_id === bookingId);
    if (!found) return apiError(route, 404, "not_found", "No review yet");
    return json(route, found);
  }

  if (method === "POST" && path === "/api/v1/bookings") {
    const payload = (body ?? {}) as Record<string, unknown>;
    return json(
      route,
      bookingFixture({
        id: BOOKING_ID,
        status: "searching",
        issue_tag: (payload.issue_tag as string | null) ?? null,
        service_id: (payload.service_id as string | null) ?? null,
        vehicle_id: String(payload.vehicle_id ?? ""),
        address: (payload.address as string | null) ?? null,
        scheduled_at: (payload.scheduled_at as string | null) ?? null,
        total_paise: 0,
      }),
      201,
    );
  }

  const bookingMatch = path.match(/^\/api\/v1\/bookings\/([^/]+)$/);
  if (method === "GET" && bookingMatch) {
    return json(route, options.booking ?? bookingFixture());
  }

  if (method === "GET" && /^\/api\/v1\/bookings\/[^/]+\/events$/.test(path)) {
    return json(route, []);
  }

  // `/providers/search` is a collection endpoint and must be resolved before
  // this single-provider route, otherwise the regex swallows it and every
  // caller receives one object where it expects a list.
  const providerMatch = path.match(/^\/api\/v1\/providers\/([^/]+)$/);
  if (
    method === "GET" &&
    providerMatch &&
    providerMatch[1] !== "me" &&
    providerMatch[1] !== "search"
  ) {
    const id = providerMatch[1];
    const found = (options.providers ?? []).find((item) => item.id === id);
    return json(route, found ?? providerFixture({ id }));
  }

  if (method === "GET" && path === "/api/v1/vehicles") {
    return json(route, options.vehicles ?? [vehicleFixture()]);
  }

  if (method === "POST" && path === "/api/v1/vehicles") {
    const payload = (body ?? {}) as Record<string, unknown>;
    return json(
      route,
      vehicleFixture({
        id: "88888888-8888-4888-8888-000000000001",
        make: String(payload.make ?? "Maruti Suzuki"),
        model: String(payload.model ?? "Swift"),
        plate: String(payload.plate ?? "TN38AB1234"),
      }),
      201,
    );
  }

  const vehicleMatch = path.match(/^\/api\/v1\/vehicles\/([^/]+)$/);
  if (vehicleMatch && method === "PATCH") {
    const id = vehicleMatch[1];
    const found = (options.vehicles ?? []).find((item) => item.id === id);
    return json(route, { ...(found ?? vehicleFixture()), ...(body as object), id });
  }
  if (vehicleMatch && method === "DELETE") {
    return route.fulfill({ status: 204, body: "" });
  }

  if (method === "GET" && path === "/api/v1/providers/search") {
    return json(
      route,
      options.providerMatches ?? [
        providerMatchFixture(),
        providerMatchFixture({
          id: "33333333-3333-4333-8333-444444444444",
          display_name: "RS Puram Auto Care",
          kind: "mechanic",
          rating: 4.6,
          distance_m: 1_800,
        }),
      ],
    );
  }

  if (method === "GET" && path === "/api/v1/me/notifications") {
    return json(route, options.notifications ?? [notification()]);
  }

  if (method === "POST" && /^\/api\/v1\/me\/notifications\/[^/]+\/read$/.test(path)) {
    return route.fulfill({ status: 204, body: "" });
  }

  if (method === "POST" && path === "/api/v1/me/notifications/read-all") {
    return route.fulfill({ status: 204, body: "" });
  }

  if (method === "GET" && path === "/api/v1/me/sessions") {
    return json(route, options.sessions ?? [session()]);
  }

  if (method === "DELETE" && /^\/api\/v1\/me\/sessions\/[^/]+$/.test(path)) {
    return route.fulfill({ status: 204, body: "" });
  }

  const paymentsMatch = path.match(/^\/api\/v1\/payments\/bookings\/([^/]+)$/);
  if (method === "GET" && paymentsMatch) {
    return json(route, options.payments ?? []);
  }

  if (method === "POST" && paymentsMatch) {
    const requested = (body as { method?: PaymentMethod } | null)?.method;
    const intent = options.intent ?? intentFor;
    return json(route, intent(requested ?? "razorpay"));
  }

  const cancelMatch = path.match(/^\/api\/v1\/payments\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const id = cancelMatch[1];
    const existing = (options.payments ?? []).find((item) => item.id === id);
    return json(
      route,
      existing
        ? { ...existing, status: "cancelled" }
        : paymentFixture({ id, status: "cancelled" }),
    );
  }

  const confirmMatch = path.match(/^\/api\/v1\/payments\/([^/]+)\/confirm-qr$/);
  if (method === "POST" && confirmMatch) {
    const reference =
      (body as { upi_reference?: string } | null)?.upi_reference ?? "UPI-TEST";
    return json(route, {
      id: confirmMatch[1],
      status: "captured",
      manual_reference: reference,
      captured_at: CAPTURED_AT,
    });
  }

  if (method === "POST" && /^\/api\/v1\/payments\/[^/]+\/capture$/.test(path)) {
    return json(route, paymentFixture({ status: "captured", captured_at: CAPTURED_AT }));
  }

  if (method === "POST" && /^\/api\/v1\/payments\/[^/]+\/cash$/.test(path)) {
    return json(
      route,
      paymentFixture({ id: CASH_PAYMENT_ID, method: "cash", status: "captured" }),
    );
  }

  return apiError(route, 404, "not_found", `No mock for ${method} ${path}`);
}

/** A deferred promise used to prove the UI waits for the API response. */
export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const API_BOOKING_ID = BOOKING_ID;
export const API_PROVIDER_ID = PROVIDER_ID;
