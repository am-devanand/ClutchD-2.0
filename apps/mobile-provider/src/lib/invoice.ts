import type { Booking } from "@clutchd/contracts";
import { formatInr, rupeesToPaise } from "@clutchd/domain";

import type { ProviderDictionary } from "../locales/en.ts";

/** The API accepts at most ₹10,00,000 of provider-entered service amount. */
export const MAX_SERVICE_RUPEES = 1_000_000;
export const MAX_SERVICE_PAISE = MAX_SERVICE_RUPEES * 100;

export type InvoiceErrorKey =
  | "invoice.error.required"
  | "invoice.error.integer"
  | "invoice.error.positive"
  | "invoice.error.tooLarge";

export type ParsedInvoiceAmount =
  | { ok: true; servicePaise: number }
  | { ok: false; errorKey: InvoiceErrorKey };

/**
 * Format a server paise amount for the invoice without losing sub-rupee value.
 *
 * `formatPaise()` rounds to whole rupees, which is correct for estimate-style
 * summaries but wrong for an invoice total such as 303378 paise (₹3,033.78).
 * Whole-rupee amounts stay compact; only amounts with paise show two decimals.
 * The value itself is never rescaled or recalculated.
 */
export function formatInvoicePaise(paise: number): string {
  return formatInr(paise, { withPaise: paise % 100 !== 0 });
}

const WHOLE_RUPEES = /^\d+$/;

/**
 * The only capability check the invoice form may use.
 *
 * The server derives `can_invoice` per viewer. Anything other than the literal
 * boolean `true` (missing, null, `"true"`, 1) must fail closed.
 */
export function canFinalizeInvoice(
  booking: Pick<Booking, "status" | "can_invoice"> | null | undefined,
): boolean {
  return booking?.status === "in_progress" && booking.can_invoice === true;
}

/**
 * Parse whole rupees into integer paise exactly once.
 *
 * Decimals, signs, exponents, blanks and non-digits are rejected rather than
 * rounded. The upper bound matches `FinalizeIn.service_paise` on the server.
 */
export function parseInvoiceRupees(input: string): ParsedInvoiceAmount {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, errorKey: "invoice.error.required" };
  }
  if (!WHOLE_RUPEES.test(trimmed)) {
    return { ok: false, errorKey: "invoice.error.integer" };
  }

  const rupees = Number(trimmed);
  if (!Number.isSafeInteger(rupees) || rupees > MAX_SERVICE_RUPEES) {
    return { ok: false, errorKey: "invoice.error.tooLarge" };
  }
  if (rupees <= 0) {
    return { ok: false, errorKey: "invoice.error.positive" };
  }

  return { ok: true, servicePaise: rupeesToPaise(rupees) };
}

/**
 * The authoritative money fields returned by `/finalize` and by the booking
 * detail endpoint. The app reads these; it never derives them.
 */
export interface InvoiceAmounts {
  service_paise: number;
  distance_fee_paise: number;
  convenience_fee_paise: number;
  cancellation_fee_paise: number;
  subtotal_paise: number;
  gst_rate_bp: number;
  gst_paise: number;
  total_paise: number;
}

export function hasInvoiceAmounts(
  value: Pick<InvoiceAmounts, "total_paise"> | null | undefined,
): boolean {
  return Boolean(
    value && Number.isInteger(value.total_paise) && value.total_paise > 0,
  );
}

/** Basis points to a display percentage; this is not money arithmetic. */
export function gstRatePercent(gstRateBp: number): number {
  return gstRateBp / 100;
}

export interface InvoiceLine {
  key:
    | "service"
    | "distance"
    | "convenience"
    | "cancellation"
    | "subtotal"
    | "gst"
    | "total";
  labelKey: keyof ProviderDictionary & string;
  amountPaise: number;
  params?: Record<string, string | number>;
  emphasized?: boolean;
}

/**
 * Build the invoice rows from server values only.
 *
 * There is intentionally no addition, multiplication or tax calculation in this
 * function: each row copies the matching paise field, so a client bug cannot
 * invent a different payable total.
 */
export function invoiceLines(amounts: InvoiceAmounts): InvoiceLine[] {
  const lines: InvoiceLine[] = [
    {
      key: "service",
      labelKey: "invoice.service",
      amountPaise: amounts.service_paise,
    },
    {
      key: "distance",
      labelKey: "invoice.distance",
      amountPaise: amounts.distance_fee_paise,
    },
    {
      key: "convenience",
      labelKey: "invoice.convenience",
      amountPaise: amounts.convenience_fee_paise,
    },
  ];

  // A normal finalize always has a zero cancellation fee; the row exists for a
  // legacy/anomalous invoice that carries one.
  if (amounts.cancellation_fee_paise > 0) {
    lines.push({
      key: "cancellation",
      labelKey: "invoice.cancellation",
      amountPaise: amounts.cancellation_fee_paise,
    });
  }

  lines.push(
    {
      key: "subtotal",
      labelKey: "invoice.subtotal",
      amountPaise: amounts.subtotal_paise,
    },
    {
      key: "gst",
      labelKey: "invoice.gst",
      amountPaise: amounts.gst_paise,
      params: { rate: gstRatePercent(amounts.gst_rate_bp) },
    },
    {
      key: "total",
      labelKey: "invoice.total",
      amountPaise: amounts.total_paise,
      emphasized: true,
    },
  );

  return lines;
}

export type JobDetailMode =
  | "advance"
  | "invoice_form"
  | "owner_only"
  | "awaiting_payment"
  | "terminal";

export interface JobDetailView {
  mode: JobDetailMode;
  nextStatus: "en_route" | "in_progress" | null;
  showInvoiceForm: boolean;
  showOwnerOnly: boolean;
  showInvoice: boolean;
}

/**
 * Decide what the detail screen may render for a booking.
 *
 * Keeping this pure makes the owner/member split and terminal states testable
 * without a React renderer. The server remains the authorization authority; a
 * member never gets the form even if a local value is malformed.
 */
export function jobDetailView(
  booking:
    | Pick<Booking, "status" | "can_invoice" | "total_paise">
    | null
    | undefined,
): JobDetailView {
  const base = {
    nextStatus: null,
    showInvoiceForm: false,
    showOwnerOnly: false,
    showInvoice: false,
  } as const;

  switch (booking?.status) {
    case "assigned":
      return { ...base, mode: "advance", nextStatus: "en_route" };
    case "en_route":
      return { ...base, mode: "advance", nextStatus: "in_progress" };
    case "in_progress":
      return canFinalizeInvoice(booking)
        ? { ...base, mode: "invoice_form", showInvoiceForm: true }
        : { ...base, mode: "owner_only", showOwnerOnly: true };
    case "payment_pending":
      return {
        ...base,
        mode: "awaiting_payment",
        showInvoice: hasInvoiceAmounts(booking),
      };
    case "completed":
      return {
        ...base,
        mode: "terminal",
        showInvoice: hasInvoiceAmounts(booking),
      };
    default:
      return { ...base, mode: "terminal" };
  }
}

export type FinalizeReconciliation = "finalized" | "retry" | "unavailable";

/**
 * Interpret a refetched booking after an unknown finalize outcome.
 *
 * A lost response is not a failure: if the server now shows a positive
 * `payment_pending` invoice, the write succeeded. Only an unchanged
 * `in_progress` booking is safe to retry.
 */
export function reconcileFinalizeOutcome(
  booking: Pick<Booking, "status" | "total_paise"> | null | undefined,
): FinalizeReconciliation {
  if (!booking) return "unavailable";
  if (booking.status === "payment_pending" && booking.total_paise > 0) {
    return "finalized";
  }
  if (booking.status === "in_progress") return "retry";
  return "unavailable";
}

/** Disable the submit button while in flight or while the amount is invalid. */
export function invoiceSubmitEnabled(
  view: Pick<JobDetailView, "showInvoiceForm">,
  input: string,
  submitting: boolean,
): boolean {
  return view.showInvoiceForm && !submitting && parseInvoiceRupees(input).ok;
}

/**
 * Decide whether the editable form may render.
 *
 * The status-derived view alone is not enough: after reconciliation confirms
 * finalization, the booking refetch can still fail and leave a stale
 * `in_progress` snapshot. A quote or a confirmed-finalization snapshot must hide
 * the form immediately so it never appears beside the success notice.
 */
export function invoiceFormVisible(
  view: Pick<JobDetailView, "showInvoiceForm">,
  state: { hasQuote: boolean; confirmedFinalized: boolean },
): boolean {
  return view.showInvoiceForm && !state.hasQuote && !state.confirmedFinalized;
}
