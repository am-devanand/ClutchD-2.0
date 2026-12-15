import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as compactFixture from "./fixtures/razorpay-variant-compact.js";
import * as legacyFixture from "./fixtures/razorpay-variant-legacy.js";
import {
  RAZORPAY_STYLE_ATTR_HASHES,
  RAZORPAY_STYLE_HASHES,
  buildCheckoutCsp,
  buildCheckoutSecurityHeaders,
  createCspNonce,
  extractCspNonce,
  isCheckoutCspPath,
  isValidCspNonce,
} from "../src/lib/csp.ts";
import {
  RAZORPAY_STYLE_VARIANTS,
  classifyRazorpaySource,
  extractRazorpayInlineStyles,
  type RazorpaySourceInventory,
} from "../src/lib/razorpay-hashes.ts";

const NONCE = "dGhpcy1pcy1hLXRlc3Qtbm9uY2UtdmFsdWU";

function directive(csp: string, name: string): string {
  const match = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
  assert.ok(match, `missing ${name} directive`);
  return match;
}

test("every request nonce is unique and valid CSP syntax", () => {
  const values = new Set<string>();
  for (let index = 0; index < 2_000; index += 1) {
    const nonce = createCspNonce();
    assert.match(nonce, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(isValidCspNonce(nonce), true);
    values.add(nonce);
  }
  assert.equal(values.size, 2_000);
});

test("nonce generation rejects unsafe byte lengths", () => {
  for (const length of [0, 8, 15, 65, 1.5, Number.NaN]) {
    assert.throws(() => createCspNonce(length), RangeError);
  }
});

test("nonce validation only accepts base64/base64url-style values", () => {
  assert.equal(isValidCspNonce(NONCE), true);
  assert.equal(isValidCspNonce("abc+/="), false);
  assert.equal(isValidCspNonce("short"), false);
  assert.equal(isValidCspNonce("has a space in it"), false);
  assert.equal(isValidCspNonce(""), false);
});

test("only /pay and its children receive the checkout policy", () => {
  for (const path of ["/pay", "/pay/", "/pay/return", "/pay/return/", "/pay/x/y"]) {
    assert.equal(isCheckoutCspPath(path), true, path);
  }
  for (const path of ["/", "/payment", "/payroll", "/login", "/payments/pay"]) {
    assert.equal(isCheckoutCspPath(path), false, path);
  }
});

test("production scripts are nonce-only with no unsafe-inline or unsafe-eval", () => {
  const csp = buildCheckoutCsp({ nonce: NONCE, isDev: false });
  const script = directive(csp, "script-src");

  assert.match(script, new RegExp(`'nonce-${NONCE}'`));
  assert.match(script, /'strict-dynamic'/);
  assert.match(script, /https:\/\/checkout\.razorpay\.com/);
  assert.ok(!script.includes("'unsafe-inline'"), "script-src must not allow unsafe-inline");
  assert.ok(!script.includes("'unsafe-eval'"), "production must not allow unsafe-eval");
});

test("production styles are nonce/hash-only with no unsafe-inline", () => {
  const csp = buildCheckoutCsp({ nonce: NONCE, isDev: false });
  const style = directive(csp, "style-src");
  const styleAttr = directive(csp, "style-src-attr");

  assert.match(style, new RegExp(`'nonce-${NONCE}'`));
  for (const hash of RAZORPAY_STYLE_HASHES) {
    assert.ok(style.includes(`'${hash}'`), `style-src is missing ${hash}`);
  }
  assert.ok(!style.includes("'unsafe-inline'"), "style-src must not allow unsafe-inline");

  assert.match(styleAttr, /'unsafe-hashes'/);
  for (const hash of RAZORPAY_STYLE_ATTR_HASHES) {
    assert.ok(styleAttr.includes(`'${hash}'`), `style-src-attr is missing ${hash}`);
  }
  assert.ok(!styleAttr.includes("'unsafe-inline'"));

  // Both known Razorpay builds contribute. Legacy: two style blocks and two
  // possible assembled attributes; compact: two stylesheets and one attribute.
  assert.equal(RAZORPAY_STYLE_HASHES.length, 4);
  assert.equal(new Set(RAZORPAY_STYLE_HASHES).size, 4);
  assert.equal(RAZORPAY_STYLE_ATTR_HASHES.length, 3);
  assert.equal(new Set(RAZORPAY_STYLE_ATTR_HASHES).size, 3);
  for (const hash of [
    ...RAZORPAY_STYLE_HASHES,
    ...RAZORPAY_STYLE_ATTR_HASHES,
  ]) {
    assert.match(hash, /^sha256-[A-Za-z0-9+/]{43}=$/);
  }
});

/**
 * Every pinned hash must be re-derivable from a deterministic fixture. The
 * fixtures mirror the captured `checkout.js` literals, so a Razorpay rotation
 * that changes, adds or removes inline CSS fails here and forces review.
 */
interface Fixture {
  readonly id: string;
  readonly fileName: string;
  /** Stylesheet literals the static scan should find. */
  readonly stylesheets: readonly string[];
  /** Style-attribute literals or fragments the static scan should find. */
  readonly styleAttributes: readonly string[];
  /** Injected stylesheet text, i.e. what `style-src` hashes. */
  readonly cspStyles: readonly string[];
  /** Actual style-attribute values, i.e. what `style-src-attr` hashes. */
  readonly cspAttributes: readonly string[];
}

const unwrap = (value: string) =>
  value.replace(/^<style>/, "").replace(/<\/style>$/, "");

const FIXTURES: readonly Fixture[] = [
  {
    id: "legacy-138k",
    fileName: "razorpay-variant-legacy.js",
    stylesheets: [unwrap(legacyFixture.styleBlock), legacyFixture.keyframes],
    // The loader attribute is assembled as base + one branch at runtime.
    styleAttributes: [
      legacyFixture.styleAttributeBase,
      legacyFixture.styleAttributeWithParent,
      legacyFixture.styleAttributeStandalone,
    ],
    cspStyles: [unwrap(legacyFixture.styleBlock), legacyFixture.keyframes],
    cspAttributes: [
      legacyFixture.styleAttributeBase + legacyFixture.styleAttributeWithParent,
      legacyFixture.styleAttributeBase + legacyFixture.styleAttributeStandalone,
    ],
  },
  {
    id: "compact-64k",
    fileName: "razorpay-variant-compact.js",
    stylesheets: [
      unwrap(compactFixture.styleBlock),
      compactFixture.mobileStylesheet,
    ],
    styleAttributes: [compactFixture.styleAttribute],
    cspStyles: [
      unwrap(compactFixture.styleBlock),
      compactFixture.mobileStylesheet,
    ],
    cspAttributes: [compactFixture.styleAttribute],
  },
];

const sha256 = (value: string) =>
  "sha256-" + createHash("sha256").update(value).digest("base64");

const uniqueHashes = (values: readonly string[]): string[] => [
  ...new Set(values.map(sha256)),
];

const inventoryOf = (fixture: Fixture): RazorpaySourceInventory => ({
  stylesheetHashes: uniqueHashes(fixture.stylesheets),
  styleAttributeHashes: uniqueHashes(fixture.styleAttributes),
});

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

test("the pinned variants exactly match their Razorpay fixtures", () => {
  assert.deepEqual(
    RAZORPAY_STYLE_VARIANTS.map((variant) => variant.id),
    FIXTURES.map((fixture) => fixture.id),
  );

  for (const fixture of FIXTURES) {
    const variant = RAZORPAY_STYLE_VARIANTS.find(
      (candidate) => candidate.id === fixture.id,
    );
    assert.ok(variant, `missing pinned variant ${fixture.id}`);

    assert.deepEqual(
      sorted(variant.styleHashes),
      sorted(uniqueHashes(fixture.cspStyles)),
      `${fixture.id} style-src hashes drifted`,
    );
    assert.deepEqual(
      sorted(variant.styleAttrHashes),
      sorted(uniqueHashes(fixture.cspAttributes)),
      `${fixture.id} style-src-attr hashes drifted`,
    );

    const inventory = inventoryOf(fixture);
    assert.deepEqual(
      sorted(variant.sourceInventory.stylesheetHashes),
      sorted(inventory.stylesheetHashes),
      `${fixture.id} stylesheet inventory drifted`,
    );
    assert.deepEqual(
      sorted(variant.sourceInventory.styleAttributeHashes),
      sorted(inventory.styleAttributeHashes),
      `${fixture.id} attribute inventory drifted`,
    );
  }
});

test("the exact pinned SHA-256 values are stable", () => {
  const legacy = FIXTURES[0];
  const compact = FIXTURES[1];
  assert.ok(legacy && compact);

  assert.deepEqual(uniqueHashes(legacy.cspStyles), [
    "sha256-VYoJM+B5VwF3YDs5YIEt5XASBqk8M2apkiuz5wugOu4=",
    "sha256-x8KwkBlDnBKg2FKvRD2OrmWxJgLZcjB8E1HEMQTqnCs=",
  ]);
  assert.deepEqual(uniqueHashes(legacy.cspAttributes), [
    "sha256-LdIiURvP5KMm+boXf21V74FukGw7NgIfYkERufiUf/o=",
    "sha256-tEXNQkd5RrIKhAYB1m/jFU8bAqegWBQABEexcRWUr9Q=",
  ]);
  assert.deepEqual(uniqueHashes(legacy.styleAttributes), [
    "sha256-/1RzQeRcRf63a79SAFFw8Q69YB4Xz9gVociaP3apyUY=",
    "sha256-jRraigl2zozsCpqqlCQP7NbkjW5k2Wwps9SiLXZm5MY=",
    "sha256-bukcLm2BW0ZFRZCu/VZYEOsL/89jhNNqZfHhYGbyZQY=",
  ]);

  assert.deepEqual(uniqueHashes(compact.cspStyles), [
    "sha256-twhjKut0sH54Pd9MJk5NfNRG9SjsPfvZZkpOZsN4xDo=",
    "sha256-uwlsmC2WxhxSYoxS/W674aQ8F8LErSiDr3K7dxk8Tqs=",
  ]);
  assert.deepEqual(uniqueHashes(compact.cspAttributes), [
    "sha256-cDLk6csQpb6vNIEensePP/KedHSBHUxvCtsD+k0VTQ4=",
  ]);
});

test("extraction inventories every inline CSS literal in the fixtures", () => {
  const fixturesDir = fileURLToPath(new URL("./fixtures", import.meta.url));

  for (const fixture of FIXTURES) {
    const source = readFileSync(join(fixturesDir, fixture.fileName), "utf8");
    const extracted = extractRazorpayInlineStyles(source);
    const inventory = inventoryOf(fixture);

    assert.deepEqual(
      sorted(extracted.stylesheets.map(sha256)),
      sorted(inventory.stylesheetHashes),
      `${fixture.id}: stylesheet inventory`,
    );
    assert.deepEqual(
      sorted(extracted.styleAttributes.map(sha256)),
      sorted(inventory.styleAttributeHashes),
      `${fixture.id}: attribute inventory`,
    );

    assert.equal(
      classifyRazorpaySource({
        stylesheetHashes: extracted.stylesheets.map(sha256),
        styleAttributeHashes: extracted.styleAttributes.map(sha256),
      }).status,
      "known",
      fixture.id,
    );
  }
});

test("an extra style attribute cannot hide behind known strings", () => {
  const fixturesDir = fileURLToPath(new URL("./fixtures", import.meta.url));
  const source = readFileSync(
    join(fixturesDir, "razorpay-variant-unexpected.js"),
    "utf8",
  );
  const extracted = extractRazorpayInlineStyles(source);

  // Every known compact string survives; only the new attribute is extra.
  assert.equal(extracted.stylesheets.length, 2);
  assert.equal(extracted.styleAttributes.length, 2);

  const stylesheetHashes = extracted.stylesheets.map(sha256);
  const styleAttributeHashes = extracted.styleAttributes.map(sha256);
  const extra = sha256("background:red;color:blue;");
  assert.ok(
    styleAttributeHashes.includes(extra),
    "extra attribute was not extracted",
  );

  assert.equal(
    classifyRazorpaySource({ stylesheetHashes, styleAttributeHashes }).status,
    "unexpected",
  );
});

test("an extra stylesheet cannot hide behind known strings", () => {
  const injected = [
    legacyFixture.styleBlock,
    `"${legacyFixture.keyframes}"`,
    `"${legacyFixture.styleAttributeBase}"`,
    `"${legacyFixture.styleAttributeWithParent}"`,
    `"${legacyFixture.styleAttributeStandalone}"`,
    'style.textContent = "body{background:url(evil)}";',
  ].join("\n");
  const extracted = extractRazorpayInlineStyles(injected);

  assert.equal(extracted.stylesheets.length, 3);
  assert.equal(extracted.styleAttributes.length, 3);

  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: extracted.stylesheets.map(sha256),
      styleAttributeHashes: extracted.styleAttributes.map(sha256),
    }).status,
    "unexpected",
  );
});

test("classification rejects extra, missing, partial, stale and mixed sets", () => {
  const [legacy, compact] = RAZORPAY_STYLE_VARIANTS;
  assert.ok(legacy && compact);

  const legacyInventory = legacy.sourceInventory;
  const compactInventory = compact.sourceInventory;

  assert.equal(classifyRazorpaySource(legacyInventory).status, "known");
  assert.equal(classifyRazorpaySource(compactInventory).status, "known");

  assert.equal(
    classifyRazorpaySource({ stylesheetHashes: [], styleAttributeHashes: [] })
      .status,
    "empty",
  );

  // Extra.
  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: [
        ...legacyInventory.stylesheetHashes,
        sha256("body{color:red}"),
      ],
      styleAttributeHashes: legacyInventory.styleAttributeHashes,
    }).status,
    "unexpected",
  );

  // Missing.
  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: legacyInventory.stylesheetHashes.slice(1),
      styleAttributeHashes: legacyInventory.styleAttributeHashes,
    }).status,
    "unexpected",
  );

  // Partial attribute set.
  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: legacyInventory.stylesheetHashes,
      styleAttributeHashes: legacyInventory.styleAttributeHashes.slice(0, 1),
    }).status,
    "unexpected",
  );

  // Stale: correct styles with another variant's attribute set.
  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: legacyInventory.stylesheetHashes,
      styleAttributeHashes: compactInventory.styleAttributeHashes,
    }).status,
    "unexpected",
  );

  // Mixed: both variants' hashes together.
  assert.equal(
    classifyRazorpaySource({
      stylesheetHashes: [
        ...legacyInventory.stylesheetHashes,
        ...compactInventory.stylesheetHashes,
      ],
      styleAttributeHashes: legacyInventory.styleAttributeHashes,
    }).status,
    "unexpected",
  );
});

test("the policy keeps every required Razorpay host and no wildcard", () => {
  const csp = buildCheckoutCsp({
    nonce: NONCE,
    isDev: false,
    apiUrl: "https://api.clutchd.test/v1",
  });

  for (const source of [
    "https://checkout.razorpay.com",
    "https://api.razorpay.com",
    "https://lumberjack.razorpay.com",
    "https://lumberjack-cx.razorpay.com",
    "https://cdn.razorpay.com",
    "https://api.clutchd.test",
  ]) {
    assert.ok(csp.includes(source), `missing source ${source}`);
  }

  assert.ok(!csp.includes("*"), "no wildcard is allowed");
  assert.match(directive(csp, "default-src"), /'self'/);
  assert.match(directive(csp, "base-uri"), /'none'/);
  assert.match(directive(csp, "object-src"), /'none'/);
  assert.match(directive(csp, "frame-ancestors"), /'none'/);
  assert.match(directive(csp, "frame-src"), /api\.razorpay\.com/);
  assert.match(directive(csp, "form-action"), /checkout\.razorpay\.com/);
});

test("an invalid nonce is refused instead of producing a weak policy", () => {
  for (const nonce of ["", "short", "contains a space", "a".repeat(12)]) {
    assert.throws(
      () => buildCheckoutCsp({ nonce, isDev: false }),
      /invalid nonce/,
    );
  }
});

test("development adds only the debugger allowances the dev overlay needs", () => {
  const csp = buildCheckoutCsp({ nonce: NONCE, isDev: true });
  assert.ok(directive(csp, "script-src").includes("'unsafe-eval'"));
  assert.ok(directive(csp, "script-src").includes("'strict-dynamic'"));
  // Dev only: the Next.js overlay injects inline styles without a nonce.
  assert.ok(directive(csp, "style-src").includes("'unsafe-inline'"));
  assert.ok(!csp.includes("style-src-attr"));
});

test("a fresh policy carries exactly the nonce it was built with", () => {
  const first = buildCheckoutCsp({ nonce: createCspNonce(), isDev: false });
  const second = buildCheckoutCsp({ nonce: createCspNonce(), isDev: false });
  assert.notEqual(extractCspNonce(first), extractCspNonce(second));
  assert.equal(extractCspNonce(first), extractCspNonce(first));
  assert.match(extractCspNonce(first) ?? "", /^[A-Za-z0-9_-]{40,}$/);
});

test("the carrier document is never cacheable", () => {
  const headers = buildCheckoutSecurityHeaders("default-src 'none'");
  assert.equal(headers["Content-Security-Policy"], "default-src 'none'");
  assert.match(headers["Cache-Control"], /no-store/);
  assert.equal(headers.Pragma, "no-cache");
  assert.equal(headers.Expires, "0");
});
