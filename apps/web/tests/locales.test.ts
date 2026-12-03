import assert from "node:assert/strict";
import test from "node:test";
import { en } from "../src/locales/en.ts";
import { ta } from "../src/locales/ta.ts";

test("the Tamil dictionary mirrors every English key", () => {
  const englishKeys = Object.keys(en).sort();
  const tamilKeys = Object.keys(ta).sort();
  assert.deepEqual(tamilKeys, englishKeys);
});

test("no translation is left blank", () => {
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value.trim().length > 0, `English key ${key} is empty`);
  }
  for (const [key, value] of Object.entries(ta)) {
    assert.ok(value.trim().length > 0, `Tamil key ${key} is empty`);
  }
});

test("interpolation placeholders match between languages", () => {
  const placeholders = (value: string) =>
    [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

  for (const key of Object.keys(en) as Array<keyof typeof en>) {
    assert.deepEqual(
      placeholders(ta[key]),
      placeholders(en[key]),
      `Placeholder mismatch for ${key}`,
    );
  }
});
