"use client";

import Link from "next/link";
import { fuelTypeLabel, issueTags, labelFor, providerKindLabel, taxonomy, urgencyLabel } from "@clutchd/domain";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { formatPaiseRange } from "@/lib/format";
import { Badge, ButtonLink, Card, SectionHeading } from "@/components/ui";
import {
  ArrowIcon,
  CarIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  GarageIcon,
  PinIcon,
  ShieldIcon,
  SparkIcon,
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
                  <p className="text-[11px] font-semibold text-ink">{t("home.providerCard.name")}</p>
                  <p className="flex items-center gap-0.5 text-[10px] text-ink-faint">
                    <ShieldIcon className="size-3 text-teal" /> {t("home.providerCard.meta")}
                  </p>
                </div>
              </div>
            </div>

            <Card className="relative ml-auto max-w-md overflow-hidden p-6">
              <div className="flex items-center justify-between">
                <Badge tone="progress">
                  <GarageIcon className="size-3" /> {t("nav.garage")}
                </Badge>
                <span className="text-xs text-ink-faint">
                  {t("home.exampleLabel")} · {t("home.example.plate")}
                </span>
              </div>
              <div className="mt-5 flex items-end justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.16em] text-ink-faint">{t("home.example.car")}</p>
                  <p className="mt-1 font-display text-3xl">{t("home.example.model")} · {fuelTypeLabel("petrol", locale)}</p>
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
                    <ClockIcon className="size-4 text-terracotta" /> {t("home.garage.estimateExample")}
                  </span>
                  <span className="font-semibold">{formatPaiseRange(100000, 400000)}</span>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[11px] text-ink-soft">
                {[
                  { icon: DocIcon, label: t("home.garage.history") },
                  { icon: WrenchIcon, label: t("home.garage.bookings") },
                  { icon: CarIcon, label: t("home.garage.vehicles") },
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
                <PinIcon className="size-3.5" /> {t("home.location")}
              </p>
              <p className="mt-1 text-sm leading-snug">{t("home.providerCount")}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Virtual Garage first */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        <div className="grid gap-12 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading eyebrow={t("home.section.virtual")} title={t("home.virtual.title")} body={t("home.virtual.body")} />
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
                <p className="text-xs uppercase tracking-[0.16em] text-ink-faint">
                  {t("home.garage.cardTitle")}
                </p>
                <p className="mt-1 font-display text-2xl">{t("home.garage.upToDate")}</p>
              </div>
              <Badge tone="success">
                <CheckIcon className="size-3" /> {t("nav.garage")}
              </Badge>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {[
                { icon: DocIcon, title: t("home.garage.history"), body: t("home.virtual.bullet2") },
                { icon: WrenchIcon, title: t("home.garage.bookings"), body: t("book.subtitle") },
                { icon: CarIcon, title: t("home.garage.vehicles"), body: t("home.virtual.bullet1") },
                { icon: PinIcon, title: t("home.garage.invoices"), body: t("book.feesNote") },
              ].map((item) => (
                <div key={item.title} className="rounded-xl border border-line/80 bg-paper/60 px-4 py-3">
                  <item.icon className="size-4 text-teal" />
                  <p className="mt-2 text-sm font-semibold text-ink">{item.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-ink-soft">{item.body}</p>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </section>

      {/* How it works */}
      <section className="border-y border-line bg-[#faf6ed]">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <SectionHeading eyebrow={t("home.section.how")} title={t("home.how.title")} />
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
          <SectionHeading eyebrow={t("home.section.providers")} title={t("home.providers.title")} body={t("home.providers.body")} />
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
                      ? t("home.provider.mechanic")
                      : kind.id === "virtual_garage"
                        ? t("home.provider.virtual")
                        : t("home.provider.physical")}
                  </p>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* Physical garages */}
      <section className="border-t border-line bg-[#faf6ed]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6 px-4 py-12 sm:px-6">
          <div className="max-w-xl">
            <p className="eyebrow">{t("home.section.garages")}</p>
            <h2 className="mt-3 text-3xl leading-tight">{t("home.physical.title")}</h2>
            <p className="mt-3 text-sm leading-relaxed text-ink-soft">{t("home.physical.body")}</p>
          </div>
          <ButtonLink href="/garages" variant="teal" size="lg">
            <PinIcon className="size-4" /> {t("home.physical.cta")}
            <ArrowIcon className="size-4" />
          </ButtonLink>
        </div>
      </section>

      {/* Trust */}
      <section className="bg-ink text-paper">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr]">
            <div>
              <p className="eyebrow text-sand!">{t("home.section.trust")}</p>
              <h2 className="mt-3 text-3xl leading-tight text-paper sm:text-4xl">{t("home.trust.title")}</h2>
              <p className="mt-4 max-w-md text-sm leading-relaxed text-paper/70">{t("home.trust.body")}</p>
            </div>
            <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
              {[
                { title: t("home.trust.pricing.title"), body: t("home.trust.pricing.body"), icon: ShieldIcon },
                { title: t("home.trust.kyc.title"), body: t("home.trust.kyc.body"), icon: DocIcon },
                { title: t("home.trust.payment.title"), body: t("home.trust.payment.body"), icon: CheckIcon },
                { title: t("home.trust.roles.title"), body: t("home.trust.roles.body"), icon: SparkIcon },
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
          <SectionHeading eyebrow={t("home.section.coverage")} title={t("home.issues.title")} body={t("home.issues.body")} />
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
                  {formatPaiseRange(issue.estimate_paise.min, issue.estimate_paise.max)} · {urgencyLabel(issue.urgency, locale)}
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
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/70">{t("home.location")}</p>
              <h2 className="mt-2 max-w-lg text-3xl leading-tight sm:text-4xl">
                {t("home.cta.bottomTitle")}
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
