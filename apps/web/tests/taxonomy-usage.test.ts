/**
 * Regression guards for the canonical taxonomy rollout.
 *
 * These are source-level checks because the machine ids must never reach a
 * Tamil screen through `humanise()`. Rendering is covered separately by the
 * Playwright screenshots recorded in the remediation checkpoint.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const appRoot = join(webRoot, "src", "app");

const read = (path: string) => readFileSync(path, "utf8");

function walkPages(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return walkPages(path);
    return entry === "page.tsx" ? [path] : [];
  });
}

const pages = walkPages(appRoot);

const humaniseCalls = (source: string) =>
  source.match(/\bhumanise\s*\(/g)?.length ?? 0;

test("no application page renders raw enum ids through humanise()", () => {
  for (const page of pages) {
    assert.equal(
      humaniseCalls(read(page)),
      0,
      `${page} still calls humanise(); use a canonical taxonomy label`,
    );
  }
});

test("every StatusBadge on an application page has an explicit label", () => {
  for (const page of pages) {
    const source = read(page);
    const badges = source.match(/<StatusBadge\b[^>]*>/gs) ?? [];
    for (const badge of badges) {
      assert.match(
        badge,
        /label=\{/,
        `${page} has a StatusBadge without a localised label: ${badge}`,
      );
    }
  }
});

test("garage page consumes the canonical fuel and transmission lists", () => {
  const source = read(join(appRoot, "garage", "page.tsx"));
  assert.doesNotMatch(source, /const\s+FUELS\s*=/);
  assert.doesNotMatch(source, /const\s+TRANSMISSIONS\s*=/);
  assert.match(source, /\bfuelTypes\b/);
  assert.match(source, /\btransmissions\b/);
});

test("provider page does not hardcode the KYC document type list", () => {
  const source = read(join(appRoot, "provider", "page.tsx"));
  assert.doesNotMatch(source, /\["aadhaar",\s*"driving_licence"/);
  assert.match(source, /\bkycDocumentTypes\b/);
});
