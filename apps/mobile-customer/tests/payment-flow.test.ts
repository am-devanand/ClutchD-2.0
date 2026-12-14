import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  CUSTOMER_PAYMENT_RETURN_URL,
  derivePaymentRecovery,
  type PaymentRecovery,
} from "../src/lib/payments.ts";
import {
  isRecoverySnapshotResolved,
  openCheckoutAndRecover,
  openHostedCheckout,
  recoverWithRetries,
  shouldRefreshOnAppStateChange,
  SingleFlight,
  subscribeAppStateRefresh,
  type BrowserSession,
  type BrowserSessionResult,
} from "../src/lib/payment-flow.ts";

const CHECKOUT_URL = "https://pay.clutchd.com/pay#t=token_123";

function browserReturning(
  result: BrowserSessionResult,
): { browser: BrowserSession; calls: Array<[string, string | undefined]> } {
  const calls: Array<[string, string | undefined]> = [];
  return {
    calls,
    browser: {
      openAuthSessionAsync: async (url, returnUrl) => {
        calls.push([url, returnUrl]);
        return result;
      },
    },
  };
}

describe("system-browser launch", () => {
  it("uses the exact deep-link return URL", async () => {
    const { browser, calls } = browserReturning({ type: "dismiss" });
    await openHostedCheckout(browser, CHECKOUT_URL);

    assert.equal(CUSTOMER_PAYMENT_RETURN_URL, "clutchd-customer://payment/return");
    assert.deepEqual(calls, [[CHECKOUT_URL, "clutchd-customer://payment/return"]]);
  });

  it("always performs the authoritative refresh for success, cancel and dismiss", async () => {
    for (const type of ["success", "cancel", "dismiss"]) {
      let recoveries = 0;
      const { browser } = browserReturning({
        type,
        // A malicious or stale URL must have no effect on the outcome.
        url: "clutchd-customer://payment/return?status=paid&payment_id=forged",
      });

      const outcome = await openCheckoutAndRecover(browser, CHECKOUT_URL, async () => {
        recoveries += 1;
        return derivePaymentRecovery([]);
      });

      assert.equal(recoveries, 1, type);
      assert.equal(outcome.browserResult?.type, type);
      // The forged URL/status never becomes payment state.
      assert.equal(outcome.recovery?.kind, "none");
    }
  });

  it("recovers even when the browser fails to open", async () => {
    let recoveries = 0;
    const browser: BrowserSession = {
      openAuthSessionAsync: async () => {
        throw new Error("no browser");
      },
    };

    const outcome = await openCheckoutAndRecover(browser, CHECKOUT_URL, async () => {
      recoveries += 1;
      return derivePaymentRecovery([]);
    });

    assert.equal(recoveries, 1);
    assert.ok(outcome.browserError instanceof Error);
    assert.equal(outcome.recoveryError, null);
    assert.equal(outcome.recovery?.kind, "none");
  });

  it("surfaces a recovery failure separately from the browser result", async () => {
    const failure = new Error("offline");
    const { browser } = browserReturning({ type: "success" });

    const outcome = await openCheckoutAndRecover(browser, CHECKOUT_URL, async () => {
      throw failure;
    });

    assert.equal(outcome.recovery, null);
    assert.equal(outcome.recoveryError, failure);
  });
});

describe("bounded authoritative recovery", () => {
  const active: PaymentRecovery = {
    kind: "razorpay_active",
    payment: null,
  };
  const paid: PaymentRecovery = {
    kind: "paid",
    payment: null,
  };

  it("refetches immediately, then waits 2s, 5s (and so on) until resolved", async () => {
    const waits: number[] = [];
    const values = [active, active, paid];
    let calls = 0;

    const result = await recoverWithRetries(
      async () => values[calls++]!,
      {
        wait: async (ms) => {
          waits.push(ms);
        },
        isResolved: (value) => value.kind === "paid",
      },
    );

    assert.equal(result.kind, "paid");
    assert.equal(calls, 3);
    assert.deepEqual(waits, [2_000, 5_000]);
  });

  it("stops at the bounded schedule and rethrows when every attempt fails", async () => {
    const failure = new Error("offline");
    const waits: number[] = [];
    let calls = 0;

    await assert.rejects(
      () =>
        recoverWithRetries(
          async () => {
            calls += 1;
            throw failure;
          },
          {
            delays: [0, 2_000, 5_000],
            wait: async (ms) => {
              waits.push(ms);
            },
          },
        ),
      (error: unknown) => error === failure,
    );
    assert.equal(calls, 3);
    assert.deepEqual(waits, [2_000, 5_000]);
  });

  it("returns the last successful snapshot when later refreshes fail", async () => {
    let calls = 0;
    const result = await recoverWithRetries(
      async () => {
        calls += 1;
        if (calls === 1) return "pending";
        throw new Error("offline");
      },
      { delays: [0, 1, 2], wait: async () => {} },
    );
    assert.equal(result, "pending");
  });

  it("honours cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await assert.rejects(
      () =>
        recoverWithRetries(
          async () => {
            calls += 1;
            return active;
          },
          { signal: controller.signal },
        ),
      (error: unknown) =>
        error instanceof Error && error.name === "AbortError",
    );
    assert.equal(calls, 0);
  });

  it("resolves settled snapshots and keeps polling active ones", () => {
    assert.equal(
      isRecoverySnapshotResolved({
        recovery: paid,
        bookingStatus: "payment_pending",
      }),
      true,
    );
    assert.equal(
      isRecoverySnapshotResolved({
        recovery: active,
        bookingStatus: "payment_pending",
      }),
      false,
    );
    assert.equal(
      isRecoverySnapshotResolved({
        recovery: active,
        bookingStatus: "completed",
      }),
      true,
    );
  });
});

describe("single-flight guard", () => {
  it("ignores a duplicate tap while the first request is running", async () => {
    const guard = new SingleFlight();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;

    const first = guard.run(async () => {
      runs += 1;
      await gate;
      return 1;
    });
    const second = await guard.run(async () => {
      runs += 1;
      return 2;
    });

    assert.deepEqual(second, { started: false });
    assert.equal(guard.busy, true);
    release();
    assert.deepEqual(await first, { started: true, value: 1 });
    assert.equal(runs, 1);
    assert.equal(guard.busy, false);
  });

  it("releases the guard after a failure", async () => {
    const guard = new SingleFlight();
    await assert.rejects(
      guard.run(async () => {
        throw new Error("boom");
      }),
    );
    assert.deepEqual(await guard.run(async () => 3), {
      started: true,
      value: 3,
    });
  });
});

describe("AppState foreground refresh", () => {
  it("refreshes only on a focused transition into active", () => {
    assert.equal(shouldRefreshOnAppStateChange("background", "active", true), true);
    assert.equal(shouldRefreshOnAppStateChange("inactive", "active", true), true);
    assert.equal(shouldRefreshOnAppStateChange("active", "active", true), false);
    assert.equal(shouldRefreshOnAppStateChange("background", "active", false), false);
    assert.equal(shouldRefreshOnAppStateChange("active", "background", true), false);
  });

  it("subscribes once, ignores non-foreground changes and cleans up", () => {
    let listener: ((state: string | null | undefined) => void) | null = null;
    let removed = false;
    const appState = {
      currentState: "background" as string | null | undefined,
      addEventListener: (
        _type: "change",
        next: (state: string | null | undefined) => void,
      ) => {
        listener = next;
        return {
          remove: () => {
            removed = true;
          },
        };
      },
    };
    let refreshes = 0;
    const unsubscribe = subscribeAppStateRefresh(
      appState,
      () => true,
      () => {
        refreshes += 1;
      },
    );

    listener!("background");
    listener!("inactive");
    assert.equal(refreshes, 0);
    listener!("active");
    assert.equal(refreshes, 1);
    listener!("active");
    assert.equal(refreshes, 1);
    listener!("background");
    listener!("active");
    assert.equal(refreshes, 2);

    unsubscribe();
    assert.equal(removed, true);
  });

  it("does not refresh a screen that is not focused", () => {
    let listener: ((state: string) => void) | null = null;
    const appState = {
      currentState: "background",
      addEventListener: (
        _type: "change",
        next: (state: string) => void,
      ) => {
        listener = next;
        return { remove: () => {} };
      },
    };
    let refreshes = 0;
    subscribeAppStateRefresh(
      appState,
      () => false,
      () => {
        refreshes += 1;
      },
    );
    listener!("active");
    assert.equal(refreshes, 0);
  });
});
