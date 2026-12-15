import { test, expect, type Page } from "@playwright/test";
import { json, mockApi } from "../e2e/support/api";
import { PAYMENT_ID, TOTAL_PAISE } from "../e2e/support/data";
import { en } from "../apps/web/src/locales/en";
import {
  RAZORPAY_STYLE_ATTR_HASHES,
  RAZORPAY_STYLE_HASHES,
} from "../apps/web/src/lib/razorpay-hashes.ts";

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

const RAZORPAY_STUB = `
window.__razorpayOpened = 0;
window.Razorpay = function (options) {
  window.__razorpayOptions = options;
  this.open = function () { window.__razorpayOpened += 1; };
};
`;

function directive(csp: string, name: string): string {
  return (
    csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part === name || part.startsWith(`${name} `)) ?? ""
  );
}

function nonceFromCsp(csp: string): string | null {
  return /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp)?.[1] ?? null;
}

async function installCheckout(page: Page) {
  return mockApi(page, {
    user: null,
    overrides: [
      {
        method: "POST",
        path: EXCHANGE_PATH,
        handler: async ({ route }) => json(route, SESSION),
      },
    ],
  });
}

async function stubRazorpay(page: Page) {
  await page.route("https://checkout.razorpay.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: RAZORPAY_STUB,
    });
  });
}

async function recordViolations(page: Page) {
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

async function readViolations(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  );
}

test.describe("production CSP for the public checkout", () => {
  test("both checkout routes carry a strict, no-store, per-request policy", async ({
    page,
  }) => {
    for (const path of ["/pay", "/pay/return"]) {
      const response = await page.request.get(path);
      expect(response.status(), path).toBe(200);

      const headers = response.headers();
      const csp = headers["content-security-policy"] ?? "";
      const script = directive(csp, "script-src");
      const style = directive(csp, "style-src");

      expect(script, path).toContain("'strict-dynamic'");
      expect(script, path).toContain("https://checkout.razorpay.com");
      expect(script, path).not.toContain("'unsafe-inline'");
      expect(script, path).not.toContain("'unsafe-eval'");
      expect(nonceFromCsp(csp), path).not.toBeNull();

      expect(style, path).not.toContain("'unsafe-inline'");
      expect(style, path).toContain("'nonce-");
      // Every known Razorpay variant's style hashes must be served, so a
      // rotation that only matches one build cannot silently regress the modal.
      for (const hash of RAZORPAY_STYLE_HASHES) {
        expect(style, path).toContain(`'${hash}'`);
      }
      const styleAttr = directive(csp, "style-src-attr");
      expect(styleAttr, path).toContain("'unsafe-hashes'");
      for (const hash of RAZORPAY_STYLE_ATTR_HASHES) {
        expect(styleAttr, path).toContain(`'${hash}'`);
      }
      expect(styleAttr, path).not.toContain("'unsafe-inline'");

      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).not.toContain("*");

      // A nonce-bearing document is never cacheable after this response.
      expect(headers["cache-control"], path).toContain("no-store");
      expect(headers["pragma"], path).toBe("no-cache");
      expect(headers["expires"], path).toBe("0");
      expect(headers["referrer-policy"], path).toBe("no-referrer");
      expect(headers["x-robots-tag"], path).toBe("noindex, nofollow");
      expect(headers["x-frame-options"], path).toBe("DENY");
    }
  });

  test("no nonce is reused and every framework/inline script matches it", async ({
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

    const response = await page.goto(`/pay#t=${TOKEN}`);
    await expect(page.getByTestId("checkout-error")).toBeVisible();
    const headerNonce = nonceFromCsp(
      (await response?.allHeaders())["content-security-policy"] ?? "",
    );
    expect(headerNonce).not.toBeNull();

    const published = await page
      .locator('meta[name="csp-nonce"]')
      .getAttribute("content");
    expect(published).toBe(headerNonce);

    // The server-rendered HTML is the authoritative set of framework tags.
    // Chunks requested later through `'strict-dynamic'` carry no nonce.
    const html = (await response?.text()) ?? "";
    const htmlNonces = [...html.matchAll(/\bnonce="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(htmlNonces.length).toBeGreaterThan(0);
    for (const nonce of htmlNonces) expect(nonce).toBe(headerNonce);

    const nonced = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLScriptElement>("script[nonce]")).map(
        (script) => ({ src: script.src, nonce: script.nonce }),
      ),
    );
    expect(nonced.length).toBeGreaterThan(0);
    for (const script of nonced) expect(script.nonce).toBe(headerNonce);
    expect(nonced.some((script) => script.src.includes("/_next/"))).toBe(true);

    const inline = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLScriptElement>("script:not([src])")).map(
        (script) => script.nonce,
      ),
    );
    expect(inline.some((nonce) => nonce === headerNonce)).toBe(true);
  });

  test("an injected parser-inserted inline script is blocked", async ({ page }) => {
    await recordViolations(page);
    await page.route("**/pay", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "</body>",
        "<script>window.__injectedInlineRan = true</script></body>",
      );
      await route.fulfill({ response, body });
    });

    await page.goto("/pay");
    await expect(page.getByTestId("checkout-error")).toBeVisible();

    expect(
      await page.evaluate(
        () => (window as unknown as { __injectedInlineRan?: boolean }).__injectedInlineRan,
      ),
    ).toBeUndefined();
    const violations = await readViolations(page);
    expect(violations.some((entry) => entry.startsWith("script-src-elem"))).toBe(
      true,
    );
  });

  test("inline styles need a nonce or hash; CSSOM writes still work", async ({
    page,
  }) => {
    await recordViolations(page);
    await page.goto("/pay");
    await expect(page.getByTestId("checkout-error")).toBeVisible();

    const nonce = await page
      .locator('meta[name="csp-nonce"]')
      .getAttribute("content");
    expect(nonce).not.toBeNull();

    const result = await page.evaluate((pageNonce) => {
      const probe = document.createElement("div");
      probe.id = "csp-style-probe";
      document.body.appendChild(probe);
      const out: Record<string, string> = {};

      const arbitrary = document.createElement("style");
      arbitrary.textContent =
        "#csp-style-probe{outline:3px solid rgb(255, 0, 0)}";
      document.head.appendChild(arbitrary);
      out.arbitraryStyle = getComputedStyle(probe).outlineStyle;

      const nonced = document.createElement("style");
      nonced.nonce = pageNonce ?? "";
      nonced.textContent =
        "#csp-style-probe{outline:1px solid rgb(0, 128, 0)}";
      document.head.appendChild(nonced);
      out.noncedStyle = getComputedStyle(probe).outlineStyle;

      probe.style.color = "rgb(1, 2, 3)";
      out.cssomStyle = getComputedStyle(probe).color;

      const attacker = document.createElement("div");
      document.body.appendChild(attacker);
      attacker.setAttribute("style", "position:fixed");
      out.arbitraryAttribute = getComputedStyle(attacker).position;

      return out;
    }, nonce);

    expect(result.arbitraryStyle).toBe("none");
    expect(result.noncedStyle).toBe("solid");
    expect(result.cssomStyle).toBe("rgb(1, 2, 3)");
    expect(result.arbitraryAttribute).toBe("static");

    const violations = await readViolations(page);
    expect(violations.some((entry) => entry.startsWith("style-src-elem"))).toBe(
      true,
    );
    expect(violations.some((entry) => entry.startsWith("style-src-attr"))).toBe(
      true,
    );
  });

  test("Razorpay loads under strict-dynamic and carries the page nonce", async ({
    page,
  }) => {
    await recordViolations(page);
    await installCheckout(page);
    await stubRazorpay(page);

    await page.goto(`/pay#t=${TOKEN}`);
    await expect(page.getByTestId("checkout-ready")).toBeVisible();
    await page.getByTestId("pay-now").click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __razorpayOpened?: number }).__razorpayOpened ??
            0,
        ),
      )
      .toBe(1);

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
    expect(await readViolations(page)).toEqual([]);
  });

  test("the return page is neutral and a normal app route is unchanged", async ({
    page,
  }) => {
    await page.goto("/pay/return");
    await expect(page.getByTestId("pay-return")).toBeVisible();

    const login = await page.goto("/login");
    await expect(
      page.getByRole("heading", { name: en["auth.login.title"] }),
    ).toBeVisible();

    const headers = (await login?.allHeaders()) ?? {};
    // The proxy matcher is checkout-only: the authenticated app keeps its
    // existing header contract and receives no nonce policy.
    expect(headers["content-security-policy"]).toBeUndefined();
    expect(headers["x-frame-options"]).toBe("DENY");
  });
});
