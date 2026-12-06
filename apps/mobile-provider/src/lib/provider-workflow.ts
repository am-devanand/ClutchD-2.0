import type { ProviderDictionary } from "../locales/en.ts";

export type ProviderActionStatus = "en_route" | "in_progress" | "payment_pending";

export interface ProviderAction {
  status: ProviderActionStatus;
  labelKey: keyof ProviderDictionary & string;
}

/**
 * Mirrors the provider edges in `apps/api/app/domain/booking_state.py`:
 * assigned → en_route → in_progress → payment_pending.
 * The server remains the authority; this only decides which button to show.
 */
export function nextProviderAction(status: string): ProviderAction | null {
  switch (status) {
    case "assigned":
      return { status: "en_route", labelKey: "jobs.action.en_route" };
    case "en_route":
      return { status: "in_progress", labelKey: "jobs.action.in_progress" };
    case "in_progress":
      return { status: "payment_pending", labelKey: "jobs.action.payment_pending" };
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

export function isActiveJob(status: string): boolean {
  return ACTIVE_JOB_STATUSES.has(status);
}

export function countActiveJobs(statuses: readonly string[]): number {
  return statuses.filter(isActiveJob).length;
}
