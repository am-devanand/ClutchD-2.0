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

function scriptDirective(csp: string): string {
  return (
    csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src")) ?? ""
  );
}

function nonceFromCsp(csp: string): string | null {
  return /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp)?.[1] ?? null;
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
      expect(scriptDirective(csp), path).not.toContain("'unsafe-inline'");
      expect(nonceFromCsp(csp), path).not.toBeNull();
    }
  });

  test("each response mints a fresh nonce and framework scripts carry it", async ({
    page,
  }) => {
    const first = await page.request.get("/pay");
    const second = await page.request.get("/pay");
    const firstNonce = nonceFromCsp(
      first.headers()["content-security-policy"] ?? "",
    );
    const secondNonce = nonceFromCsp(
      second.headers()["content-security-policy"] ?? "",
    );
    expect(firstNonce).not.toBeNull();
    expect(secondNonce).not.toBeNull();
    expect(firstNonce).not.toBe(secondNonce);

    await installCheckout(page);
    const response = await page.goto(`/pay#t=${TOKEN}`);
    await expect(page.getByTestId("checkout-ready")).toBeVisible();

    const headerNonce = nonceFromCsp(
      (await response?.allHeaders())["content-security-policy"] ?? "",
    );
    expect(headerNonce).not.toBeNull();

    const published = await page
      .locator('meta[name="csp-nonce"]')
      .getAttribute("content");
    expect(published).toBe(headerNonce);

    // Every nonce Next.js put in the server-rendered document must be the one
    // from this response's policy. The HTML is authoritative: later chunks are
    // loaded by `'strict-dynamic'` and correctly carry no nonce at all.
    const html = (await response?.text()) ?? "";
    const htmlNonces = [...html.matchAll(/\bnonce="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(htmlNonces.length).toBeGreaterThan(0);
    for (const nonce of htmlNonces) expect(nonce).toBe(headerNonce);

    // In the live DOM, any script that still exposes a nonce must match, and a
    // framework script must be among them.
    const domNonces = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLScriptElement>("script[nonce]")).map(
        (script) => ({ src: script.src, nonce: script.nonce }),
      ),
    );
    expect(domNonces.length).toBeGreaterThan(0);
    for (const script of domNonces) expect(script.nonce).toBe(headerNonce);
    expect(domNonces.some((script) => script.src.includes("/_next/"))).toBe(true);

    // Next.js streams hydration/RSC data as inline scripts; they must be
    // nonced too or the page falls back to client rendering.
    const inlineNonces = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLScriptElement>("script:not([src])"))
        .map((script) => script.nonce),
    );
    expect(inlineNonces.some((nonce) => nonce === headerNonce)).toBe(true);
  });

  test("a parser-inserted inline script without the nonce is blocked", async ({
    page,
    consoleGuard,
  }) => {
    // The browser logs the blocked script as a console error on purpose.
    consoleGuard.allow(/Content Security Policy/);
    await recordCspViolations(page);
    await page.route("**/pay", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "</body>",
        "<script>window.__injectedInlineRan = true</script></body>",
      );
      // `response.text()` is already decoded; keeping the upstream
      // content-encoding/length would make the browser truncate the body.
      const headers = { ...response.headers() };
      for (const key of [
        "content-encoding",
        "content-length",
        "transfer-encoding",
        "etag",
      ]) {
        delete headers[key];
      }
      await route.fulfill({ status: response.status(), headers, body });
    });

    await page.goto("/pay");
    await expect(page.getByTestId("checkout-error")).toBeVisible();

    expect(
      await page.evaluate(
        () => (window as unknown as { __injectedInlineRan?: boolean }).__injectedInlineRan,
      ),
    ).toBeUndefined();
    const violations = await cspViolations(page);
    expect(violations.some((entry) => entry.startsWith("script-src-elem"))).toBe(
      true,
    );
  });

  test("Razorpay's injected script carries the page nonce", async ({ page }) => {
    await recordCspViolations(page);
    await installCheckout(page);
    await stubRazorpay(page);
    await openCheckout(page);
    await clickPay(page);

    const published = await page
      .locator('meta[name="csp-nonce"]')
      .getAttribute("content");
    const scriptNonce = await page.evaluate(
      () =>
        document.querySelector<HTMLScriptElement>(
          'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
        )?.nonce ?? null,
    );
    expect(scriptNonce).toBe(published);
    expect(await cspViolations(page)).toEqual([]);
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
