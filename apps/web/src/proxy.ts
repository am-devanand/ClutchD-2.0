import { NextResponse, type NextRequest } from "next/server";

import {
  buildCheckoutCsp,
  buildCheckoutSecurityHeaders,
  createCspNonce,
  isCheckoutCspPath,
} from "./lib/csp";

/**
 * Next.js 16 Proxy (the renamed middleware convention).
 *
 * Only the public hosted-checkout routes pass through here. A fresh nonce is
 * generated for every request, placed in the request's CSP header so Next.js
 * can nonce its framework scripts and styles, and echoed on the response with
 * no-store caching so a stale document can never be served with a new nonce.
 */
export function proxy(request: NextRequest) {
  if (!isCheckoutCspPath(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  const nonce = createCspNonce();
  const csp = buildCheckoutCsp({
    nonce,
    isDev: process.env.NODE_ENV !== "production",
    apiUrl: process.env.NEXT_PUBLIC_API_URL,
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  const headers = buildCheckoutSecurityHeaders(csp);
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  return response;
}

export const config = {
  matcher: ["/pay", "/pay/:path*"],
};
