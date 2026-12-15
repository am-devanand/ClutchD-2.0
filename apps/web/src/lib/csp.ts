/**
 * Content Security Policy for the public hosted-checkout routes.
 *
 * A nonce is generated once per request in `proxy.ts` and reflected in both the
 * response policy and Next.js's auto-nonced framework scripts. Nothing in this
 * module touches the authenticated app routes: the policy is deliberately
 * scoped to `/pay` and its children so the rest of the site keeps its existing
 * header contract.
 */

import {
  RAZORPAY_STYLE_ATTR_HASHES,
  RAZORPAY_STYLE_HASHES,
} from "./razorpay-hashes.ts";

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com";
const RAZORPAY_API = "https://api.razorpay.com";
const RAZORPAY_LUMBERJACK = "https://lumberjack.razorpay.com";
const RAZORPAY_LUMBERJACK_CX = "https://lumberjack-cx.razorpay.com";
const RAZORPAY_CDN = "https://cdn.razorpay.com";

/**
 * Razorpay Standard Checkout injects inline `<style>` elements and `style`
 * attributes that we cannot nonce; their exact text is allow-listed by SHA-256
 * in `razorpay-hashes.ts` for every known `checkout.js` variant. Blocking an
 * unknown variant does not break payment: CSSOM writes (`element.style.x = …`)
 * are not governed by CSP. It only loses the injected overlay/mobile-layout
 * rules and the loader's inline attribute, so the hashes are refreshed
 * deliberately rather than replaced with `'unsafe-inline'`.
 */
export { RAZORPAY_STYLE_ATTR_HASHES, RAZORPAY_STYLE_HASHES };

export const CSP_NONCE_META = "csp-nonce";

export interface CspOptions {
  nonce: string;
  isDev: boolean;
  /** `NEXT_PUBLIC_API_URL`; only its origin is used. */
  apiUrl?: string;
}

export interface CheckoutSecurityHeaders {
  "Cache-Control": string;
  Pragma: string;
  Expires: string;
  "Content-Security-Policy": string;
}

/** `/pay`, `/pay/return` and any future child of `/pay`. */
export function isCheckoutCspPath(pathname: string): boolean {
  return pathname === "/pay" || pathname.startsWith("/pay/");
}

/**
 * A fresh 256-bit nonce. `base64url` is valid CSP nonce syntax and contains no
 * characters that need escaping in a header.
 */
export function createCspNonce(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 64) {
    throw new RangeError("A CSP nonce needs between 16 and 64 random bytes");
  }
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isValidCspNonce(nonce: string): boolean {
  return /^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(nonce);
}

function apiOrigin(raw: string | undefined): string {
  try {
    return new URL(raw ?? "http://localhost:8000").origin;
  } catch {
    return "http://localhost:8000";
  }
}

/** Extracts the first nonce from a CSP header, for tests and diagnostics. */
export function extractCspNonce(csp: string): string | null {
  const match = /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp);
  return match?.[1] ?? null;
}

/**
 * Production keeps `unsafe-inline` out of every script/style directive.
 * `strict-dynamic` lets the nonced Next.js bootstrap load its own chunks and
 * lets Razorpay load its JSONP helper; the explicit Razorpay hosts remain as
 * the CSP2 fallback. Development adds only `unsafe-eval` (React's debugger) and
 * relaxed inline styles for the dev overlay; production stays strict.
 */
export function buildCheckoutCsp({
  nonce,
  isDev,
  apiUrl,
}: CspOptions): string {
  if (!isValidCspNonce(nonce)) {
    throw new Error("Refusing to build a CSP with an invalid nonce");
  }

  const scriptSources = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    ...(isDev ? ["'unsafe-eval'"] : []),
    RAZORPAY_SCRIPT,
  ];

  const styleSources = isDev
    ? ["'self'", "'unsafe-inline'"]
    : ["'self'", `'nonce-${nonce}'`, ...RAZORPAY_STYLE_HASHES.map((hash) => `'${hash}'`)];

  const directives = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src ${styleSources.join(" ")}`,
    ...(isDev
      ? []
      : [
          `style-src-attr 'unsafe-hashes' ${RAZORPAY_STYLE_ATTR_HASHES.map(
            (hash) => `'${hash}'`,
          ).join(" ")}`,
        ]),
    `img-src 'self' data: ${RAZORPAY_CDN}`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin(apiUrl)} ${RAZORPAY_SCRIPT} ${RAZORPAY_API} ${RAZORPAY_LUMBERJACK} ${RAZORPAY_LUMBERJACK_CX}`,
    `frame-src ${RAZORPAY_API} ${RAZORPAY_SCRIPT}`,
    `form-action 'self' ${RAZORPAY_API} ${RAZORPAY_SCRIPT}`,
  ];

  return directives.join("; ");
}

/**
 * A nonce-bearing document must never be reused. Keeping these headers beside
 * the policy (rather than in `next.config.ts`) makes that invariant explicit.
 */
export function buildCheckoutSecurityHeaders(
  csp: string,
): CheckoutSecurityHeaders {
  return {
    "Cache-Control": "private, no-store, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
    "Content-Security-Policy": csp,
  };
}
