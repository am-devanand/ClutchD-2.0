"use client";

import Link from "next/link";
import { issueTags, labelFor, providerKindLabel, taxonomy } from "@clutchd/domain";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { formatPaiseRange } from "@/lib/format";
import { Badge, ButtonLink, Card, SectionHeading } from "@/components/ui";
import {
  ArrowIcon,
  BellIcon,
  CarIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  GarageIcon,
  PinIcon,
  ShieldIcon,
  SparkIcon,
  StarIcon,
  WrenchIcon,
} from "@/components/icons";

const providerIcons = {
  mechanic: WrenchIcon,
  virtual_garage: GarageIcon,
  physical_garage: PinIcon,
} as const;

export default function HomePage() {
  const { t, locale } = useI18n();
  const { user } = useSession();

  const featuredIssues = issueTags.slice(0, 6);

  return (
    <div>
      {/* Hero */}
      <section className="relative overflow-hidden paper-grid">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-24 size-96 rounded-full bg-sand/70 blur-3xl"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-14 px-4 pb-20 pt-16 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:pb-24 lg:pt-24">
          <div>
            <p className="eyebrow">{t("home.eyebrow")}</p>
            <h1 className="mt-5 max-w-xl text-[clamp(2.6rem,6vw,4.4rem)] leading-[0.98]">
              {t("home.title")}
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink-soft">{t("home.subtitle")}</p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <ButtonLink href={user ? "/book" : "/register"} size="lg">
                {t("home.cta.primary")}
                <ArrowIcon className="size-4" />
              </ButtonLink>
              <ButtonLink href="/garage" variant="secondary" size="lg">
                {t("home.cta.secondary")}
              </ButtonLink>
            </div>
            <ul className="mt-9 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-soft">
              {[t("home.virtual.bullet1"), t("home.trust.title")].map((item) => (
                <li key={item} className="flex items-center gap-2">
                  <CheckIcon className="size-4 text-teal" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="relative">
            <div className="absolute -left-4 top-10 hidden w-44 rotate-[-3deg] rounded-2xl border border-line bg-[#fbf8f1] p-3 shadow-[var(--shadow-card)] sm:block">
              <div className="flex items-center gap-2">
                <span className="grid size-8 place-items-center rounded-full bg-teal-soft text-teal">
                  <WrenchIcon className="size-4" />
                </span>
                <div>
                  <p className="text-[11px] font-semibold text-ink">Karthik M.</p>
                  <p className="flex items-center gap-0.5 text-[10px] text-ink-faint">
                    <StarIcon className="size-3 fill-terracotta text-terracotta" /> 4.9 · 2.4 km
                  </p>
                </div>
              </div>
            </div>

            <Card className="relative ml-auto max-w-md overflow-hidden p-6">
              <div className="flex items-center justify-between">
                <Badge tone="progress">
                  <GarageIcon className="size-3" /> {t("nav.garage")}
                </Badge>
                <span className="text-xs text-ink-faint">TN 38 AB 1234</span>
              </div>
              <div className="mt-5 flex items-end justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.16em] text-ink-faint">Maruti Swift</p>
                  <p className="mt-1 font-display text-3xl">2021 · Petrol</p>
                </div>
                <span className="text-terracotta">
                  <CarIcon className="size-12" />
                </span>
              </div>
              <div className="mt-5 rounded-xl bg-paper-deep/70 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
                  {t("book.estimate")}
                </p>
                <div className="mt-2 flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 text-ink-soft">
                    <ClockIcon className="size-4 text-terracotta" /> Brake pads · due in 12 days
                  </span>
                  <span className="font-semibold">{formatPaiseRange(100000, 400000)}</span>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[11px] text-ink-soft">
                {[
                  { icon: DocIcon, label: "History" },
                  { icon: BellIcon, label: "Reminders" },
                  { icon: ShieldIcon, label: "Documents" },
                ].map((item) => (
                  <div key={item.label} className="rounded-lg border border-line/80 bg-paper/60 px-2 py-2.5">
                    <item.icon className="mx-auto size-4 text-teal" />
                    <p className="mt-1">{item.label}</p>
                  </div>
                ))}
              </div>
              <Link
                href="/garage"
                className="mt-4 flex items-center justify-between rounded-xl border border-ink/10 px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-ink/30"
              >
                {t("home.cta.secondary")}
                <ArrowIcon className="size-4" />
              </Link>
            </Card>

            <div className="absolute -bottom-5 right-6 hidden w-48 rotate-[2deg] rounded-2xl border border-line bg-teal p-3 text-[#f0faf6] shadow-[var(--shadow-card)] sm:block">
              <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/70">
                <PinIcon className="size-3.5" /> Coimbatore
              </p>
              <p className="mt-1 text-sm leading-snug">18 verified providers nearby</p>
            </div>
          </div>
        </div>
      </section>

      {/* Virtual Garage first */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        <div className="grid gap-12 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading eyebrow="01 · Virtual Garage" title={t("home.virtual.title")} body={t("home.virtual.body")} />
            <ul className="mt-7 space-y-4">
              {[t("home.virtual.bullet1"), t("home.virtual.bullet2"), t("home.virtual.bullet3")].map((bullet) => (
                <li key={bullet} className="flex gap-3 text-sm leading-relaxed text-ink-soft">
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-teal-soft text-teal">
                    <CheckIcon className="size-3" />
                  </span>
                  {bullet}
                </li>
              ))}
            </ul>
            <ButtonLink href="/garage" variant="teal" size="md" className="mt-7">
              {t("home.cta.secondary")}
              <ArrowIcon className="size-4" />
            </ButtonLink>
          </div>

          <Card className="p-6 sm:p-8">
            <div className="flex items-center justify-between border-b border-line pb-5">
              <div>
                <p className="text-xs uppercase tracking-[0.16em] text-ink-faint">Service history</p>
                <p className="mt-1 font-display text-2xl">Swift · 41,250 km</p>
              </div>
              <Badge tone="success">
                <CheckIcon className="size-3" /> Up to date
              </Badge>
            </div>
            <ol className="mt-2 divide-y divide-line/70">
              {[
                { date: "12 Aug 2026", title: "Front brake pads replaced", meta: "Karthik Mobile Works · ₹3,850", tone: "done" },
                { date: "02 Jun 2026", title: "Full service & oil change", meta: "Anna Nagar Auto Care · ₹4,200", tone: "done" },
                { date: "18 Feb 2026", title: "Battery replaced (warranty)", meta: "Virtual Garage · ₹0", tone: "done" },
                { date: "Due in 12 days", title: "Tyre rotation & alignment", meta: "Reminder · estimate ₹800 – ₹1,200", tone: "due" },
              ].map((row) => (
                <li key={row.title} className="flex gap-4 py-4">
                  <span
                    className={`mt-1 size-2.5 shrink-0 rounded-full ${
                      row.tone === "due" ? "bg-terracotta" : "bg-teal"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-semibold text-ink">{row.title}</p>
                      <p className={`text-xs ${row.tone === "due" ? "text-terracotta" : "text-ink-faint"}`}>{row.date}</p>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-faint">{row.meta}</p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </section>

      {/* How it works */}
      <section className="border-y border-line bg-[#faf6ed]">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <SectionHeading eyebrow="02 · How it works" title={t("home.how.title")} />
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {[
              { n: "01", title: t("home.how.step1.title"), body: t("home.how.step1.body"), icon: SparkIcon },
              { n: "02", title: t("home.how.step2.title"), body: t("home.how.step2.body"), icon: WrenchIcon },
              { n: "03", title: t("home.how.step3.title"), body: t("home.how.step3.body"), icon: ShieldIcon },
            ].map((step) => (
              <Card key={step.n} className="p-6">
                <div className="flex items-center justify-between">
                  <span className="font-display text-3xl text-terracotta/80">{step.n}</span>
                  <span className="grid size-10 place-items-center rounded-full bg-teal-soft text-teal">
                    <step.icon className="size-5" />
                  </span>
                </div>
                <h3 className="mt-5 text-xl">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">{step.body}</p>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* Providers */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        <div className="grid gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:items-center">
          <SectionHeading eyebrow="03 · Providers" title={t("home.providers.title")} body={t("home.providers.body")} />
          <div className="grid gap-4 sm:grid-cols-3">
            {taxonomy.provider_kinds.map((kind) => {
              const Icon = providerIcons[kind.id as keyof typeof providerIcons] ?? WrenchIcon;
              return (
                <Card key={kind.id} className="p-5">
                  <span className="grid size-10 place-items-center rounded-xl bg-paper-deep text-ink">
                    <Icon className="size-5" />
                  </span>
                  <h3 className="mt-4 text-lg leading-tight">{providerKindLabel(kind.id, locale)}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-ink-faint">
                    {kind.id === "mechanic"
                      ? "Comes to you with tools and parts."
                      : kind.id === "virtual_garage"
                        ? "Stores and maintains your vehicle remotely."
                        : "A verified workshop with bays and lifts."}
                  </p>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* Trust */}
      <section className="bg-ink text-paper">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr]">
            <div>
              <p className="eyebrow text-sand!">04 · Trust</p>
              <h2 className="mt-3 text-3xl leading-tight text-paper sm:text-4xl">{t("home.trust.title")}</h2>
              <p className="mt-4 max-w-md text-sm leading-relaxed text-paper/70">{t("home.trust.body")}</p>
            </div>
            <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
              {[
                { title: "Server-side pricing", body: "Every rupee is computed on the API from the booking, not the browser.", icon: ShieldIcon },
                { title: "KYC before badge", body: "A provider is only marked verified after a human reviews documents.", icon: DocIcon },
                { title: "Honest payment state", body: "A QR code is never shown as paid until capture is recorded.", icon: CheckIcon },
                { title: "One account, many roles", body: "Mechanic, Virtual Garage and workshop capability without duplicates.", icon: SparkIcon },
              ].map((item) => (
                <div key={item.title} className="border-t border-paper/15 pt-4">
                  <item.icon className="size-5 text-sand" />
                  <h3 className="mt-3 text-lg text-paper">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-paper/65">{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Issues */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <SectionHeading eyebrow="05 · Coverage" title={t("home.issues.title")} body={t("home.issues.body")} />
          <Link href="/book" className="text-sm font-semibold text-terracotta hover:underline">
            {t("home.cta.primary")} →
          </Link>
        </div>
        <div className="mt-9 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {featuredIssues.map((issue) => (
            <Link
              key={issue.id}
              href={`/book?issue=${issue.id}`}
              className="group flex items-center justify-between gap-4 rounded-2xl border border-line bg-[#fbf8f1] px-5 py-4 transition-colors hover:border-ink/35"
            >
              <div>
                <p className="font-semibold text-ink">{labelFor(issue, locale)}</p>
                <p className="mt-0.5 text-xs text-ink-faint">
                  {formatPaiseRange(issue.estimate_paise.min, issue.estimate_paise.max)} · {issue.urgency}
                </p>
              </div>
              <ArrowIcon className="size-4 text-ink-faint transition-transform group-hover:translate-x-1 group-hover:text-ink" />
            </Link>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-6xl px-4 pb-4 sm:px-6">
        <div className="relative overflow-hidden rounded-[2rem] bg-terracotta px-6 py-12 text-[#fff8ef] sm:px-12">
          <div aria-hidden className="pointer-events-none absolute -right-12 -top-16 size-64 rounded-full border-[24px] border-white/10" />
          <div className="relative flex flex-wrap items-center justify-between gap-8">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/70">Coimbatore</p>
              <h2 className="mt-2 max-w-lg text-3xl leading-tight sm:text-4xl">
                Put your first vehicle in the garage in under a minute.
              </h2>
            </div>
            <div className="flex flex-wrap gap-3">
              <ButtonLink href={user ? "/garage" : "/register"} variant="teal" size="lg">
                {user ? t("nav.garage") : t("nav.register")}
                <ArrowIcon className="size-4" />
              </ButtonLink>
              <ButtonLink href="/book" variant="secondary" size="lg" className="border-white/40! text-white! hover:bg-white/10!">
                {t("nav.book")}
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
