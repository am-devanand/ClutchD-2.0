import type { NextConfig } from "next";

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
    ];
  },
};

export default nextConfig;
