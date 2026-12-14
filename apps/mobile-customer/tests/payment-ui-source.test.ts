import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MobileApiError } from "@clutchd/mobile-core/api";

import { messageKeyFor } from "../src/lib/errors.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function source(relative: string): string {
  return readFileSync(join(ROOT, relative), "utf8");
}

function codeFiles(directory: string): string[] {
  const entries = readdirSync(directory);
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) {
      files.push(...codeFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

describe("deep-link return route", () => {
  const route = source("app/(app)/payment/return.tsx");

  it("never reads browser query data as payment authority", () => {
    assert.equal(route.includes("useLocalSearchParams"), false);
    assert.equal(route.includes("searchParams"), false);
    assert.equal(route.includes("window.location"), false);
    assert.equal(route.includes('"paid"'), false);
    assert.equal(route.includes("status ==="), false);
  });

  it("reads the stored booking id and performs the authoritative refresh", () => {
    assert.ok(route.includes("readPaymentRecoveryContext"));
    assert.ok(route.includes("fetchBooking("));
    assert.ok(route.includes("fetchBookingPayments("));
    assert.ok(route.includes("clearPaymentRecoveryContext"));
    assert.ok(route.includes("/(app)/booking/[id]"));
  });

  it("does not discard an unresolved context after a successful read", () => {
    assert.ok(route.includes("derivePaymentRecovery"));
    assert.ok(route.includes("shouldClearPaymentRecoveryContext"));
  });

  it("offers a neutral state and retry instead of claiming success", () => {
    assert.ok(route.includes("payment.return.noneTitle"));
    assert.ok(route.includes("payment.return.errorTitle"));
    assert.ok(route.includes("payment.return.retry"));
  });

  it("is registered as a hidden route", () => {
    const layout = source("app/(app)/_layout.tsx");
    assert.ok(layout.includes('name="payment/return"'));
    assert.ok(layout.includes("href: null"));
  });
});

describe("system-browser binding", () => {
  it("uses expo-web-browser rather than an embedded WebView", () => {
    const browser = source("src/lib/payment-browser.ts");
    assert.ok(browser.includes("expo-web-browser"));
    assert.ok(browser.includes("openAuthSessionAsync"));
    assert.equal(browser.includes("react-native-webview"), false);
    assert.equal(/<WebView\b/.test(browser), false);
  });
});

describe("booking detail payment integration", () => {
  const detail = source("app/(app)/booking/[id].tsx");

  it("extends the existing detail screen instead of duplicating it", () => {
    assert.ok(detail.includes("PaymentPanel"));
    assert.ok(detail.includes("fetchBookingPayments"));
    assert.ok(detail.includes("derivePaymentRecovery"));
  });

  it("refreshes on focus and on foreground return", () => {
    assert.ok(detail.includes("useFocusEffect"));
    assert.ok(detail.includes("subscribeAppStateRefresh"));
    assert.ok(detail.includes("AppState"));
  });

  it("clears a kept recovery context only after later polling resolves it", () => {
    assert.ok(detail.includes("shouldClearPaymentRecoveryContext"));
    assert.ok(detail.includes("shouldClearStoredPaymentRecoveryContext"));
    assert.ok(detail.includes("readPaymentRecoveryContext"));
    assert.ok(detail.includes("clearPaymentRecoveryContext"));
    assert.ok(detail.includes("paymentRecoveryStore"));
  });

  it("renders server invoice fields with formatPaise", () => {
    for (const field of [
      "service_paise",
      "distance_fee_paise",
      "convenience_fee_paise",
      "cancellation_fee_paise",
      "subtotal_paise",
      "gst_paise",
      "total_paise",
    ]) {
      assert.ok(detail.includes(field), field);
    }
    assert.ok(detail.includes("formatPaise"));
  });
});

describe("payment UI safety", () => {
  it("never renders or logs a checkout URL or browser status", () => {
    const panel = source("src/components/payment-panel.tsx");
    assert.equal(panel.includes("console."), false);
    assert.equal(panel.includes("browserResult.type"), false);
    assert.equal(panel.includes('result.type === "success"'), false);
    assert.equal(panel.includes("checkout_url:"), false);
    assert.ok(panel.includes("openCheckoutAndRecover"));
  });

  it("clears the recovery context only from a settled authoritative snapshot", () => {
    const panel = source("src/components/payment-panel.tsx");
    assert.ok(panel.includes("shouldClearPaymentRecoveryContext"));
  });

  it("refreshes booking and payments after checkout or cancel conflicts", () => {
    const panel = source("src/components/payment-panel.tsx");
    assert.ok(panel.includes("isCheckoutConflict"));
    assert.ok(panel.includes("isCancelPaymentConflict"));
    assert.ok(panel.includes("onRecovered()"));
  });

  it("contains no capture or signature-verification endpoint call", () => {
    const files = [
      ...codeFiles(join(ROOT, "app")),
      ...codeFiles(join(ROOT, "src")),
    ];
    for (const file of files) {
      const contents = readFileSync(file, "utf8");
      assert.equal(/\/capture\b/.test(contents), false, file);
      assert.equal(/\/verify\b/.test(contents), false, file);
      assert.equal(/verify[-_]signature/i.test(contents), false, file);
    }
  });

  it("maps every payment error code to a specific translated message", () => {
    const codes = [
      "checkout_session_invalid",
      "checkout_stale",
      "checkout_unavailable",
      "gateway_not_configured",
      "invalid_method",
      "already_paid",
      "payment_not_active",
      "payment_conflict",
      "idempotency_closed",
      "idempotency_conflict",
      "invalid_idempotency_key",
      "not_found",
      "forbidden",
      "invalid_status",
    ];
    for (const code of codes) {
      const error = new MobileApiError({ kind: "http", code, status: 409 });
      assert.equal(messageKeyFor(error), `errors.${code}`, code);
    }
  });
});
