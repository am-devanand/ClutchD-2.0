"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n";

export default function NotFoundPage() {
  const { t } = useI18n();

  return (
    <div className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
      <p className="eyebrow">404</p>
      <h1 className="mt-4 text-4xl leading-tight">{t("errors.notFound.title")}</h1>
      <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-soft">
        {t("errors.notFound.body")}
      </p>
      <Link
        href="/"
        className="mt-7 inline-flex items-center justify-center rounded-full bg-terracotta px-5 py-2.5 text-sm font-semibold text-[#fff8ef] hover:bg-terracotta-dark"
      >
        {t("errors.notFound.home")}
      </Link>
    </div>
  );
}
