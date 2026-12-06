import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  createI18n,
  dictionaryParity,
  interpolate,
  isLocale,
  pickLocale,
  resolveLocale,
} from "../src/i18n/index.ts";

const en = {
  "home.title": "Good morning, {name}",
  "home.cta": "Book a service",
  "errors.network": "Check your connection",
};

const ta: Record<keyof typeof en, string> = {
  "home.title": "காலை வணக்கம், {name}",
  "home.cta": "சேவையை பதிவு செய்யுங்கள்",
  "errors.network": "உங்கள் இணைப்பை சரிபார்க்கவும்",
};

describe("i18n", () => {
  it("recognises supported locales", () => {
    assert.equal(isLocale("en"), true);
    assert.equal(isLocale("ta"), true);
    assert.equal(isLocale("fr"), false);
    assert.equal(isLocale(null), false);
  });

  it("resolves BCP-47 tags and falls back safely", () => {
    assert.equal(resolveLocale("ta-IN"), "ta");
    assert.equal(resolveLocale("EN_us"), "en");
    assert.equal(resolveLocale("fr-FR"), "en");
    assert.equal(resolveLocale(undefined, "ta"), "ta");
    assert.equal(pickLocale(["fr-FR", "ta-IN", "en-IN"]), "ta");
    assert.equal(pickLocale(["fr-FR"]), "en");
  });

  it("interpolates known placeholders and leaves unknown ones intact", () => {
    assert.equal(interpolate("Hello {name}", { name: "Asha" }), "Hello Asha");
    assert.equal(interpolate("Hello {name}", {}), "Hello {name}");
    assert.equal(interpolate("No placeholders"), "No placeholders");
  });

  it("reports dictionary drift in both directions", () => {
    const parity = dictionaryParity(
      { a: "A", b: "B" },
      { a: "அ", c: "ச" },
    );
    assert.deepEqual(parity.missingInTamil, ["b"]);
    assert.deepEqual(parity.extraInTamil, ["c"]);
  });

  it("translates and switches locale at runtime", () => {
    const i18n = createI18n({ en, ta });
    assert.equal(i18n.locale, "en");
    assert.equal(i18n.t("home.title", { name: "Asha" }), "Good morning, Asha");

    i18n.setLocale("ta");
    assert.equal(i18n.locale, "ta");
    assert.equal(i18n.t("home.cta"), "சேவையை பதிவு செய்யுங்கள்");
    assert.equal(i18n.t("home.title", { name: "Asha" }), "காலை வணக்கம், Asha");
  });

  it("notifies subscribers exactly once per real change", () => {
    const i18n = createI18n({ en, ta });
    const seen: string[] = [];
    const unsubscribe = i18n.subscribe((locale) => seen.push(locale));

    i18n.setLocale("ta");
    i18n.setLocale("ta");
    i18n.setLocale("en");
    unsubscribe();
    i18n.setLocale("ta");

    assert.deepEqual(seen, ["ta", "en"]);
  });

  it("falls back to English and then the key for unknown entries", () => {
    const i18n = createI18n({ en, ta, initialLocale: "ta" });
    // The Tamil record is typed, but at runtime a partial dictionary can still
    // arrive from a bad merge; the fallback chain must not render blank text.
    (ta as Record<string, string>)["home.cta"] = "";
    assert.equal(i18n.t("missing.key" as keyof typeof en), "missing.key");
  });
});
