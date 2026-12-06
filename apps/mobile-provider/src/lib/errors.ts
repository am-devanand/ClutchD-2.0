import type { MobileApiError } from "@clutchd/mobile-core/api";

import { en, type ProviderDictionary } from "../locales/en.ts";

export type MessageKey = keyof ProviderDictionary & string;

/**
 * Maps a machine error code to a dictionary key. Unknown codes fall back to a
 * generic message; the raw server message is never rendered.
 */
export function messageKeyFor(
  error: MobileApiError | null | undefined,
): MessageKey {
  if (!error) return "errors.generic";
  const candidate = `errors.${error.code}`;
  return (candidate in en ? candidate : "errors.generic") as MessageKey;
}

export function describeError(
  error: MobileApiError | null | undefined,
  translate: (key: MessageKey) => string,
): string {
  return translate(messageKeyFor(error));
}
