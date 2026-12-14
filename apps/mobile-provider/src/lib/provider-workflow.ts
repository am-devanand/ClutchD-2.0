import type { Booking } from "@clutchd/contracts";

import type { ProviderDictionary } from "../locales/en.ts";

/**
 * The provider-only status edges the app still drives directly.
 *
 * ``in_progress`` is deliberately absent: finishing the work means finalising
 * the server-owned invoice (``POST /bookings/{id}/finalize``), which moves the
 * booking to ``payment_pending``. Using ``/status`` for that step is rejected by
 * the API's invoice invariant.
 */
export type ProviderActionStatus = "en_route" | "in_progress";

export interface ProviderAction {
  status: ProviderActionStatus;
  labelKey: keyof ProviderDictionary & string;
}

/**
 * Mirrors the provider status edges in `apps/api/app/domain/booking_state.py`:
 * assigned → en_route → in_progress. The server remains the authority; this
 * only decides which status button to show.
 */
export function nextProviderAction(status: string): ProviderAction | null {
  switch (status) {
    case "assigned":
      return { status: "en_route", labelKey: "jobs.action.en_route" };
    case "en_route":
      return { status: "in_progress", labelKey: "jobs.action.in_progress" };
    default:
      return null;
  }
}

const ACTIVE_JOB_STATUSES = new Set([
  "assigned",
  "en_route",
  "in_progress",
  "payment_pending",
]);

/**
 * Explicit active-job classification. Do not use status-transition availability
 * for grouping: ``in_progress`` and ``payment_pending`` are active but have no
 * direct status mutation.
 */
export function isActiveJob(status: string): boolean {
  return ACTIVE_JOB_STATUSES.has(status);
}

export function countActiveJobs(statuses: readonly string[]): number {
  return statuses.filter(isActiveJob).length;
}

export type JobListActionKind = "status" | "open_invoice" | "open_job";

export interface JobListAction {
  kind: JobListActionKind;
  labelKey: keyof ProviderDictionary & string;
  /** Screen-reader hint describing what the action actually does. */
  hintKey: keyof ProviderDictionary & string;
  /** Present only for a direct status mutation. */
  nextStatus?: ProviderActionStatus;
}

/**
 * The single CTA rendered on a job card.
 *
 * ``open_invoice``/``open_job`` navigate to the detail screen; they never mutate
 * the booking. Only ``status`` performs an API status transition.
 */
export function jobListAction(
  booking: Pick<Booking, "status" | "can_invoice">,
): JobListAction | null {
  switch (booking.status) {
    case "assigned":
      return {
        kind: "status",
        nextStatus: "en_route",
        labelKey: "jobs.action.en_route",
        hintKey: "jobs.a11y.status",
      };
    case "en_route":
      return {
        kind: "status",
        nextStatus: "in_progress",
        labelKey: "jobs.action.in_progress",
        hintKey: "jobs.a11y.status",
      };
    case "in_progress":
      return booking.can_invoice === true
        ? {
            kind: "open_invoice",
            labelKey: "jobs.action.create_invoice",
            hintKey: "jobs.a11y.invoice",
          }
        : {
            kind: "open_job",
            labelKey: "jobs.action.view_job",
            hintKey: "jobs.a11y.openJob",
          };
    case "payment_pending":
      return {
        kind: "open_invoice",
        labelKey: "jobs.action.view_invoice",
        hintKey: "jobs.a11y.invoice",
      };
    default:
      return null;
  }
}

/** Secondary line for a job card; never invents the owner's identity. */
export function jobListNote(
  booking: Pick<Booking, "status" | "can_invoice">,
): (keyof ProviderDictionary & string) | null {
  if (booking.status === "payment_pending") return "invoice.awaitingPayment";
  if (booking.status === "in_progress" && booking.can_invoice !== true) {
    return "invoice.ownerOnlyShort";
  }
  return null;
}
