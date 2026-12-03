"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n";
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
          className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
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
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <BrandMark />
          <span className="font-display text-xl tracking-tight">ClutchD</span>
        </Link>

        <nav className="order-3 flex w-full items-center gap-1 overflow-x-auto text-sm sm:order-none sm:w-auto">
          {links.map((link) => {
            const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 transition-colors ${
                  active ? "bg-ink/8 font-semibold text-ink" : "text-ink-soft hover:bg-ink/5 hover:text-ink"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-2.5">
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
                className="rounded-full px-3 py-1.5 text-xs font-semibold text-ink-soft hover:bg-ink/5 hover:text-ink"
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
