"use client";

import { useI18n } from "@/lib/i18n";
import { CUSTOMER_APP_RETURN_URL } from "@/lib/checkout";

/**
 * Neutral browser-to-app handoff.
 *
 * Razorpay's handler and the browser URL are not payment proof. This page
 * deliberately ignores every query parameter and makes no API call: the native
 * app is the only place that can refresh and confirm the payment status.
 */
export default function PaymentReturnPage() {
  const { t } = useI18n();

  return (
    <main className="min-h-dvh bg-paper px-4 py-10 sm:px-6">
      <div className="mx-auto flex w-full max-w-md flex-col items-center text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-electric font-display text-2xl text-white shadow-sm">
          C
        </span>
        <p className="mt-3 font-display text-xl tracking-tight text-ink">ClutchD</p>

        <section
          data-testid="pay-return"
          className="mt-6 w-full rounded-3xl border border-line bg-surface p-6 shadow-[0_24px_60px_-32px_rgba(11,42,91,0.45)] sm:p-7"
        >
          <h1 className="font-display text-2xl leading-tight tracking-tight text-ink">
            {t("checkout.return.title")}
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">
            {t("checkout.return.body")}
          </p>
          <a
            href={CUSTOMER_APP_RETURN_URL}
            data-testid="return-to-app"
            className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-electric px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-royal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-electric/60 focus-visible:ring-offset-2"
          >
            {t("checkout.return.cta")}
          </a>
        </section>

        <p className="mt-6 text-xs leading-relaxed text-ink-faint">
          {t("checkout.return.note")}
        </p>
      </div>
    </main>
  );
}
