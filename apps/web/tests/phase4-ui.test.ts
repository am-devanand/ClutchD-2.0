/**
 * Source-level regression guards for Phase 4 UI work. These complement the pure
 * unit tests: the stale-locale bug and the polling wiring only exist inside the
 * page components, so the cheapest deterministic guard is to assert how those
 * components are wired.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const read = (relative: string) => readFileSync(join(webRoot, relative), "utf8");

test("garages keeps the raw error and localises it during render", () => {
  const source = read("src/app/garages/page.tsx");
  assert.doesNotMatch(source, /setError\(errorMessage\(caught, t\)\)/);
  assert.match(source, /useState<unknown \| null>\(null\)/);
  assert.match(source, /const errorText = error \? errorMessage\(error, t\) : null/);
  assert.match(source, /message=\{errorText\}/);
});

test("provider console polls profile, offers and assigned jobs through the visible-tab poller", () => {
  const source = read("src/app/provider/page.tsx");
  assert.match(source, /useVisibilityPolling\(pollConsole,/);
  assert.match(source, /\/api\/v1\/providers\/me/);
  assert.match(source, /\/api\/v1\/offers\/mine/);
  assert.match(source, /\/api\/v1\/bookings\?as_role=provider/);
  assert.match(source, /actionableOffers\(offerList\)/);
  assert.doesNotMatch(source, /window\.setInterval/);
});

test("booking detail polls only while active and never registers a raw interval", () => {
  const source = read("src/app/bookings/[id]/page.tsx");
  assert.match(source, /useVisibilityPolling\(/);
  assert.match(source, /isActiveBooking\(booking\.status\)/);
  assert.doesNotMatch(source, /window\.setInterval/);
});

test("mobile header exposes active state, scroll affordance and keyboard focus", () => {
  const source = read("src/components/site-chrome.tsx");
  assert.match(source, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(source, /aria-label=\{t\("nav\.primaryLabel"\)\}/);
  assert.match(source, /overflow-x-auto/);
  assert.match(source, /bg-gradient-to-l from-paper/);
  assert.match(source, /focus-visible:ring-2/);
  assert.match(source, /min-h-9/);
  assert.match(source, /isActiveNav\(pathname, link\.href\)/);
});

test("Playwright scratch artifacts are ignored", () => {
  const source = readFileSync(join(repoRoot, ".gitignore"), "utf8");
  assert.match(source, /^\.playwright-mcp\/$/m);
});
