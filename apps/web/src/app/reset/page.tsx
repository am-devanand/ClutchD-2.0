"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { api, errorMessage, isApiError } from "@/lib/api";
import { passwordProblem } from "@/lib/validation";
import { Button, Card, ErrorNotice, Field, Input, SuccessNotice } from "@/components/ui";

function useResetParams(): { email: string; code: string } {
  const [params, setParams] = useState({ email: "", code: "" });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = new URLSearchParams(window.location.search);
    setParams({
      email: search.get("email") ?? "",
      code: search.get("code") ?? "",
    });
  }, []);
  return params;
}

export default function ResetPasswordPage() {
  const { t } = useI18n();
  const prefill = useResetParams();

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (prefill.email) setEmail(prefill.email);
    if (prefill.code) setCode(prefill.code);
  }, [prefill.email, prefill.code]);

  function problemMessage(problem: ReturnType<typeof passwordProblem>): string | null {
    if (problem === "length") return t("auth.error.passwordLength");
    if (problem === "tooLong") return t("auth.error.passwordMax");
    if (problem === "lower") return t("auth.error.lower");
    if (problem === "upper") return t("auth.error.upper");
    if (problem === "digit") return t("auth.error.digit");
    return null;
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setError(t("auth.error.email"));
      return;
    }
    if (code.trim().length < 6) {
      setError(t("auth.reset.error.code"));
      return;
    }
    const policyProblem = problemMessage(passwordProblem(password));
    if (policyProblem) {
      setError(policyProblem);
      return;
    }
    if (password !== confirm) {
      setError(t("auth.reset.error.mismatch"));
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      await api.post<void>("/api/v1/auth/password/reset", {
        email: trimmedEmail,
        code: code.trim(),
        new_password: password,
      });
      setDone(true);
    } catch (caught) {
      if (isApiError(caught) && caught.code === "invalid_code") {
        setError(t("auth.reset.error.invalid"));
      } else if (isApiError(caught) && caught.code === "weak_password") {
        setError(t("auth.passwordHint"));
      } else {
        setError(errorMessage(caught, t));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col px-4 py-14 sm:px-6 lg:py-20">
      <p className="eyebrow">{t("auth.reset.title")}</p>
      <h1 className="mt-3 text-4xl">{t("auth.reset.title")}</h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-soft">{t("auth.reset.subtitle")}</p>

      <Card className="mt-8 p-6">
        {done ? (
          <div className="space-y-4">
            <SuccessNotice message={t("auth.reset.success")} />
            <Link
              href="/login"
              className="inline-flex text-sm font-semibold text-terracotta hover:underline"
            >
              {t("auth.backToLogin")}
            </Link>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            {error && <ErrorNotice message={error} />}
            <Field label={t("auth.email")} htmlFor="reset-email">
              <Input
                id="reset-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t("auth.emailPlaceholder")}
              />
            </Field>
            <Field label={t("auth.reset.code")} htmlFor="reset-code">
              <Input
                id="reset-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6,12}"
                maxLength={12}
                required
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                placeholder="123456"
              />
            </Field>
            <Field label={t("auth.reset.newPassword")} hint={t("auth.passwordHint")} htmlFor="reset-password">
              <Input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={t("auth.passwordPlaceholder")}
              />
            </Field>
            <Field label={t("auth.reset.confirmPassword")} htmlFor="reset-confirm">
              <Input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                placeholder={t("auth.passwordPlaceholder")}
              />
            </Field>
            <Button type="submit" size="lg" className="w-full" loading={submitting}>
              {t("auth.reset.submit")}
            </Button>
          </form>
        )}
      </Card>

      <div className="mt-5 flex flex-wrap gap-4 text-sm text-ink-soft">
        <Link href="/forgot" className="font-semibold text-terracotta hover:underline">
          {t("auth.reset.requestNew")}
        </Link>
        <Link href="/login" className="hover:underline">
          {t("auth.backToLogin")}
        </Link>
      </div>
    </div>
  );
}
