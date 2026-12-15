/**
 * Razorpay Standard Checkout inline-style inventory.
 *
 * The hosted checkout runs third-party code in our document. It injects inline
 * `<style>` elements and `style` attributes that we cannot nonce, so their
 * exact text is allow-listed by SHA-256 instead. Razorpay serves more than one
 * build of `checkout.js` (the inline CSS differs per variant), so every known
 * variant contributes its hashes to the policy.
 *
 * Verification is inventory-based: `extractRazorpayInlineStyles` scans a
 * `checkout.js` for every inline stylesheet literal and every CSS
 * declaration-list literal, not just the strings we already know about. The
 * full extracted hash set is then compared against the pinned variant, so an
 * *additional* style block or attribute cannot hide behind the known strings.
 *
 * Known limitation: static scanning covers literals and `<style>` blocks. It
 * cannot follow arbitrary runtime string assembly or CSSOM writes
 * (`element.style.x = …`, which CSP does not govern). Where a build assembles
 * an attribute from fragments (the legacy loader does), the fragments are part
 * of the verification inventory and the possible final values are pinned
 * deliberately from the observed concatenation.
 *
 * Blocking an unknown style is not payment-breaking: the modal still works via
 * the CSSOM. What is lost is the injected overlay/mobile-layout CSS, which is
 * why the hashes are refreshed rather than replaced with `'unsafe-inline'`.
 */

export interface RazorpayHashVariant {
  readonly id: string;
  readonly description: string;
  /** Hashes of the inline stylesheet text this build injects (`style-src`). */
  readonly styleHashes: readonly string[];
  /** Hashes of the actual style-attribute values (`style-src-attr`). */
  readonly styleAttrHashes: readonly string[];
  /**
   * Complete static inventory a scan must find in the build. For direct
   * literals this equals the injected text; for a runtime-assembled attribute
   * it lists the literal fragments instead of the assembled value.
   */
  readonly sourceInventory: RazorpaySourceInventory;
}

export interface RazorpaySourceInventory {
  /** Every inline stylesheet literal / `<style>` text in the build. */
  readonly stylesheetHashes: readonly string[];
  /** Every CSS declaration-list literal in the build. */
  readonly styleAttributeHashes: readonly string[];
}

/**
 * Pinned variants. Each hash was derived from a real captured `checkout.js` and
 * is asserted against `apps/web/tests/fixtures/razorpay-variant-*.js`.
 *
 * Regenerate after a Razorpay rotation:
 *
 *   curl -sS https://checkout.razorpay.com/v1/checkout.js -o ~/rzp.js
 *   node scripts/razorpay-csp-hashes.mjs ~/rzp.js
 *
 * If the script reports an unexpected variant, capture the exact strings in a
 * new fixture and add the hashes here in the same change. The policy is never
 * widened automatically.
 */
export const RAZORPAY_STYLE_VARIANTS: readonly RazorpayHashVariant[] = [
  {
    id: "legacy-138k",
    description:
      "Legacy checkout.js (~138 KB): a 751-byte overlay block, a separate 116-byte keyframes block, and a loader attribute assembled from a 233-byte base plus one of two branches.",
    styleHashes: [
      // `.razorpay-container` iframe / mobile-layout block.
      "sha256-VYoJM+B5VwF3YDs5YIEt5XASBqk8M2apkiuz5wugOu4=",
      // Standalone `@keyframes rzp-rot` spinner stylesheet.
      "sha256-x8KwkBlDnBKg2FKvRD2OrmWxJgLZcjB8E1HEMQTqnCs=",
    ],
    styleAttrHashes: [
      // base + "margin: 100px auto -150px; …" (parent provided, 333 bytes).
      "sha256-LdIiURvP5KMm+boXf21V74FukGw7NgIfYkERufiUf/o=",
      // base + "position:absolute;left:50%;top:50%;" (no parent, 268 bytes).
      "sha256-tEXNQkd5RrIKhAYB1m/jFU8bAqegWBQABEexcRWUr9Q=",
    ],
    sourceInventory: {
      stylesheetHashes: [
        "sha256-VYoJM+B5VwF3YDs5YIEt5XASBqk8M2apkiuz5wugOu4=",
        "sha256-x8KwkBlDnBKg2FKvRD2OrmWxJgLZcjB8E1HEMQTqnCs=",
      ],
      styleAttributeHashes: [
        // base (233 bytes)
        "sha256-/1RzQeRcRf63a79SAFFw8Q69YB4Xz9gVociaP3apyUY=",
        // "margin: 100px auto -150px; …" branch (100 bytes)
        "sha256-jRraigl2zozsCpqqlCQP7NbkjW5k2Wwps9SiLXZm5MY=",
        // "position:absolute;left:50%;top:50%;" branch (35 bytes)
        "sha256-bukcLm2BW0ZFRZCu/VZYEOsL/89jhNNqZfHhYGbyZQY=",
      ],
    },
  },
  {
    id: "compact-64k",
    description:
      "Compact checkout.js (~64 KB): a 101-byte overlay block, a separate 555-byte mobile-layout stylesheet injected via textContent, and a 214-byte loader attribute.",
    styleHashes: [
      // `<style>` inserted via innerHTML.
      "sha256-twhjKut0sH54Pd9MJk5NfNRG9SjsPfvZZkpOZsN4xDo=",
      // `.razorpay-checkout-frame…` stylesheet appended via textContent.
      "sha256-uwlsmC2WxhxSYoxS/W674aQ8F8LErSiDr3K7dxk8Tqs=",
    ],
    styleAttrHashes: [
      // Loader element style attribute (214 bytes).
      "sha256-cDLk6csQpb6vNIEensePP/KedHSBHUxvCtsD+k0VTQ4=",
    ],
    sourceInventory: {
      stylesheetHashes: [
        "sha256-twhjKut0sH54Pd9MJk5NfNRG9SjsPfvZZkpOZsN4xDo=",
        "sha256-uwlsmC2WxhxSYoxS/W674aQ8F8LErSiDr3K7dxk8Tqs=",
      ],
      styleAttributeHashes: [
        "sha256-cDLk6csQpb6vNIEensePP/KedHSBHUxvCtsD+k0VTQ4=",
      ],
    },
  },
];

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** Every style hash the production policy must allow. */
export const RAZORPAY_STYLE_HASHES: readonly string[] = unique(
  RAZORPAY_STYLE_VARIANTS.flatMap((variant) => variant.styleHashes),
);

/** Every style-attribute hash the production policy must allow. */
export const RAZORPAY_STYLE_ATTR_HASHES: readonly string[] = unique(
  RAZORPAY_STYLE_VARIANTS.flatMap((variant) => variant.styleAttrHashes),
);

export interface RazorpayInlineStyles {
  /** Inline `<style>` text and standalone stylesheet literals. */
  stylesheets: string[];
  /** CSS declaration-list literals (style attribute values or fragments). */
  styleAttributes: string[];
}

const STRING_LITERAL =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const STYLE_ELEMENT = /^<style>([\s\S]*)<\/style>$/i;
const HAS_RULE = /\{[\s\S]*\}/;
const HAS_DECLARATION = /[-a-zA-Z]+\s*:\s*[^;{}]+[;}]/;
const DECLARATION_LIST = /(?:^|;)\s*-?[a-zA-Z]+\s*:\s*[^;{}]+;/;

/**
 * Decode a JavaScript string literal the same way the runtime would. Only the
 * escapes legal in JS string/template literals are handled; CSS escapes such as
 * `\2014` remain literal characters in source and are decoded by the browser.
 */
function decodeLiteral(raw: string): string {
  const body = raw.slice(1, -1);
  return body.replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r?\n)|(.))/gs,
    (_match, codePoint, unicode, hex, lineContinuation, escaped) => {
      if (codePoint) return String.fromCodePoint(Number.parseInt(codePoint, 16));
      if (unicode) return String.fromCharCode(Number.parseInt(unicode, 16));
      if (hex) return String.fromCharCode(Number.parseInt(hex, 16));
      if (lineContinuation) return "";
      switch (escaped) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "v":
          return "\v";
        case "0":
          return "\0";
        default:
          return escaped;
      }
    },
  );
}

function looksLikeStylesheet(value: string): boolean {
  return HAS_RULE.test(value) && HAS_DECLARATION.test(value);
}

function looksLikeDeclarationList(value: string): boolean {
  return !HAS_RULE.test(value) && DECLARATION_LIST.test(value);
}

/**
 * Extract every inline-CSS candidate from a `checkout.js` source.
 *
 * This deliberately over-approximates instead of matching only known strings:
 * any string literal that is a stylesheet or a CSS declaration list is
 * inventoried. A new literal therefore changes the hash set and fails
 * classification, even when all previously known strings are still present.
 * False positives fail closed (a human reviews), never open.
 */
export function extractRazorpayInlineStyles(
  source: string,
): RazorpayInlineStyles {
  const stylesheets = new Set<string>();
  const styleAttributes = new Set<string>();

  for (const match of source.matchAll(STRING_LITERAL)) {
    const value = decodeLiteral(match[0]);

    const styleElement = STYLE_ELEMENT.exec(value);
    if (styleElement) {
      // An HTML `<style>` literal: the browser hashes the inner text.
      stylesheets.add(styleElement[1] ?? "");
      continue;
    }

    if (looksLikeStylesheet(value)) {
      stylesheets.add(value);
    } else if (looksLikeDeclarationList(value)) {
      styleAttributes.add(value);
    }
  }

  // Also catch `<style>` blocks that are not inside a single literal.
  for (const match of source.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    stylesheets.add(match[1] ?? "");
  }

  return {
    stylesheets: [...stylesheets],
    styleAttributes: [...styleAttributes],
  };
}

export type RazorpayVariantMatch =
  | { status: "known"; variant: RazorpayHashVariant }
  | {
      status: "unexpected";
      stylesheetHashes: string[];
      styleAttributeHashes: string[];
    }
  | { status: "empty" };

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const expected = new Set(right);
  return left.every((value) => expected.has(value));
}

/**
 * Classify a complete extracted inventory against the pinned variants. Extra,
 * missing, partial, stale or mixed hash sets are all "unexpected": verification
 * requires an exact match, never a superset.
 */
export function classifyRazorpaySource(
  input: RazorpaySourceInventory,
): RazorpayVariantMatch {
  if (
    input.stylesheetHashes.length === 0 &&
    input.styleAttributeHashes.length === 0
  ) {
    return { status: "empty" };
  }

  for (const variant of RAZORPAY_STYLE_VARIANTS) {
    if (
      sameSet(input.stylesheetHashes, variant.sourceInventory.stylesheetHashes) &&
      sameSet(
        input.styleAttributeHashes,
        variant.sourceInventory.styleAttributeHashes,
      )
    ) {
      return { status: "known", variant };
    }
  }

  return {
    status: "unexpected",
    stylesheetHashes: [...input.stylesheetHashes],
    styleAttributeHashes: [...input.styleAttributeHashes],
  };
}
