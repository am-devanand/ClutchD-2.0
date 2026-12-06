import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Localization from "expo-localization";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  createI18n,
  pickLocale,
  type Locale,
} from "@clutchd/mobile-core/i18n";

import { en, ta } from "../locales/index.ts";

const STORAGE_KEY = "clutchd.locale";

const i18n = createI18n({ en, ta, initialLocale: "en" });

export type Translate = (
  key: keyof typeof en & string,
  params?: Record<string, string | number>,
) => string;

interface I18nContextValue {
  locale: Locale;
  t: Translate;
  setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    pickLocale(Localization.getLocales().map((item) => item.languageTag)),
  );

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((stored) => {
        if (!active) return;
        if (stored === "en" || stored === "ta") {
          i18n.setLocale(stored);
          setLocaleState(stored);
        }
      })
      .catch(() => {
        // A missing locale preference is not fatal; the device locale stands.
      });
    return () => {
      active = false;
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    i18n.setLocale(next);
    setLocaleState(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {
      // The in-memory locale still changes for this session.
    });
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      t: (key, params) => i18n.t(key, params),
      setLocale,
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (!value) {
    throw new Error("useI18n must be used inside I18nProvider");
  }
  return value;
}
