/**
 * Framework-free helpers for the admin console.
 *
 * The admin page loads each section independently. These helpers keep the
 * failure isolation, money parsing and QR-settlement validation testable with
 * `node --test` without a DOM or a live API.
 */

export interface SectionResult<T> {
  data: T | null;
  error: unknown;
}

/**
 * Run one section loader without letting its rejection escape. Callers store
 * the result per section, so a single failed endpoint cannot blank the page.
 */
export async function loadSection<T>(
  loader: () => Promise<T>,
): Promise<SectionResult<T>> {
  try {
    return { data: await loader(), error: null };
  } catch (error) {
    return { data: null, error };
  }
}

export interface ReconciliationAmounts {
  amount_paise: number;
  currency: string;
  gateway_amount_paise: number | null;
  gateway_currency: string | null;
}

export interface ReconciliationMismatch {
  amount: boolean;
  currency: boolean;
  differencePaise: number | null;
}

/** Compare the server invoice with the gateway evidence, if any exists. */
export function reconciliationMismatch(
  payment: ReconciliationAmounts,
): ReconciliationMismatch {
  const amount =
    payment.gateway_amount_paise !== null &&
    payment.gateway_amount_paise !== payment.amount_paise;
  const currency =
    payment.gateway_currency !== null &&
    payment.gateway_currency !== payment.currency;
  return {
    amount,
    currency,
    differencePaise:
      payment.gateway_amount_paise === null
        ? null
        : Math.abs(payment.gateway_amount_paise - payment.amount_paise),
  };
}

/** Booking detail links are always internal and URL-safe. */
export function bookingHref(bookingId: string): string {
  return `/bookings/${encodeURIComponent(bookingId)}`;
}

/** True when a value can be rendered without inventing evidence. */
export function isPresent(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

/**
 * Parse a rupee input into integer paise without floating point drift.
 * Accepts at most two decimal places and rejects signs, separators and
 * exponent notation.
 */
export function parseAmountToPaise(input: string): number | null {
  const value = input.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [rupees, fraction = ""] = value.split(".");
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

/** Render integer paise as a plain input value (no currency symbol). */
export function amountInputFromPaise(paise: number): string {
  if (!Number.isInteger(paise) || paise < 0) return "";
  const rupees = Math.trunc(paise / 100);
  const fraction = paise % 100;
  return fraction === 0
    ? String(rupees)
    : `${rupees}.${String(fraction).padStart(2, "0")}`;
}

export interface QrSettlementDraft {
  amount: string;
  reference: string;
  acknowledged: boolean;
  expectedPaise: number;
}

export type QrValidationError =
  | "amount_required"
  | "amount_invalid"
  | "amount_mismatch"
  | "reference_required"
  | "reference_too_short"
  | "acknowledgement_required";

/**
 * Validate before POSTing. The server re-checks the invoice amount; this only
 * prevents an obviously invalid request from leaving the browser.
 */
export function validateQrSettlement(
  draft: QrSettlementDraft,
): QrValidationError | null {
  if (!draft.amount.trim()) return "amount_required";
  const amountPaise = parseAmountToPaise(draft.amount);
  if (amountPaise === null) return "amount_invalid";
  if (amountPaise !== draft.expectedPaise) return "amount_mismatch";

  const reference = draft.reference.trim();
  if (!reference) return "reference_required";
  if (reference.length < 4) return "reference_too_short";
  if (!draft.acknowledged) return "acknowledgement_required";
  return null;
}

export type QrFailureKind =
  | "amount_mismatch"
  | "currency_mismatch"
  | "already_settled"
  | "duplicate"
  | "reference_conflict"
  | "booking_closed"
  | "invalid_payment"
  | "validation"
  | "forbidden"
  | "not_found"
  | "network"
  | "unknown";

/**
 * Map the API error contract to a stable UI state. The caller decides whether
 * to refresh the queue: stale/duplicate failures always mean the row may no
 * longer be actionable.
 */
export function classifyQrFailure(
  error: { status?: number; code?: string } | null | undefined,
): QrFailureKind {
  if (!error) return "network";
  switch (error.code) {
    case "amount_mismatch":
      return "amount_mismatch";
    case "currency_mismatch":
      return "currency_mismatch";
    case "already_paid":
      return "already_settled";
    case "duplicate_capture":
      return "duplicate";
    case "manual_reference_conflict":
      return "reference_conflict";
    case "booking_not_payable":
    case "invalid_status":
      return "booking_closed";
    case "invalid_payment":
      return "invalid_payment";
    case "validation_error":
    case "invalid_payload":
      return "validation";
    case "forbidden":
      return "forbidden";
    case "not_found":
      return "not_found";
    default:
      break;
  }
  if (error.status === 403) return "forbidden";
  if (error.status === 404) return "not_found";
  if (error.status === undefined) return "network";
  return "unknown";
}

export function shouldRefreshQrQueue(kind: QrFailureKind): boolean {
  return (
    kind === "already_settled" ||
    kind === "duplicate" ||
    kind === "booking_closed" ||
    kind === "invalid_payment" ||
    kind === "not_found" ||
    kind === "amount_mismatch" ||
    kind === "currency_mismatch"
  );
}

export interface PayloadEntry {
  key: string;
  value: string;
}

/** Flatten an outbox payload into displayable evidence rows. */
export function payloadEntries(
  payload: Record<string, unknown> | null | undefined,
): PayloadEntry[] {
  if (!payload) return [];
  return Object.entries(payload).map(([key, value]) => ({
    key,
    value:
      typeof value === "string"
        ? value
        : value === null || value === undefined
          ? ""
          : JSON.stringify(value),
  }));
}

export type InvestigationCategory =
  | "webhook_unmatched"
  | "webhook_unknown_order"
  | "manual_reference_duplicate";

export type InvestigationState = "pending" | "terminal" | "manual_review";

/**
 * Only the three durable review topics are valid. Anything else is rejected
 * rather than guessed, so the UI cannot accidentally render an arbitrary
 * outbox row as a payment investigation.
 */
export function investigationCategory(
  topic: string,
): InvestigationCategory | null {
  switch (topic) {
    case "payment.webhook_unmatched":
      return "webhook_unmatched";
    case "payment.webhook_unknown_order":
      return "webhook_unknown_order";
    case "payment.manual_reference_duplicate":
      return "manual_reference_duplicate";
    default:
      return null;
  }
}

/**
 * A terminal unknown order is exhausted evidence; a manual reference duplicate
 * is always a human review. Everything else is still pending investigation.
 */
export function investigationState(
  category: InvestigationCategory,
  terminal: boolean | null,
): InvestigationState {
  if (category === "manual_reference_duplicate") return "manual_review";
  return terminal === true ? "terminal" : "pending";
}

export function investigationTone(
  state: InvestigationState,
): "warning" | "danger" | "progress" {
  switch (state) {
    case "terminal":
      return "danger";
    case "manual_review":
      return "warning";
    default:
      return "progress";
  }
}
