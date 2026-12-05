/**
 * Customer navigation model.
 *
 * Framework-free so the tab list, ordering and active-route rules can be unit
 * tested directly. `components/app/app-nav.tsx` only maps these entries to
 * icons and markup.
 */

import type { TranslationKey } from "@/locales/en";
import { isActiveNav } from "./navigation.ts";

export type AppNavIcon = "home" | "service" | "schedule" | "vehicles" | "history";

export interface AppNavItem {
  key: string;
  href: string;
  labelKey: TranslationKey;
  icon: AppNavIcon;
  /** Extra paths that should light this tab up (e.g. `/book` → Service). */
  matches?: string[];
}

/**
 * Exactly five primary tabs, in the order the product specification requires.
 * The Parts Store is deliberately absent: it lives inside PRO.
 */
export const APP_NAV_ITEMS: readonly AppNavItem[] = [
  { key: "home", href: "/dashboard", labelKey: "app.nav.home", icon: "home" },
  {
    key: "service",
    href: "/service",
    labelKey: "app.nav.service",
    icon: "service",
    matches: ["/book", "/providers"],
  },
  {
    key: "schedule",
    href: "/schedule",
    labelKey: "app.nav.schedule",
    icon: "schedule",
    matches: ["/bookings"],
  },
  {
    key: "vehicles",
    href: "/vehicles",
    labelKey: "app.nav.vehicles",
    icon: "vehicles",
    matches: ["/garage"],
  },
  { key: "history", href: "/history", labelKey: "app.nav.history", icon: "history" },
] as const;

/** True when the current route belongs to this tab, including nested routes. */
export function isAppNavActive(
  pathname: string,
  item: Pick<AppNavItem, "href" | "matches">,
): boolean {
  if (isActiveNav(pathname, item.href)) return true;
  return (item.matches ?? []).some((path) => isActiveNav(pathname, path));
}

/**
 * Greeting buckets for the home header. Pure so the boundaries are testable.
 */
export function greetingKey(
  hour: number,
): TranslationKey {
  if (hour >= 5 && hour < 12) return "home.app.greeting.morning";
  if (hour >= 12 && hour < 17) return "home.app.greeting.afternoon";
  if (hour >= 17 && hour < 22) return "home.app.greeting.evening";
  return "home.app.greeting.night";
}
