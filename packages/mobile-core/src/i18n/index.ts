/**
 * Locale infrastructure shared by both apps.
 *
 * English is the source dictionary. Tamil is typed against the English keys,
 * so a missing or misspelt key fails typecheck instead of silently rendering
 * English at runtime. `dictionaryParity` is used by tests to catch drift in
 * files that are merged from different branches.
 */

export const locales = ["en", "ta"] as const;
export type Locale = (typeof locales)[number];
export type Dictionary = Record<string, string>;

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "ta";
}

/** Maps a BCP-47 tag such as `ta-IN` to a supported locale. */
export function resolveLocale(
  value: string | null | undefined,
  fallback: Locale = "en",
): Locale {
  if (!value) return fallback;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(primary) ? primary : fallback;
}

/** Picks the first supported locale from the device's ordered tag list. */
export function pickLocale(
  tags: readonly (string | null | undefined)[],
  fallback: Locale = "en",
): Locale {
  for (const tag of tags) {
    if (!tag) continue;
    const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isLocale(primary)) return primary;
  }
  return fallback;
}

/** Replaces `{name}` placeholders. Unknown placeholders are left intact. */
export function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export interface DictionaryParity {
  missingInTamil: string[];
  extraInTamil: string[];
}

export function dictionaryParity(
  english: Dictionary,
  tamil: Dictionary,
): DictionaryParity {
  const missingInTamil = Object.keys(english).filter((key) => !(key in tamil));
  const extraInTamil = Object.keys(tamil).filter((key) => !(key in english));
  return { missingInTamil, extraInTamil };
}

export interface I18n<T extends Dictionary> {
  readonly locale: Locale;
  t(key: keyof T & string, params?: Record<string, string | number>): string;
  setLocale(locale: Locale): void;
  subscribe(listener: (locale: Locale) => void): () => void;
}

export interface CreateI18nOptions<T extends Dictionary> {
  en: T;
  ta: Record<keyof T, string>;
  initialLocale?: Locale;
}

export function createI18n<T extends Dictionary>(
  options: CreateI18nOptions<T>,
): I18n<T> {
  let locale: Locale = options.initialLocale ?? "en";
  const listeners = new Set<(locale: Locale) => void>();

  const translate = (
    key: keyof T & string,
    params?: Record<string, string | number>,
  ): string => {
    const dictionary = locale === "ta" ? options.ta : options.en;
    const template =
      (dictionary as Dictionary)[key] ??
      (options.en as Dictionary)[key] ??
      key;
    return interpolate(template, params);
  };

  return {
    get locale() {
      return locale;
    },
    t: translate,
    setLocale(next: Locale) {
      if (next === locale) return;
      locale = next;
      for (const listener of listeners) listener(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
