import { defineConfig, devices } from "@playwright/test";

/**
 * Browser suite for the ClutchD web app.
 *
 * The suite starts only the Next.js dev server. Every `/api/v1/**` request is
 * intercepted with deterministic fixtures (see `e2e/support/api.ts`), so no API
 * process, real account, Razorpay key or network payment is involved.
 *
 * Run locally:
 *   npx playwright install chromium
 *   npm run test:e2e
 */
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 3100);
const baseURL = `http://127.0.0.1:${PORT}`;
// Same-origin keeps mocked requests free of cross-origin/CORS handling.
const apiURL = process.env.PLAYWRIGHT_API_URL ?? baseURL;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  // Next dev compiles routes on demand. A small worker pool keeps the first
  // parallel run deterministic on a cold cache instead of racing compilation.
  workers: 2,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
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
      },
    },
  ],
  webServer: {
    command: `npm --workspace @clutchd/web run dev -- --port ${PORT}`,
    url: `${baseURL}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_API_URL: apiURL,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
