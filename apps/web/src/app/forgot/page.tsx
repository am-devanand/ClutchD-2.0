"use client";

import Link from "next/link";
import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { api, errorMessage } from "@/lib/api";
import { Button, Card, ErrorNotice, Field, Input, SuccessNotice } from "@/components/ui";

export default function ForgotPasswordPage() {
  const { t } = useI18n();

  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
      setError(t("auth.error.email"));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      // The API deliberately returns the same response for unknown addresses.
      // `debug_code` is only present in local development and is never read or
      // shown here.
      await api.post<{ sent: boolean }>("/api/v1/auth/password/forgot", {
        email: trimmed,
      });
      setSent(true);
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col px-4 py-14 sm:px-6 lg:py-20">
      <p className="eyebrow">{t("auth.forgot.link")}</p>
      <h1 className="mt-3 text-4xl">{t("auth.forgot.title")}</h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-soft">{t("auth.forgot.subtitle")}</p>

      <Card className="mt-8 p-6">
        {sent ? (
          <div className="space-y-4">
            <SuccessNotice message={t("auth.forgot.sent")} />
            <p className="text-xs leading-relaxed text-ink-faint">{t("auth.forgot.note")}</p>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/reset"
                className="text-sm font-semibold text-terracotta hover:underline"
              >
                {t("auth.forgot.haveCode")}
              </Link>
              <Link href="/login" className="text-sm text-ink-soft hover:underline">
                {t("auth.backToLogin")}
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            {error && <ErrorNotice message={error} />}
            <Field label={t("auth.email")} htmlFor="forgot-email">
              <Input
                id="forgot-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t("auth.emailPlaceholder")}
              />
            </Field>
            <Button type="submit" size="lg" className="w-full" loading={submitting}>
              {t("auth.forgot.submit")}
            </Button>
            <p className="text-xs leading-relaxed text-ink-faint">{t("auth.forgot.note")}</p>
          </form>
        )}
      </Card>

      <p className="mt-5 text-sm text-ink-soft">
        <Link href="/login" className="font-semibold text-terracotta hover:underline">
          {t("auth.backToLogin")}
        </Link>
      </p>
    </div>
  );
}
