import { test, expect } from "./support/fixtures";
import { apiError, deferred, json, mockApi } from "./support/api";
import { PAYMENT_ID, TOTAL_PAISE } from "./support/data";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

const TOKEN = "opaque-checkout-token-123";
const EXCHANGE_PATH = "/api/v1/payments/checkout-sessions/exchange";

const SESSION = {
  payment_id: PAYMENT_ID,
  method: "razorpay",
  amount_paise: TOTAL_PAISE,
  currency: "INR",
  gateway_order_id: "order_test_abc123",
  razorpay_key_id: "rzp_test_abc123",
  expires_at: "2099-01-01T00:00:00Z",
  booking_reference: "A1B2C3D4",
};

interface RazorpayProbeOptions {
  key?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  name?: string;
  description?: string;
  notes?: Record<string, string>;
  theme?: { color?: string };
  callback_url?: string;
  prefill?: unknown;
  handler?: (result: unknown) => void;
  modal?: { ondismiss?: () => void };
}

interface RazorpayProbe {
  __razorpayOptions?: RazorpayProbeOptions;
  __razorpayOpened?: number;
}

const RAZORPAY_STUB = `
window.__razorpayOpened = 0;
window.Razorpay = function (options) {
  window.__razorpayOptions = options;
  this.open = function () { window.__razorpayOpened += 1; };
};
`;

interface InstallOptions {
  status?: number;
  code?: string;
  body?: unknown;
  gate?: Promise<void>;
}

async function installCheckout(
  page: import("@playwright/test").Page,
  options: InstallOptions = {},
) {
  const exchanges: unknown[] = [];
  const api = await mockApi(page, {
    user: null,
    overrides: [
      {
        method: "POST",
        path: EXCHANGE_PATH,
        handler: async ({ route, body }) => {
          exchanges.push(body);
          if (options.gate) await options.gate;
          if (options.status) {
            await apiError(route, options.status, options.code ?? "error");
            return;
          }
          await json(route, options.body ?? SESSION);
        },
      },
    ],
  });
  return { api, exchanges };
}

async function stubRazorpay(
  page: import("@playwright/test").Page,
  mode: "ok" | "fail" = "ok",
) {
  await page.route("https://checkout.razorpay.com/**", async (route) => {
    if (mode === "fail") {
      await route.fulfill({
        status: 503,
        contentType: "application/javascript",
        body: "",
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: RAZORPAY_STUB,
    });
  });
}

async function recordCspViolations(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.defineProperty(window, "__cspViolations", {
      value: violations,
      configurable: true,
    });
    window.addEventListener("securitypolicyviolation", (event) => {
      violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

async function cspViolations(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  );
}

async function openCheckout(page: import("@playwright/test").Page) {
  await page.goto(`/pay#t=${TOKEN}`);
  await expect(page.getByTestId("checkout-ready")).toBeVisible();
}

async function clickPay(page: import("@playwright/test").Page) {
  await page.getByTestId("pay-now").click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as RazorpayProbe).__razorpayOpened ?? 0,
      ),
    )
    .toBe(1);
}

test.describe("E. public Razorpay hosted checkout", () => {
  test("a fragment token is exchanged once without a login session or site chrome", async ({
    page,
  }) => {
    const gate = deferred();
    const { api, exchanges } = await installCheckout(page, { gate: gate.promise });
    await stubRazorpay(page);
    await recordCspViolations(page);

    await page.goto(`/pay#t=${TOKEN}`);

    // The fragment is stripped and never becomes a query parameter.
    await expect.poll(() => new URL(page.url()).pathname).toBe("/pay");
    await expect.poll(() => new URL(page.url()).hash).toBe("");
    await expect.poll(() => api.count("POST", EXCHANGE_PATH)).toBe(1);
    expect(api.count("GET", "/api/v1/me")).toBe(0);
    expect(exchanges).toEqual([{ token: TOKEN }]);
    expect(new URL(page.url()).search).toBe("");

    gate.resolve();
    await expect(page.getByTestId("checkout-ready")).toBeVisible();

    // Strict Mode double-invokes the mount effect in development; the token is
    // single-use, so the guard must keep the exchange count at one.
    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);

    await expect(
      page.getByRole("navigation", { name: en["nav.primaryLabel"] }),
    ).toHaveCount(0);
    await expect(page.getByText(en["footer.note"])).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: en["nav.login"] }),
    ).toHaveCount(0);

    const leaked = await page.evaluate(
      (token) => ({
        local: JSON.stringify({ ...localStorage }),
        session: JSON.stringify({ ...sessionStorage }),
        cookie: document.cookie,
        url: location.href,
      }),
      TOKEN,
    );
    expect(leaked.local).not.toContain(TOKEN);
    expect(leaked.session).not.toContain(TOKEN);
    expect(leaked.cookie).not.toContain(TOKEN);
    expect(leaked.url).not.toContain(TOKEN);

    expect(await cspViolations(page)).toEqual([]);
  });

  test("checkout uses the server amount, key and order, loads the script once and has no editable amount", async ({
    page,
  }) => {
    const { api } = await installCheckout(page);
    await stubRazorpay(page);
    await openCheckout(page);

    await expect(page.getByTestId("checkout-amount")).toHaveText("₹1,180");
    await expect(page.getByTestId("checkout-reference")).toContainText("A1B2C3D4");
    await expect(page.locator("input")).toHaveCount(0);

    await clickPay(page);
    const options = await page.evaluate(
      () => (window as unknown as RazorpayProbe).__razorpayOptions ?? null,
    );

    expect(options).not.toBeNull();
    expect(options).toMatchObject({
      key: SESSION.razorpay_key_id,
      order_id: SESSION.gateway_order_id,
      amount: SESSION.amount_paise,
      currency: "INR",
      name: "ClutchD",
    });
    expect(options?.callback_url).toBeUndefined();
    expect(options?.prefill).toBeUndefined();
    expect(options?.theme).toEqual({ color: "#2563ff" });
    expect(options?.notes).toEqual({ payment_id: PAYMENT_ID });
    expect(
      await page.evaluate(
        () => typeof (window as unknown as RazorpayProbe).__razorpayOptions?.handler,
      ),
    ).toBe("function");
    expect(
      await page.evaluate(
        () =>
          typeof (window as unknown as RazorpayProbe).__razorpayOptions?.modal
            ?.ondismiss,
      ),
    ).toBe("function");

    await page.getByTestId("pay-now").click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as RazorpayProbe).__razorpayOpened ?? 0,
        ),
      )
      .toBe(2);

    const scriptCount = await page.evaluate(
      () =>
        document.querySelectorAll(
          'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
        ).length,
    );
    expect(scriptCount).toBe(1);
    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);

    expect(await cspViolations(page)).toEqual([]);
  });

  test("the Razorpay handler only hands off to the neutral return page", async ({
    page,
  }) => {
    const { api } = await installCheckout(page);
    await stubRazorpay(page);
    await openCheckout(page);
    await clickPay(page);

    await page.evaluate(() => {
      (window as unknown as RazorpayProbe).__razorpayOptions?.handler?.({
        razorpay_payment_id: "pay_fake",
        razorpay_order_id: "order_test_abc123",
        razorpay_signature: "sig_fake",
      });
    });

    await expect(page).toHaveURL(/\/pay\/return$/);
    expect(new URL(page.url()).search).toBe("");
    expect(new URL(page.url()).hash).toBe("");
    await expect(page.getByTestId("pay-return")).toBeVisible();
    await expect(page.getByTestId("pay-return")).toContainText(
      en["checkout.return.title"],
    );

    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);
    expect(api.count("POST", /\/capture$/)).toBe(0);
    const stateChanging = api.requests.filter(
      (request) =>
        request.method !== "GET" && request.pathname !== EXCHANGE_PATH,
    );
    expect(stateChanging).toEqual([]);
  });

  test("dismissing checkout does not create another session and offers the app handoff", async ({
    page,
  }) => {
    const { api } = await installCheckout(page);
    await stubRazorpay(page);
    await openCheckout(page);
    await clickPay(page);

    await page.evaluate(() => {
      (window as unknown as RazorpayProbe).__razorpayOptions?.modal?.ondismiss?.();
    });

    await expect(page.getByTestId("checkout-dismissed")).toBeVisible();
    await expect(page.getByTestId("checkout-dismissed")).toContainText(
      en["checkout.dismissed.body"],
    );
    await expect(page.getByTestId("return-to-app")).toHaveAttribute(
      "href",
      "clutchd-customer://payment/return",
    );

    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);
    expect(api.count("POST", /checkout-session$/)).toBe(0);
    expect(api.count("POST", /\/capture$/)).toBe(0);
  });

  test("missing and invalid links show safe recovery without a second exchange", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 404/);
    const { api } = await installCheckout(page, {
      status: 404,
      code: "checkout_session_invalid",
    });

    await page.goto(`/pay#t=${TOKEN}`);
    await expect(page.getByTestId("checkout-error")).toBeVisible();
    await expect(page.getByTestId("checkout-error")).toContainText(
      en["checkout.invalid.title"],
    );
    await expect(page.getByTestId("return-to-app")).toHaveAttribute(
      "href",
      "clutchd-customer://payment/return",
    );
    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);

    await page.goto("/pay");
    await expect(page.getByTestId("checkout-error")).toBeVisible();
    await expect(page.getByTestId("checkout-error")).toContainText(
      en["checkout.missing.title"],
    );
    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);
  });

  test("an expired session shows the expired recovery copy", async ({ page }) => {
    await installCheckout(page, {
      body: { ...SESSION, expires_at: "2020-01-01T00:00:00Z" },
    });

    await page.goto(`/pay#t=${TOKEN}`);
    await expect(page.getByTestId("checkout-error")).toContainText(
      en["checkout.expired.title"],
    );
  });

  test("a failed Razorpay script shows a safe retry state", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 503/);
    const { api } = await installCheckout(page);
    await stubRazorpay(page, "fail");
    await openCheckout(page);

    await page.getByTestId("pay-now").click();
    await expect(page.getByTestId("checkout-script-error")).toBeVisible();
    await expect(page.getByTestId("checkout-script-error")).toContainText(
      en["checkout.script.title"],
    );
    await expect(page.getByTestId("retry-payment")).toBeVisible();
    expect(api.count("POST", EXCHANGE_PATH)).toBe(1);
  });

  test("the return page works directly and ignores untrusted query parameters", async ({
    page,
  }) => {
    const { api } = await installCheckout(page);

    await page.goto("/pay/return");
    await expect(page.getByTestId("pay-return")).toBeVisible();
    await expect(page.getByTestId("return-to-app")).toHaveAttribute(
      "href",
      "clutchd-customer://payment/return",
    );
    expect(api.count("POST", EXCHANGE_PATH)).toBe(0);
    expect(api.count("GET", "/api/v1/me")).toBe(0);

    await page.goto(
      `/pay/return?status=success&payment_id=${PAYMENT_ID}` +
        "&razorpay_payment_id=pay_evil&razorpay_signature=sig_evil",
    );
    const panel = page.getByTestId("pay-return");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(en["checkout.return.title"]);
    await expect(panel).toContainText(en["checkout.return.body"]);
    await expect(panel).not.toContainText("pay_evil");
    await expect(panel).not.toContainText("sig_evil");
    await expect(panel).not.toContainText(PAYMENT_ID);
    await expect(panel).not.toContainText("success");
  });

  test("public checkout responses are no-store, no-referrer, noindex and framed-deny", async ({
    page,
  }) => {
    for (const path of ["/pay", "/pay/return"]) {
      const response = await page.request.get(path);
      expect(response.status(), path).toBe(200);

      const headers = response.headers();
      // `next dev` overwrites Cache-Control with "no-cache, must-revalidate"
      // for dynamic SSR responses. The configured value ("no-store, max-age=0")
      // is asserted against next.config.ts in the unit suite and verified
      // against a `next start` production server; both are non-cacheable.
      expect(headers["cache-control"], path).toMatch(/no-store|no-cache/);
      expect(headers["referrer-policy"], path).toBe("no-referrer");
      expect(headers["x-robots-tag"], path).toBe("noindex, nofollow");
      expect(headers["x-frame-options"], path).toBe("DENY");

      const csp = headers["content-security-policy"] ?? "";
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("script-src");
      expect(csp, path).toContain("https://checkout.razorpay.com");
      expect(csp, path).toContain("connect-src");
      expect(csp, path).not.toContain("*");
    }
  });

  test("the public checkout follows the Tamil locale cookie", async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is not configured");
    await context.addCookies([
      { name: "clutchd_locale", value: "ta", url: baseURL },
    ]);

    await installCheckout(page);
    await stubRazorpay(page);
    await page.goto(`/pay#t=${TOKEN}`);

    await expect(page.getByTestId("checkout-ready")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: ta["checkout.title"] }),
    ).toBeVisible();
    await expect(page.getByTestId("checkout-amount")).toHaveText("₹1,180");
    await expect(page.getByTestId("pay-now")).toHaveText(
      ta["checkout.pay"].replace("{amount}", "₹1,180"),
    );
  });
});
