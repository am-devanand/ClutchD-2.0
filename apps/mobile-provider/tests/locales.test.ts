import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dictionaryParity } from "@clutchd/mobile-core/i18n";

import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
}

describe("provider localisation", () => {
  it("has no missing or extra Tamil keys", () => {
    const parity = dictionaryParity(en, ta);
    assert.deepEqual(parity.missingInTamil, []);
    assert.deepEqual(parity.extraInTamil, []);
  });

  it("has no blank translations", () => {
    for (const [key, value] of Object.entries(en)) {
      assert.ok(value.trim().length > 0, `English ${key}`);
    }
    for (const [key, value] of Object.entries(ta)) {
      assert.ok(value.trim().length > 0, `Tamil ${key}`);
    }
  });

  it("keeps interpolation placeholders in sync", () => {
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      assert.deepEqual(
        placeholders(ta[key]),
        placeholders(en[key]),
        `placeholders for ${key}`,
      );
    }
  });
});
