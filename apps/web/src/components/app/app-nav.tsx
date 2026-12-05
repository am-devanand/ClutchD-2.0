"use client";

/**
 * The customer app's floating bottom navigation.
 *
 * Five primary tabs plus a separate circular PRO control, exactly as specified.
 * The Parts Store lives inside PRO — it is deliberately not a sixth tab.
 *
 * Accessibility notes:
 *  - a real `<nav>` with a localised accessible name,
 *  - `aria-current="page"` on the active tab, which also drives the visual state,
 *  - 44px minimum touch targets and a visible focus ring,
 *  - labels hide below 360px of *content* space rather than truncating.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { APP_NAV_ITEMS, isAppNavActive, type AppNavIcon } from "@/lib/app-nav";
import {
  CalendarIcon,
  HistoryIcon,
  HomeIcon,
  SparkIcon,
  WrenchIcon,
  CarIcon,
} from "@/components/icons";

const NAV_ICONS: Record<AppNavIcon, (props: { className?: string }) => React.ReactElement> = {
  home: HomeIcon,
  service: WrenchIcon,
  schedule: CalendarIcon,
  vehicles: CarIcon,
  history: HistoryIcon,
};

export { APP_NAV_ITEMS, isAppNavActive };

export function AppNav() {
  const { t } = useI18n();
  const pathname = usePathname() ?? "";
  const proActive = pathname === "/pro" || pathname.startsWith("/pro/");

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      data-testid="app-nav-wrapper"
    >
      <div className="pointer-events-auto flex w-full max-w-[27rem] items-center gap-2.5">
        <nav
          aria-label={t("app.nav.primaryLabel")}
          className="glass-strong flex min-w-0 flex-1 items-center justify-between gap-0.5 rounded-[var(--radius-pill)] p-1.5 shadow-[var(--shadow-nav)]"
          data-testid="app-nav"
        >
          {APP_NAV_ITEMS.map((item) => {
            const active = isAppNavActive(pathname, item);
            const Icon = NAV_ICONS[item.icon];
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={active ? "page" : undefined}
                data-testid={`nav-${item.key}`}
                className={`group relative flex min-h-12 flex-1 flex-col items-center justify-center gap-1 rounded-[var(--radius-pill)] px-1 py-1.5 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 ${
                  active
                    ? "bg-[linear-gradient(160deg,#2f6dff_0%,#1a45cc_100%)] text-white shadow-[0_10px_22px_-12px_rgba(37,99,255,0.95)]"
                    : "text-ink-faint hover:bg-royal/5 hover:text-royal"
                }`}
              >
                <Icon className={`size-[19px] transition-transform duration-200 ${active ? "scale-105" : "group-hover:-translate-y-0.5"}`} />
                <span
                  className={`text-[10px] font-semibold leading-none tracking-[-0.01em] ${active ? "opacity-100" : "opacity-90"}`}
                >
                  {t(item.labelKey)}
                </span>
              </Link>
            );
          })}
        </nav>

        <Link
          href="/pro"
          aria-label={t("app.nav.proAria")}
          aria-current={proActive ? "page" : undefined}
          data-testid="nav-pro"
          className={`grid size-[3.4rem] shrink-0 place-items-center rounded-full transition-transform duration-200 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 ${
            proActive
              ? "bg-[linear-gradient(150deg,#f7d070,#e2a52c)] text-royal-deep shadow-[0_14px_30px_-12px_rgba(226,165,44,0.9)]"
              : "royal-panel text-white"
          }`}
        >
          <span className="flex flex-col items-center gap-0.5">
            <SparkIcon className="size-[17px]" />
            <span className="text-[9px] font-bold leading-none tracking-[0.08em]">PRO</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
