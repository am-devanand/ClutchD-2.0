import { defineConfig, devices } from "@playwright/test";

/**
 * Production-header suite for the public hosted checkout.
 *
 * This is intentionally separate from `playwright.config.ts`: the nonce/share
 * behaviour only exists in a built server (the dev overlay adds its own inline
 * styles and Next rewrites Cache-Control during `next dev`).
 *
 * The webServer does **not** use `next start`. It runs
 * `scripts/start-standalone.mjs`, which builds with `NEXT_PUBLIC_API_URL` set
 * (the value is baked in at build time), copies `.next/static` and `public`
 * into the standalone tree, then starts
 * `.next/standalone/apps/web/server.js` — the same entry point a container
 * deployment runs.
 *
 * Run locally:
 *   npm run test:e2e:production
 */
const PORT = Number(process.env.PLAYWRIGHT_PROD_PORT ?? 3101);
const baseURL = `http://127.0.0.1:${PORT}`;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? baseURL;

export default defineConfig({
  testDir: "./e2e-production",
  outputDir: "test-results-production",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    [
      "html",
      { open: "never", outputFolder: "playwright-report-production" },
    ],
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        // Same harness-only workaround as `playwright.config.ts`: Chromium's
        // Local Network Access checks treat a `route.fulfill`ed document as
        // public, so same-origin chunk requests to 127.0.0.1 are blocked and the
        // page never hydrates. The CSP test fulfils one document to inject an
        // un-nonced inline script, so the heuristic is disabled for this test
        // harness only. It does not change any application behaviour or header.
        launchOptions: {
          ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
            ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
            : {}),
          args: ["--disable-features=LocalNetworkAccessChecks"],
        },
      },
    },
  ],
  webServer: {
    command: "node scripts/start-standalone.mjs",
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      // Baked into the client bundle at build time; pass it through so a
      // build without it is never mistaken for a passing run.
      NEXT_PUBLIC_API_URL: apiURL,
      NEXT_TELEMETRY_DISABLED: "1",
      PLAYWRIGHT_PROD_PORT: String(PORT),
      PLAYWRIGHT_PROD_HOSTNAME: "127.0.0.1",
    },
  },
});
