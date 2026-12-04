"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { errorMessage, isApiError } from "@/lib/api";
import { safeNextPath } from "@/lib/validation";
import { Button, Card, ErrorNotice, Field, Input } from "@/components/ui";
import { CheckIcon, ShieldIcon } from "@/components/icons";

function useNextParam(): string {
  const [next, setNext] = useState("/dashboard");
  useEffect(() => {
    if (typeof window === "undefined") return;
    const candidate = new URLSearchParams(window.location.search).get("next");
    setNext(safeNextPath(candidate));
  }, []);
  return next;
}

export default function LoginPage() {
  const { t, locale } = useI18n();
  const { user, loading, login } = useSession();
  const router = useRouter();
  const next = useNextParam();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!loading && user) router.replace(next);
  }, [loading, user, router, next]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email.trim(), password, needsTotp ? totp : undefined);
      router.replace(next);
    } catch (caught) {
      if (isApiError(caught) && caught.code === "mfa_required") {
        setNeedsTotp(true);
        setError(t("auth.mfaRequired"));
      } else if (isApiError(caught) && caught.code === "mfa_invalid") {
        setNeedsTotp(true);
        setError(t("auth.mfaInvalid"));
      } else {
        setError(errorMessage(caught, t));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_0.9fr] lg:items-center lg:py-20">
      <div className="mx-auto w-full max-w-md">
        <p className="eyebrow">ClutchD · {locale === "ta" ? "தமிழ்" : "English"}</p>
        <h1 className="mt-3 text-4xl">{t("auth.login.title")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">{t("auth.login.subtitle")}</p>

        <form onSubmit={onSubmit} className="mt-8 space-y-4" noValidate>
          {error && <ErrorNotice message={error} />}
          <Field label={t("auth.email")} htmlFor="email">
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t("auth.emailPlaceholder")}
            />
          </Field>
          <Field label={t("auth.password")} htmlFor="password">
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t("auth.passwordPlaceholder")}
            />
          </Field>
          {needsTotp && (
            <Field label={t("auth.totp")} hint={t("auth.totpHint")} htmlFor="totp">
              <Input
                id="totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={totp}
                onChange={(event) => setTotp(event.target.value.replace(/\D/g, ""))}
                placeholder="123456"
              />
            </Field>
          )}
          <Button type="submit" size="lg" className="w-full" loading={submitting}>
            {t("auth.login.submit")}
          </Button>
        </form>

        <p className="mt-4 text-sm">
          <Link href="/forgot" className="font-semibold text-terracotta hover:underline">
            {t("auth.forgot.link")}
          </Link>
        </p>

        <p className="mt-3 text-sm text-ink-soft">
          {t("auth.noAccount")}{" "}
          <Link href="/register" className="font-semibold text-terracotta hover:underline">
            {t("nav.register")}
          </Link>
        </p>
      </div>

      <Card className="hidden overflow-hidden bg-teal p-8 text-[#eff8f4] lg:block">
        <ShieldIcon className="size-8 text-sand" />
        <h2 className="mt-5 text-3xl leading-tight text-[#f4faf7]">{t("auth.trust.title")}</h2>
        <ul className="mt-6 space-y-3 text-sm text-[#d7e9e3]">
          {[
            t("auth.trust.session"),
            t("auth.trust.refresh"),
            t("auth.trust.totp"),
            t("auth.trust.audit"),
          ].map((item) => (
            <li key={item} className="flex gap-3">
              <CheckIcon className="mt-0.5 size-4 shrink-0 text-sand" />
              {item}
            </li>
          ))}
        </ul>
        <p className="mt-8 border-t border-white/15 pt-4 text-xs text-[#b9d4cc]">
          {t("auth.demoNote")}
        </p>
      </Card>
    </div>
  );
}
