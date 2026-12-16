"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { isActiveNav, isCustomerAppRoute, isPublicCheckoutRoute } from "@/lib/navigation";
import type { Locale } from "@clutchd/domain";
import { useSession } from "@/lib/session";

export function BrandMark() {
  return (
    <span className="grid size-9 place-items-center rounded-xl bg-ink font-display text-lg text-paper">
      C
    </span>
  );
}

export function LocaleToggle({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const options: Array<{ id: Locale; label: string }> = [
    { id: "en", label: compact ? "EN" : t("locale.en") },
    { id: "ta", label: compact ? "த" : t("locale.ta") },
  ];
  return (
    <div
      className="inline-flex items-center rounded-full border border-line bg-[#fbf8f1] p-0.5"
      role="group"
      aria-label={t("locale.label")}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => setLocale(option.id)}
          aria-pressed={locale === option.id}
          className={`min-h-8 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/60 ${
            locale === option.id ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SiteHeader() {
  const { t } = useI18n();
  const { user, loading, logout } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const navRef = useRef<HTMLElement | null>(null);

  // On a narrow screen the active tab can sit outside the scrollable strip.
  // Bring it into view without moving the page itself.
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    active.scrollIntoView({ inline: "center", block: "nearest" });
  }, [pathname, user?.id]);

  const isAdmin = Boolean(user?.roles?.includes("admin"));
  const links: Array<{ href: string; label: string }> = [
    { href: "/garages", label: t("nav.garages") },
    { href: "/book", label: t("nav.book") },
  ];
  if (user) {
    links.push(
      { href: "/garage", label: t("nav.garage") },
      { href: "/bookings", label: t("nav.bookings") },
      { href: "/provider", label: t("nav.provider") },
    );
  }
  if (isAdmin) links.push({ href: "/admin", label: t("nav.admin") });

  async function handleLogout() {
    await logout();
    router.push("/");
  }

  return (
    <header className="sticky top-0 z-40 border-b border-line/80 bg-paper/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/60"
        >
          <BrandMark />
          <span className="font-display text-xl tracking-tight">ClutchD</span>
        </Link>

        {/* The mobile nav scrolls horizontally. The right-edge fade makes the
            extra items discoverable instead of looking like a dead end. */}
        <div className="relative order-3 w-full min-w-0 sm:order-none sm:w-auto">
          <nav
            ref={navRef}
            aria-label={t("nav.primaryLabel")}
            className="-mx-1 flex items-center gap-1 overflow-x-auto overscroll-x-contain px-1 py-0.5 text-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:px-0"
          >
            {links.map((link) => {
              const active = isActiveNav(pathname, link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-full px-3.5 py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/60 ${
                    active
                      ? "bg-ink font-semibold text-paper"
                      : "text-ink-soft hover:bg-ink/5 hover:text-ink"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-paper to-transparent sm:hidden"
          />
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-2">
          <LocaleToggle compact />
          {loading ? (
            <span className="h-8 w-20 animate-pulse rounded-full bg-line/60" aria-hidden />
          ) : user ? (
            <>
              <Link
                href="/dashboard"
                className="hidden max-w-36 truncate rounded-full border border-line bg-[#fbf8f1] px-3 py-1.5 text-xs font-semibold text-ink-soft hover:text-ink sm:block"
                title={user.full_name}
              >
                {user.full_name.split(" ")[0]}
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex min-h-9 items-center rounded-full px-3 py-2 text-xs font-semibold text-ink-soft hover:bg-ink/5 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/60"
              >
                {t("nav.logout")}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="rounded-full px-3 py-1.5 text-sm font-semibold text-ink-soft hover:text-ink"
              >
                {t("nav.login")}
              </Link>
              <Link
                href="/register"
                className="rounded-full bg-terracotta px-3.5 py-1.5 text-sm font-semibold text-[#fff8ef] hover:bg-terracotta-dark"
              >
                {t("nav.register")}
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  const { t } = useI18n();
  return (
    <footer className="mt-24 border-t border-line bg-paper-deep/50">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <span className="font-display text-xl">ClutchD</span>
          </div>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-ink-soft">{t("brand.tagline")}</p>
          <p className="mt-2 text-xs text-ink-faint">{t("footer.note")}</p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-faint">
            {t("footer.explore")}
          </p>
          <ul className="mt-3 space-y-2 text-sm text-ink-soft">
            <li><Link className="hover:text-ink" href="/garages">{t("nav.garages")}</Link></li>
            <li><Link className="hover:text-ink" href="/garage">{t("nav.garage")}</Link></li>
            <li><Link className="hover:text-ink" href="/book">{t("nav.book")}</Link></li>
            <li><Link className="hover:text-ink" href="/bookings">{t("nav.bookings")}</Link></li>
          </ul>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-faint">
            {t("nav.provider")}
          </p>
          <ul className="mt-3 space-y-2 text-sm text-ink-soft">
            <li><Link className="hover:text-ink" href="/provider">{t("nav.provider")}</Link></li>
            <li><Link className="hover:text-ink" href="/dashboard">{t("nav.dashboard")}</Link></li>
            <li><Link className="hover:text-ink" href="/login">{t("nav.login")}</Link></li>
          </ul>
        </div>
      </div>
      <div className="border-t border-line/70">
        <p className="mx-auto max-w-6xl px-4 py-5 text-xs text-ink-faint sm:px-6">
          © {new Date().getFullYear()} ClutchD · {t("footer.rights")}
        </p>
      </div>
    </footer>
  );
}

/**
 * Chooses the chrome for the current route.
 *
 * The public site and the provider/admin consoles render the marketing header
 * and footer. Customer application routes render nothing here — `AppShell`
 * supplies their header, navigation and PRO control — so there is exactly one
 * navigation on every screen.
 */
export function AppChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  // Public checkout runs in a system browser with no ClutchD session. It must
  // not show the marketing header, customer navigation, login controls or
  // footer, so it renders the page on its own.
  if (isPublicCheckoutRoute(pathname)) {
    return <div className="min-h-dvh">{children}</div>;
  }

  const app = isCustomerAppRoute(pathname);

  if (app) {
    return <div className="flex min-h-dvh flex-col">{children}</div>;
  }

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
