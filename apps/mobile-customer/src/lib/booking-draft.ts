/**
 * Client-side lifecycle for one booking draft.
 *
 * The booking tab is a persistent tab screen: it is not remounted when the
 * customer moves between tabs or when a created booking opens. The request id
 * that makes "confirm" idempotent therefore cannot be generated per render, and
 * it cannot live forever either: after a successful create the next confirm is
 * a genuinely new booking and needs a fresh id.
 *
 * This module is pure so the retry/rotation rules are covered by node tests
 * without a React renderer:
 *
 * - a network failure leaves the draft untouched, so every retry sends the
 *   same `client_request_id` and the server can deduplicate it;
 * - repeated confirmation of the same draft also sends the same id;
 * - a successful create starts a new draft with a new id, so the next booking
 *   is not silently deduplicated into the previous one.
 */

import { newClientRequestId } from "./booking-api.ts";

export type CreateId = () => string;

export interface BookingDraft {
  readonly clientRequestId: string;
}

export interface CreateAttemptResult {
  /** The draft to use for the next attempt. */
  readonly draft: BookingDraft;
  /** True when a booking was created and the caller must reset its fields. */
  readonly created: boolean;
}

/** Start a fresh draft. The id generator is injectable for tests. */
export function startDraft(createId: CreateId = newClientRequestId): BookingDraft {
  return { clientRequestId: createId() };
}

/** The id to send for the current attempt. Stable for the draft's lifetime. */
export function requestIdFor(draft: BookingDraft): string {
  return draft.clientRequestId;
}

/**
 * Advance the draft after one create attempt.
 *
 * A failure is a no-op: the caller may retry the same draft and must reuse the
 * id. A success closes the draft and opens a new one with a new id, ready for
 * the next booking. Callers reset their wizard fields when `created` is true.
 */
export function afterCreateAttempt(
  draft: BookingDraft,
  outcome: "success" | "failure",
  createId: CreateId = newClientRequestId,
): CreateAttemptResult {
  if (outcome === "failure") {
    return { draft, created: false };
  }
  return { draft: startDraft(createId), created: true };
}
