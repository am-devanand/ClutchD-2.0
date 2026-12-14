import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * The API origin is a deployment value, not a guessed domain. It is added to
 * `connect-src` explicitly so the public checkout can call the token exchange
 * without a wildcard. `NEXT_PUBLIC_API_URL` is baked into the browser bundle,
 * so the build and the header must be produced with the same value.
 */
function apiOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
  try {
    return new URL(raw).origin;
  } catch {
    return "http://localhost:8000";
  }
}

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com";
const RAZORPAY_API = "https://api.razorpay.com";
const RAZORPAY_LUMBERJACK = "https://lumberjack.razorpay.com";
const RAZORPAY_LUMBERJACK_CX = "https://lumberjack-cx.razorpay.com";
const RAZORPAY_CDN = "https://cdn.razorpay.com";

/**
 * Hosted checkout runs in a system browser. Next hydration needs inline
 * scripts/styles (and `eval` in development only); Razorpay Standard Checkout
 * needs its script, the modal/3-D Secure frames and its telemetry endpoints.
 * Every source is named explicitly — there is no wildcard.
 */
const PUBLIC_CHECKOUT_CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} ${RAZORPAY_SCRIPT}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${RAZORPAY_CDN}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin()} ${RAZORPAY_SCRIPT} ${RAZORPAY_API} ${RAZORPAY_LUMBERJACK} ${RAZORPAY_LUMBERJACK_CX}`,
  `frame-src ${RAZORPAY_API} ${RAZORPAY_SCRIPT}`,
  `form-action 'self' ${RAZORPAY_API} ${RAZORPAY_SCRIPT}`,
].join("; ");

const PUBLIC_CHECKOUT_HEADERS = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "Pragma", value: "no-cache" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: PUBLIC_CHECKOUT_CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: `geolocation=(), camera=(), microphone=(), payment=(self "${RAZORPAY_API}" "${RAZORPAY_SCRIPT}")`,
  },
];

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
      // `/pay/:path*` also matches `/pay` itself; one rule covers the checkout
      // and the neutral return page. It is intentionally ordered after the
      // global rule so its Referrer-Policy, Permissions-Policy and CSP replace
      // the site defaults for these public routes.
      {
        source: "/pay/:path*",
        headers: PUBLIC_CHECKOUT_HEADERS,
      },
    ];
  },
};

export default nextConfig;
