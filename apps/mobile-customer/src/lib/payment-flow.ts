/**
 * System-browser checkout, bounded authoritative recovery and foreground
 * refresh helpers.
 *
 * The browser module is injected so this file stays pure and unit-testable in
 * Node; `payment-browser.ts` binds it to `expo-web-browser`. Nothing here
 * treats a browser result, URL or query parameter as payment evidence.
 */

import {
  CUSTOMER_PAYMENT_RETURN_URL,
  shouldContinueRecovery,
  type PaymentRecovery,
} from "./payments.ts";

export const DEFAULT_RECOVERY_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000] as const;

export interface BrowserSessionResult {
  type: string;
  url?: string | null;
}

export interface BrowserSession {
  openAuthSessionAsync(
    url: string,
    returnUrl?: string,
  ): Promise<BrowserSessionResult>;
}

/**
 * Opens the hosted checkout in the real system browser session. The exact
 * return URL is part of the deep-link contract.
 */
export function openHostedCheckout(
  browser: BrowserSession,
  checkoutUrl: string,
): Promise<BrowserSessionResult> {
  return browser.openAuthSessionAsync(
    checkoutUrl,
    CUSTOMER_PAYMENT_RETURN_URL,
  );
}

export interface HostedCheckoutOutcome<T> {
  browserResult: BrowserSessionResult | null;
  browserError: unknown | null;
  recovery: T | null;
  recoveryError: unknown | null;
}

/**
 * Opens checkout and then always performs the authoritative refresh, whatever
 * the browser reports. The result type and URL are returned only so callers can
 * avoid leaking them; they are never payment evidence.
 */
export async function openCheckoutAndRecover<T>(
  browser: BrowserSession,
  checkoutUrl: string,
  recover: () => Promise<T>,
): Promise<HostedCheckoutOutcome<T>> {
  let browserResult: BrowserSessionResult | null = null;
  let browserError: unknown = null;
  try {
    browserResult = await openHostedCheckout(browser, checkoutUrl);
  } catch (cause) {
    browserError = cause;
  }

  try {
    const recovery = await recover();
    return { browserResult, browserError, recovery, recoveryError: null };
  } catch (cause) {
    return {
      browserResult,
      browserError,
      recovery: null,
      recoveryError: cause,
    };
  }
}

export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface RecoveryRetryOptions<T> {
  delays?: readonly number[];
  signal?: AbortSignal;
  wait?: Wait;
  /** Returns true when the authoritative state is final enough to stop. */
  isResolved?: (value: T) => boolean;
}

/**
 * Refetches immediately and then on the bounded schedule. A failed attempt is
 * never converted into an empty result: the last successful snapshot is
 * returned at the end, or the last error is rethrown.
 */
export async function recoverWithRetries<T>(
  refresh: (signal?: AbortSignal) => Promise<T>,
  options: RecoveryRetryOptions<T> = {},
): Promise<T> {
  const delays = options.delays ?? DEFAULT_RECOVERY_DELAYS_MS;
  const wait = options.wait ?? waitFor;
  const isResolved = options.isResolved ?? (() => true);

  let lastValue: T | null = null;
  let lastError: unknown = null;

  for (const delay of delays) {
    if (options.signal?.aborted) throw abortError();
    if (delay > 0) await wait(delay, options.signal);
    if (options.signal?.aborted) throw abortError();
    try {
      const value = await refresh(options.signal);
      lastValue = value;
      lastError = null;
      if (isResolved(value)) return value;
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw error;
      lastError = error;
    }
  }

  if (lastValue !== null) return lastValue;
  throw lastError ?? new Error("Payment recovery failed");
}

export interface RecoverySnapshot {
  recovery: PaymentRecovery;
  bookingStatus: string;
}

/** Stops polling once the server reports a settled state or a closed booking. */
export function isRecoverySnapshotResolved(snapshot: RecoverySnapshot): boolean {
  return !shouldContinueRecovery(snapshot.recovery, snapshot.bookingStatus);
}

/**
 * One in-flight request guard for duplicate Pay taps. The task owns its
 * idempotency key so a single uncertain request can be retried with the same
 * key while a second simultaneous tap is ignored.
 */
export class SingleFlight {
  private running = false;

  get busy(): boolean {
    return this.running;
  }

  async run<T>(
    task: () => Promise<T>,
  ): Promise<{ started: boolean; value?: T }> {
    if (this.running) return { started: false };
    this.running = true;
    try {
      return { started: true, value: await task() };
    } finally {
      this.running = false;
    }
  }
}

export type AppStateStatus = string | null | undefined;

export interface AppStateLike {
  currentState: AppStateStatus;
  addEventListener(
    type: "change",
    listener: (state: AppStateStatus) => void,
  ): { remove(): void };
}

/**
 * A foreground refresh is only useful for the visible screen, and only on a
 * real background/inactive -> active transition.
 */
export function shouldRefreshOnAppStateChange(
  previous: AppStateStatus,
  next: AppStateStatus,
  focused: boolean,
): boolean {
  return focused && next === "active" && previous !== "active";
}

export function subscribeAppStateRefresh(
  appState: AppStateLike,
  isFocused: () => boolean,
  refresh: () => void,
): () => void {
  let previous = appState.currentState;
  const subscription = appState.addEventListener("change", (next) => {
    const shouldRefresh = shouldRefreshOnAppStateChange(
      previous,
      next,
      isFocused(),
    );
    previous = next;
    if (shouldRefresh) refresh();
  });
  return () => subscription.remove();
}
