"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { errorMessage } from "@/lib/api";
import { Button, Field, Input } from "@/components/ui";
import { ArrowIcon, CheckIcon, GarageIcon } from "@/components/icons";

export default function RegisterPage() {
  const { t, locale } = useI18n();
  const { user, loading, register } = useSession();
  const router = useRouter();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!loading && user) router.replace("/dashboard");
  }, [loading, user, router]);

  function validate(): string | null {
    if (fullName.trim().length < 2) return "Tell us your name.";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return "Enter a valid email address.";
    if (password.length < 10) return "Use at least 10 characters.";
    if (!/[a-z]/.test(password)) return "Add a lowercase letter.";
    if (!/[A-Z]/.test(password)) return "Add an uppercase letter.";
    if (!/\d/.test(password)) return "Add a digit.";
    return null;
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await register({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        phone: phone.trim() || undefined,
        locale,
      });
      router.replace("/garage?welcome=1");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[0.9fr_1fr] lg:items-center lg:py-20">
      <div className="hidden lg:block">
        <span className="inline-grid size-14 place-items-center rounded-2xl bg-ink text-paper">
          <GarageIcon className="size-7" />
        </span>
        <h2 className="mt-6 max-w-md text-4xl leading-tight">
          Start with the Virtual Garage. Add services when you need them.
        </h2>
        <ul className="mt-7 space-y-4 text-sm text-ink-soft">
          {[
            "Add every car, bike or van you own",
            "Keep invoices and reminders together",
            "Book from the garage without retyping details",
            "Upgrade to a provider profile from the same account",
          ].map((item) => (
            <li key={item} className="flex gap-3">
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-teal-soft text-teal">
                <CheckIcon className="size-3" />
              </span>
              {item}
            </li>
          ))}
        </ul>
        <p className="mt-8 max-w-sm text-xs leading-relaxed text-ink-faint">
          ClutchD stores prices in paise and computes every total on the server. Your card details never
          touch our database.
        </p>
      </div>

      <div className="mx-auto w-full max-w-md">
        <p className="eyebrow">Coimbatore · launch city</p>
        <h1 className="mt-3 text-4xl">{t("auth.register.title")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">{t("auth.register.subtitle")}</p>

        <form onSubmit={onSubmit} className="mt-8 space-y-4" noValidate>
          {error && (
            <div role="alert" className="rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-4 py-3 text-sm text-terracotta-dark">
              {error}
            </div>
          )}
          <Field label={t("auth.name")} htmlFor="full_name">
            <Input
              id="full_name"
              autoComplete="name"
              required
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="Devanand A M"
            />
          </Field>
          <Field label={t("auth.email")} htmlFor="email">
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </Field>
          <Field label={`${t("auth.phone")} (${t("common.optional")})`} htmlFor="phone">
            <Input
              id="phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="+91 98765 43210"
            />
          </Field>
          <Field label={t("auth.password")} hint={t("auth.passwordHint")} htmlFor="password">
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 10 characters"
            />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={submitting}>
            {t("auth.register.submit")}
            <ArrowIcon className="size-4" />
          </Button>
        </form>

        <p className="mt-5 text-sm text-ink-soft">
          {t("auth.haveAccount")}{" "}
          <Link href="/login" className="font-semibold text-terracotta hover:underline">
            {t("nav.login")}
          </Link>
        </p>
      </div>
    </div>
  );
}
