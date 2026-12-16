import type { NextConfig } from "next";

import { validateApiOriginEnv } from "./src/lib/api-origin.ts";

// Build-time gate: `NEXT_PUBLIC_API_URL` is inlined into the browser bundle and
// supplies the checkout CSP's `connect-src`, so a missing, malformed or
// plain-HTTP public origin must stop the build rather than ship a bundle whose
// own policy blocks it.
validateApiOriginEnv({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NODE_ENV: process.env.NODE_ENV,
});

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com";
const RAZORPAY_API = "https://api.razorpay.com";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",
  // Playwright starts the dev server on 127.0.0.1; Next 16 blocks dev
  // resources from an origin it did not start with unless it is listed here.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // The dev indicator is a floating badge in the bottom-left corner, which is
  // exactly where the floating nav pill sits — it intercepts real taps on the
  // Home tab during `next dev`. Off in development so the app behaves like the
  // built product; errors are still surfaced by the overlay itself.
  devIndicators: false,
  transpilePackages: ["@clutchd/domain", "@clutchd/contracts"],
  // Map tiles are proxied through this origin so the browser makes one kind of
  // request, the app origin is never blocked by a tile host's CORS policy, and
  // the Playwright suite can intercept tiles deterministically.
  //
  // The upstream defaults to the public OpenStreetMap tile server, which is
  // fine for development and light internal use. A production deployment should
  // set MAP_TILE_UPSTREAM to a tile plan it is licensed for and is expected to
  // pay for — see docs/CUSTOMER-APP.md.
  async rewrites() {
    const upstream = (process.env.MAP_TILE_UPSTREAM ?? "https://tile.openstreetmap.org")
      .replace(/\/+$/, "");
    return [
      {
        source: "/api/map-tiles/:z/:x/:y.png",
        destination: `${upstream}/:z/:x/:y.png`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "geolocation=(self), camera=(), microphone=()",
          },
        ],
      },
      // The per-request policy and its cache headers for `/pay` are issued by
      // `src/proxy.ts` (a nonce cannot be static). This rule keeps the remaining
      // hardening headers; it is ordered after the global rule so its
      // Referrer-Policy, X-Robots-Tag and Permissions-Policy replace the site
      // defaults for these public routes.
      {
        source: "/pay/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Permissions-Policy",
            value: `geolocation=(), camera=(), microphone=(), payment=(self "${RAZORPAY_API}" "${RAZORPAY_SCRIPT}")`,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
