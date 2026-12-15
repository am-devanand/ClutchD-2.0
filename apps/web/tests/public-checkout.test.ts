import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CSP_NONCE_META,
  CheckoutError,
  buildRazorpayOptions,
  ensureRazorpayScript,
  exchangeCheckoutToken,
  extractCheckoutToken,
  getRazorpayConstructor,
  parseCheckoutSession,
  readCspNonce,
  stripCheckoutFragment,
  type CheckoutSession,
} from "../src/lib/checkout.ts";
import { API_URL } from "../src/lib/config.ts";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

const SESSION: CheckoutSession = {
  payment_id: "22222222-2222-4222-8222-222222222222",
  method: "razorpay",
  amount_paise: 118_000,
  currency: "INR",
  gateway_order_id: "order_test_abc123",
  razorpay_key_id: "rzp_test_abc123",
  expires_at: "2099-01-01T00:00:00Z",
  booking_reference: "A1B2C3D4",
};

const SESSION_BODY: Record<string, unknown> = { ...SESSION };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

test("the checkout token is read only from the URL fragment", () => {
  assert.equal(extractCheckoutToken("#t=abc"), "abc");
  assert.equal(extractCheckoutToken("t=abc"), "abc");
  assert.equal(extractCheckoutToken("#x=1&t=abc"), "abc");
  assert.equal(extractCheckoutToken("#t="), null);
  assert.equal(extractCheckoutToken("#"), null);
  assert.equal(extractCheckoutToken(""), null);
  assert.equal(extractCheckoutToken(null), null);
  assert.equal(extractCheckoutToken(undefined), null);
});

test("stripping the fragment preserves path and query and never adds the token", () => {
  const calls: Array<{ state: unknown; url: string }> = [];
  const history = {
    state: { marker: 1 },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      calls.push({ state, url: String(url ?? "") });
    },
  };
  const win = {
    location: { pathname: "/pay", search: "", hash: "#t=secret-token" },
    history,
  };

  stripCheckoutFragment(win);
  assert.deepEqual(calls, [{ state: { marker: 1 }, url: "/pay" }]);

  stripCheckoutFragment({
    location: { pathname: "/pay", search: "?lang=ta", hash: "#t=secret-token" },
    history,
  });
  assert.equal(calls.at(-1)?.url, "/pay?lang=ta");
  assert.equal(calls.some((call) => call.url.includes("secret-token")), false);
});

test("the exchange is a credential-free, no-store POST with the token only in the body", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const session = await exchangeCheckoutToken("tok_123", async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(SESSION_BODY);
  });

  assert.deepEqual(session, SESSION);
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, `${API_URL}/api/v1/payments/checkout-sessions/exchange`);
  assert.equal(new URL(call.url).search, "");
  assert.equal(new URL(call.url).hash, "");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.credentials, "omit");
  assert.equal(call.init.cache, "no-store");
  assert.equal(call.init.referrerPolicy, "no-referrer");
  assert.equal(call.init.body, JSON.stringify({ token: "tok_123" }));

  const headers = new Headers(call.init.headers);
  assert.equal(headers.get("authorization"), null);
  assert.equal(headers.get("x-csrf-token"), null);
  assert.equal(headers.get("x-client-type"), null);
  assert.equal(headers.get("cookie"), null);
});

test("exchange failures map to distinct recovery kinds", async () => {
  const cases: Array<[number, string | undefined, string]> = [
    [404, "checkout_session_invalid", "invalid_token"],
    [409, "checkout_stale", "stale"],
    [409, "gateway_not_configured", "unavailable"],
    [409, "checkout_unavailable", "unavailable"],
    [429, undefined, "rate_limited"],
    [503, undefined, "unavailable"],
    [500, undefined, "unknown"],
  ];

  for (const [status, code, kind] of cases) {
    await assert.rejects(
      () =>
        exchangeCheckoutToken("tok", async () =>
          jsonResponse(code ? { error: { code } } : {}, status),
        ),
      (error: unknown) =>
        error instanceof CheckoutError &&
        error.kind === kind &&
        error.status === status,
    );
  }
});

test("network, malformed and expired exchanges fail safely", async () => {
  await assert.rejects(
    () =>
      exchangeCheckoutToken("tok", async () => {
        throw new Error("offline");
      }),
    (error: unknown) => error instanceof CheckoutError && error.kind === "network",
  );

  await assert.rejects(
    () =>
      exchangeCheckoutToken(
        "tok",
        async () => new Response("not-json", { status: 200 }),
      ),
    (error: unknown) => error instanceof CheckoutError && error.kind === "malformed",
  );

  await assert.rejects(
    () =>
      exchangeCheckoutToken("tok", async () =>
        jsonResponse({ ...SESSION_BODY, expires_at: "2020-01-01T00:00:00Z" }),
      ),
    (error: unknown) => error instanceof CheckoutError && error.kind === "expired",
  );
});

test("checkout errors never echo the submitted token", async () => {
  const token = "super-secret-token";
  await assert.rejects(
    () =>
      exchangeCheckoutToken(token, async () =>
        jsonResponse({ error: { code: "checkout_session_invalid" } }, 404),
      ),
    (error: unknown) =>
      error instanceof CheckoutError &&
      !error.message.includes(token) &&
      !JSON.stringify(error).includes(token),
  );
});

test("the exchange response is rejected before any unsafe value reaches the UI", () => {
  assert.deepEqual(parseCheckoutSession(SESSION_BODY), SESSION);

  const invalid: Array<[string, unknown]> = [
    ["missing body", null],
    ["not an object", "nope"],
    ["bad payment id", { ...SESSION_BODY, payment_id: "not-a-uuid" }],
    ["wrong method", { ...SESSION_BODY, method: "cash" }],
    ["missing order", { ...SESSION_BODY, gateway_order_id: "" }],
    ["bad order", { ...SESSION_BODY, gateway_order_id: "fake_order" }],
    ["missing key", { ...SESSION_BODY, razorpay_key_id: "" }],
    ["secret key", { ...SESSION_BODY, razorpay_key_id: "rzp_secret" }],
    ["zero amount", { ...SESSION_BODY, amount_paise: 0 }],
    ["fraction amount", { ...SESSION_BODY, amount_paise: 10.5 }],
    ["negative amount", { ...SESSION_BODY, amount_paise: -1 }],
    ["usd", { ...SESSION_BODY, currency: "USD" }],
    ["bad expiry", { ...SESSION_BODY, expires_at: "soon" }],
    ["missing reference", { ...SESSION_BODY, booking_reference: " " }],
  ];

  for (const [name, body] of invalid) {
    assert.throws(
      () => parseCheckoutSession(body),
      (error: unknown) => error instanceof CheckoutError && error.kind === "malformed",
      name,
    );
  }
});

test("Razorpay options are server-owned and contain neither callback_url nor PII", () => {
  let completed = 0;
  let dismissed = 0;
  const options = buildRazorpayOptions(SESSION, {
    onComplete: () => {
      completed += 1;
    },
    onDismiss: () => {
      dismissed += 1;
    },
  });

  assert.equal(options.key, SESSION.razorpay_key_id);
  assert.equal(options.order_id, SESSION.gateway_order_id);
  assert.equal(options.amount, SESSION.amount_paise);
  assert.equal(options.currency, "INR");
  assert.equal(options.name, "ClutchD");
  assert.match(options.description, /A1B2C3D4/);
  assert.deepEqual(options.notes, { payment_id: SESSION.payment_id });
  assert.deepEqual(options.theme, { color: "#2563ff" });
  assert.equal("callback_url" in options, false);
  assert.equal("prefill" in options, false);

  options.handler({});
  assert.equal(completed, 1);
  options.modal?.ondismiss?.();
  assert.equal(dismissed, 1);
});

test("a missing or malformed Razorpay global is rejected", () => {
  assert.equal(getRazorpayConstructor({}), null);
  assert.equal(getRazorpayConstructor({ Razorpay: "nope" }), null);
  assert.equal(getRazorpayConstructor(null), null);

  class Gateway {
    open(): void {
      // The test only checks constructor selection.
    }
  }
  assert.equal(getRazorpayConstructor({ Razorpay: Gateway }), Gateway);
});

interface FakeScript {
  src: string;
  async: boolean;
  nonce?: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove: () => void;
}

function fakeDocument(nonce?: string): { doc: Document; scripts: FakeScript[] } {
  const scripts: FakeScript[] = [];
  const doc = {
    querySelector(selector: string) {
      if (selector === `meta[name="${CSP_NONCE_META}"]`) {
        return nonce ? { content: nonce } : null;
      }
      const prefix = 'script[src="';
      const suffix = '"]';
      if (!selector.startsWith(prefix) || !selector.endsWith(suffix)) return null;
      const src = selector.slice(prefix.length, -suffix.length);
      return scripts.find((script) => script.src === src) ?? null;
    },
    createElement() {
      const script: FakeScript = {
        src: "",
        async: false,
        onload: null,
        onerror: null,
        remove() {
          const index = scripts.indexOf(script);
          if (index >= 0) scripts.splice(index, 1);
        },
      };
      return script;
    },
    body: {
      appendChild(script: FakeScript) {
        scripts.push(script);
        return script;
      },
    },
  };
  return { doc: doc as unknown as Document, scripts };
}

test("the Razorpay script loads once, carries the page nonce and can be retried", async () => {
  const { doc, scripts } = fakeDocument("nonce-value-123");
  assert.equal(readCspNonce(doc), "nonce-value-123");

  const first = ensureRazorpayScript(doc);
  const second = ensureRazorpayScript(doc);
  assert.equal(scripts.length, 1);
  assert.equal(first, second);
  assert.equal(scripts[0]!.nonce, "nonce-value-123");
  scripts[0]!.onload?.();
  assert.equal(await first, true);

  const failed = fakeDocument("nonce-value-456");
  const attempt = ensureRazorpayScript(failed.doc);
  assert.equal(failed.scripts.length, 1);
  assert.equal(failed.scripts[0]!.nonce, "nonce-value-456");
  failed.scripts[0]!.onerror?.();
  assert.equal(await attempt, false);
  assert.equal(failed.scripts.length, 0);

  const retry = ensureRazorpayScript(failed.doc);
  assert.equal(failed.scripts.length, 1);
  failed.scripts[0]!.onload?.();
  assert.equal(await retry, true);
});

test("a document without the nonce meta still loads the trusted script", async () => {
  const { doc, scripts } = fakeDocument();
  assert.equal(readCspNonce(doc), undefined);
  const loaded = ensureRazorpayScript(doc);
  assert.equal(scripts[0]!.nonce, undefined);
  scripts[0]!.onload?.();
  assert.equal(await loaded, true);
});

test("the public checkout never uses storage, logs, callback_url or a capture call", () => {
  const checkout = readSource("../src/lib/checkout.ts");
  const page = readSource("../src/app/pay/page.tsx");
  const combined = `${checkout}\n${page}`;

  assert.match(checkout, /credentials: "omit"/);
  assert.match(checkout, /cache: "no-store"/);
  assert.match(checkout, /referrerPolicy: "no-referrer"/);
  assert.doesNotMatch(combined, /callback_url\s*:/);
  assert.doesNotMatch(combined, /localStorage|sessionStorage/);
  assert.doesNotMatch(combined, /console\.(log|info|warn|error)/);
  assert.doesNotMatch(combined, /\/capture/);
  assert.match(page, /router\.replace\("\/pay\/return"\)/);
  assert.doesNotMatch(page, /<input/);
});

test("the return page ignores query parameters and deep-links to the native app", () => {
  const source = readSource("../src/app/pay/return/page.tsx");
  assert.doesNotMatch(source, /useSearchParams|location\.search|window\.location/);
  assert.doesNotMatch(source, /razorpay_payment_id|razorpay_signature/);
  assert.match(source, /CUSTOMER_APP_RETURN_URL/);
  assert.match(
    readSource("../src/lib/checkout.ts"),
    /clutchd-customer:\/\/payment\/return/,
  );
});

test("public routes skip the authenticated session, location bootstrap and site chrome", () => {
  assert.match(readSource("../src/lib/session.tsx"), /isPublicCheckoutRoute/);
  assert.match(readSource("../src/components/site-chrome.tsx"), /isPublicCheckoutRoute/);

  const shell = readSource("../src/components/root-shell.tsx");
  assert.match(shell, /isPublicCheckoutRoute/);
  assert.match(
    shell,
    /if \(isPublicCheckoutRoute\(pathname\)\) \{[\s\S]*?return <AppChrome>\{children\}<\/AppChrome>/,
  );
});

test("static config keeps checkout hardening but no longer owns the CSP", () => {
  const config = readSource("../next.config.ts");
  // A nonce changes per request, so the policy and its cache headers moved to
  // the Proxy. A static `unsafe-inline` CSP must never come back here.
  assert.doesNotMatch(config, /Content-Security-Policy/);
  assert.doesNotMatch(config, /unsafe-inline/);
  assert.doesNotMatch(config, /Cache-Control/);
  assert.match(config, /Referrer-Policy/);
  assert.match(config, /"no-referrer"/);
  assert.match(config, /X-Robots-Tag/);
  assert.match(config, /"noindex, nofollow"/);
  assert.match(config, /https:\/\/checkout\.razorpay\.com/);
  assert.match(config, /source: "\/pay\/:path\*"/);
});

test("the proxy mints the nonce and the layout publishes it", () => {
  const proxy = readSource("../src/proxy.ts");
  assert.match(proxy, /createCspNonce/);
  assert.match(proxy, /requestHeaders\.set\("x-nonce", nonce\)/);
  assert.match(proxy, /Content-Security-Policy/);
  assert.match(proxy, /matcher: \["\/pay", "\/pay\/:path\*"\]/);

  const layout = readSource("../src/app/pay/layout.tsx");
  assert.match(layout, /export const dynamic = "force-dynamic"/);
  assert.match(layout, /name=["']csp-nonce["']/);

  const checkout = readSource("../src/lib/checkout.ts");
  assert.match(checkout, /CSP_NONCE_META = "csp-nonce"/);
  assert.match(checkout, /script\.nonce = nonce/);
});

test("checkout copy is present in English and Tamil", () => {
  const keys = Object.keys(en).filter((key) => key.startsWith("checkout."));
  assert.ok(keys.length >= 30, `expected checkout keys, found ${keys.length}`);

  const tamil = ta as Record<string, string>;
  for (const key of keys) {
    assert.ok(tamil[key]?.trim(), `missing Tamil copy for ${key}`);
  }

  assert.match(en["checkout.pay"], /\{amount\}/);
  assert.match(ta["checkout.pay"], /\{amount\}/);
});
