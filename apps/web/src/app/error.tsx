"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useI18n();

  return (
    <div className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
      <p className="eyebrow">{t("common.error")}</p>
      <h1 className="mt-4 text-4xl leading-tight">{t("errors.crash.title")}</h1>
      <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-soft">
        {t("errors.crash.body")}
      </p>
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <Button onClick={reset}>{t("common.retry")}</Button>
        <Link
          href="/"
          className="inline-flex items-center justify-center rounded-full border border-ink/25 px-5 py-2.5 text-sm font-medium text-ink hover:border-ink hover:bg-ink/5"
        >
          {t("errors.notFound.home")}
        </Link>
      </div>
      {error.digest && (
        <p className="mt-6 font-mono text-xs text-ink-faint">Ref: {error.digest}</p>
      )}
    </div>
  );
}
