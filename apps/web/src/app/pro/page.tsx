"use client";

/**
 * ClutchD PRO.
 *
 * A premium presentation layer over capabilities the app already has, plus a
 * clearly labelled preview of the Parts Store. The Store is **not** a sixth
 * navigation tab and there is **no** catalogue, checkout or payment here: the
 * status is exactly "COMING SOON" and the only interaction is remembering the
 * customer's interest in this browser.
 *
 * PRO itself is not purchasable in this build, and the screen says so rather
 * than showing a fake price or a fake success state.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { CustomerScreen } from "@/components/app/app-shell";
import { Badge, Button, Card, Field, Input, SuccessNotice } from "@/components/ui";
import {
  ArrowIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  HeadsetIcon,
  ShieldIcon,
  SparkIcon,
  StoreIcon,
  UserIcon,
  WrenchIcon,
} from "@/components/icons";

const WAITLIST_KEY = "clutchd.parts.interest";

export default function ProPage() {
  return (
    <CustomerScreen>
      <ProScreen />
    </CustomerScreen>
  );
}

function ProScreen() {
  const { t } = useI18n();
  const { user } = useSession();
  const [email, setEmail] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = window.localStorage.getItem(WAITLIST_KEY);
    if (stored) {
      setEmail(stored);
      setSaved(true);
    }
  }, []);

  function remember(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const value = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(value)) {
      setError(t("pro.waitlist.invalid"));
      return;
    }
    // Deliberately local only. There is no waitlist endpoint, and inventing one
    // would mean inventing a server contract.
    window.localStorage.setItem(WAITLIST_KEY, value);
    setSaved(true);
  }

  const benefits = [
    { icon: SparkIcon, title: t("pro.benefit.priority.title"), body: t("pro.benefit.priority.body") },
    { icon: WrenchIcon, title: t("pro.benefit.plan.title"), body: t("pro.benefit.plan.body") },
    { icon: DocIcon, title: t("pro.benefit.records.title"), body: t("pro.benefit.records.body") },
    { icon: HeadsetIcon, title: t("pro.benefit.support.title"), body: t("pro.benefit.support.body") },
  ];

  return (
    <div className="app-width space-y-4 py-4">
      <Card tone="royal" className="relative overflow-hidden p-5 animate-rise">
        <span
          aria-hidden
          className="pointer-events-none absolute -right-14 -top-16 size-48 rounded-full border border-white/15"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute -bottom-20 -left-10 size-44 rounded-full bg-[radial-gradient(circle,rgba(64,130,255,0.5),transparent_70%)]"
        />
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[linear-gradient(150deg,#f7d070,#e2a52c)] px-2.5 py-1 text-[10px] font-bold tracking-[0.1em] text-royal-deep">
            <SparkIcon className="size-3.5" /> {t("pro.badge")}
          </span>
          <p className="eyebrow-inverse">{t("brand.name")}</p>
        </div>
        <h1 className="mt-3 max-w-[20rem] text-[22px] font-semibold leading-snug text-white">
          {t("pro.hero.title")}
        </h1>
        <p className="mt-2 max-w-[24rem] text-[12.5px] leading-relaxed text-[#c9d9ff]">
          {t("pro.hero.body")}
        </p>
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[10.5px] font-medium text-[#dbe7ff]">
          <ClockIcon className="size-3.5" /> {t("pro.subtitle")}
        </p>
      </Card>

      {/* Parts store — preview only */}
      <Card className="animate-rise p-4" data-testid="pro-parts-card">
        <div className="flex items-start gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#e6efff,#cddcff)] text-royal">
            <StoreIcon className="size-5.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold leading-tight text-ink">
                {t("pro.parts.title")}
              </h2>
              <Badge tone="warning" className="text-[10px] font-bold tracking-[0.08em]">
                {t("pro.parts.status")}
              </Badge>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{t("pro.parts.body")}</p>
          </div>
        </div>

        <div className="mt-3 rounded-2xl border border-line/80 bg-white/60 p-3">
          <p className="text-[10.5px] leading-relaxed text-ink-faint">{t("pro.parts.noCatalogue")}</p>
          {saved ? (
            <div className="mt-2">
              <SuccessNotice message={t("pro.waitlist.saved")} />
            </div>
          ) : (
            <form onSubmit={remember} className="mt-2 space-y-2" noValidate>
              <Field label={t("pro.parts.cta")} htmlFor="pro-email" error={error ?? undefined}>
                <Input
                  id="pro-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder={t("pro.waitlist.placeholder")}
                  autoComplete="email"
                />
              </Field>
              <Button type="submit" size="sm" className="w-full">
                <CheckIcon className="size-4" /> {t("pro.waitlist.cta")}
              </Button>
              <p className="text-[10px] leading-relaxed text-ink-faint">{t("pro.waitlist.localOnly")}</p>
            </form>
          )}
        </div>
        <p className="mt-2 text-[10.5px] text-ink-faint">{t("pro.storeNote")}</p>
      </Card>

      {/* Benefits */}
      <section aria-label={t("pro.benefitsLabel")} className="grid gap-2 sm:grid-cols-2">
        {benefits.map((benefit) => (
          <Card key={benefit.title} tone="surface" className="flex items-start gap-3 p-3.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-electric-soft text-electric">
              <benefit.icon className="size-4.5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[12.5px] font-semibold text-ink">{benefit.title}</h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-ink-faint">{benefit.body}</p>
            </div>
          </Card>
        ))}
      </section>

      {/* Honest membership state */}
      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <ShieldIcon className="mt-0.5 size-4 shrink-0 text-ink-faint" />
          <div>
            <h2 className="text-[13px] font-semibold text-ink">{t("pro.status.title")}</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-soft">{t("pro.status.body")}</p>
          </div>
        </div>
      </Card>

      {/* Account */}
      <Card tone="surface" className="p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-royal text-white">
            <UserIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[13px] font-semibold text-ink">
              {user?.full_name ?? t("pro.account.title")}
            </h2>
            <p className="truncate text-[11px] text-ink-faint">{user?.email ?? t("pro.account.body")}</p>
          </div>
          <Link
            href="/account"
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-royal px-3.5 text-[11px] font-semibold text-white"
          >
            {t("pro.account.link")} <ArrowIcon className="size-3.5" />
          </Link>
        </div>
      </Card>
    </div>
  );
}
