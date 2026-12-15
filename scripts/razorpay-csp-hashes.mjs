#!/usr/bin/env node
/**
 * Verifies the inline CSS in a Razorpay `checkout.js` against the variants
 * pinned in `apps/web/src/lib/razorpay-hashes.ts`.
 *
 * Usage:
 *   curl -sS https://checkout.razorpay.com/v1/checkout.js -o ~/rzp.js
 *   node scripts/razorpay-csp-hashes.mjs ~/rzp.js
 *
 * With no path it fetches the live file. Exit status:
 *   0 — the complete extracted inventory matches exactly one pinned variant
 *   1 — nothing was extracted, or the inventory is extra/missing/partial/mixed
 *
 * Verification is inventory-based, not pattern-based: every inline stylesheet
 * literal and every CSS declaration-list literal is extracted and compared as a
 * complete set. An additional style block or attribute therefore fails even when
 * every previously known string is still present.
 *
 * An unexpected variant is a review trigger, not an automatic update: capture
 * the exact strings in `apps/web/tests/fixtures/` and add the new variant to
 * `razorpay-hashes.ts` deliberately. Do not replace this with `'unsafe-inline'`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  RAZORPAY_STYLE_VARIANTS,
  classifyRazorpaySource,
  extractRazorpayInlineStyles,
} from "../apps/web/src/lib/razorpay-hashes.ts";

const url = "https://checkout.razorpay.com/v1/checkout.js";

function sha256(value) {
  return "sha256-" + createHash("sha256").update(value).digest("base64");
}

function unique(values) {
  return [...new Set(values)];
}

async function readSource(path) {
  if (path) return readFileSync(path, "utf8");
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Razorpay returned HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

function report(stylesheetHashes, styleAttributeHashes) {
  const match = classifyRazorpaySource({
    stylesheetHashes,
    styleAttributeHashes,
  });

  console.log("\n// extracted stylesheet hashes:");
  for (const hash of stylesheetHashes) console.log(`  "${hash}",`);

  console.log("\n// extracted style-attribute hashes:");
  for (const hash of styleAttributeHashes) console.log(`  "${hash}",`);

  if (match.status === "known") {
    console.log(
      `\n✓ Matches pinned variant "${match.variant.id}" — ${match.variant.description}`,
    );
    console.log("\n// style-src hashes the policy must carry:");
    for (const hash of match.variant.styleHashes) console.log(`  "${hash}",`);
    console.log("\n// style-src-attr hashes the policy must carry:");
    for (const hash of match.variant.styleAttrHashes) console.log(`  "${hash}",`);
    return 0;
  }

  if (match.status === "empty") {
    console.error(
      "\n✗ No inline CSS was extracted. The script layout changed; capture the new strings before updating the policy.",
    );
    return 1;
  }

  console.error(
    "\n✗ Unexpected Razorpay inventory: the complete extracted set does not match any pinned variant.",
  );
  console.error(
    "  This fails on extra, missing, partial, stale and mixed sets alike.",
  );
  console.error("  Pinned source inventories:");
  for (const variant of RAZORPAY_STYLE_VARIANTS) {
    console.error(
      `    - ${variant.id}: stylesheets=${variant.sourceInventory.stylesheetHashes.join(", ")} attrs=${variant.sourceInventory.styleAttributeHashes.join(", ")}`,
    );
  }
  console.error(
    "  Add a fixture for the captured strings and pin the new variant deliberately. Never widen the CSP automatically.",
  );
  return 1;
}

async function main() {
  const source = process.argv[2];
  const text = await readSource(source);
  const extracted = extractRazorpayInlineStyles(text);

  const stylesheetHashes = unique(extracted.stylesheets.map(sha256));
  const styleAttributeHashes = unique(extracted.styleAttributes.map(sha256));

  console.log(`// Source: ${source ?? url}`);
  console.log(
    `// Extracted: ${extracted.stylesheets.length} stylesheet literal(s), ${extracted.styleAttributes.length} style-attribute literal(s)`,
  );

  process.exitCode = report(stylesheetHashes, styleAttributeHashes);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
