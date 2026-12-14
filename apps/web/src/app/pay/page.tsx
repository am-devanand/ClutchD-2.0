"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LocaleToggle } from "@/components/site-chrome";
import { formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { TranslationKey } from "@/locales/en";
import {
  CUSTOMER_APP_RETURN_URL,
  CheckoutError,
  buildRazorpayOptions,
  ensureRazorpayScript,
  exchangeCheckoutToken,
  extractCheckoutToken,
  getRazorpayConstructor,
  stripCheckoutFragment,
  type CheckoutErrorKind,
  type CheckoutSession,
} from "@/lib/checkout";

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; session: CheckoutSession }
  | { kind: "dismissed"; session: CheckoutSession }
  | { kind: "script_error"; session: CheckoutSession }
  | { kind: "failed"; reason: CheckoutErrorKind };

const FAILURE_COPY: Record<
  CheckoutErrorKind,
  { title: TranslationKey; body: TranslationKey }
> = {
  missing_token: {
    title: "checkout.missing.title",
    body: "checkout.missing.body",
  },
  invalid_token: {
    title: "checkout.invalid.title",
    body: "checkout.invalid.body",
  },
  expired: {
    title: "checkout.expired.title",
    body: "checkout.expired.body",
  },
  stale: {
    title: "checkout.stale.title",
    body: "checkout.stale.body",
  },
  unavailable: {
    title: "checkout.unavailable.title",
    body: "checkout.unavailable.body",
  },
  rate_limited: {
    title: "checkout.unavailable.title",
    body: "checkout.unavailable.body",
  },
  network: {
    title: "checkout.network.title",
    body: "checkout.network.body",
  },
  malformed: {
    title: "checkout.error.title",
    body: "checkout.error.body",
  },
  unknown: {
    title: "checkout.error.title",
    body: "checkout.error.body",
  },
};

const CARD =
  "rounded-3xl border border-line bg-surface p-6 shadow-[0_24px_60px_-32px_rgba(11,42,91,0.45)] sm:p-7";
const PRIMARY =
  "inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-electric px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-royal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-electric/60 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-line-strong";
const SECONDARY =
  "inline-flex min-h-11 w-full items-center justify-center rounded-2xl border border-line bg-surface px-5 py-3 text-sm font-semibold text-ink transition-colors hover:bg-ice focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-electric/60 focus-visible:ring-offset-2";

function ReturnToAppLink({ label }: { label: string }) {
  return (
    <a
      href={CUSTOMER_APP_RETURN_URL}
      data-testid="return-to-app"
      className={PRIMARY}
    >
      {label}
    </a>
  );
}

export default function PublicCheckoutPage() {
  const { t } = useI18n();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [opening, setOpening] = useState(false);
  const started = useRef(false);
  const openingRef = useRef(false);

  useEffect(() => {
    // React Strict Mode runs mount effects twice in development. The token is
    // single-use, so the second run must never start a second exchange.
    if (started.current) return;
    started.current = true;

    const token = extractCheckoutToken(window.location.hash);
    stripCheckoutFragment();

    if (!token) {
      setPhase({ kind: "failed", reason: "missing_token" });
      return;
    }

    exchangeCheckoutToken(token)
      .then((session) => setPhase({ kind: "ready", session }))
      .catch((error: unknown) => {
        setPhase({
          kind: "failed",
          reason: error instanceof CheckoutError ? error.kind : "unknown",
        });
      });
  }, []);

  async function startCheckout(session: CheckoutSession): Promise<void> {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    try {
      const loaded = await ensureRazorpayScript(document);
      if (!loaded) {
        setPhase({ kind: "script_error", session });
        return;
      }

      const Razorpay = getRazorpayConstructor(window);
      if (!Razorpay) {
        setPhase({ kind: "script_error", session });
        return;
      }

      const options = buildRazorpayOptions(session, {
        // The handler is a browser UX event, not payment proof. It must not
        // capture, verify a signature or claim success; it only hands control
        // to the neutral return page.
        onComplete: () => router.replace("/pay/return"),
        onDismiss: () => setPhase({ kind: "dismissed", session }),
      });
      new Razorpay(options).open();
    } catch {
      setPhase({ kind: "script_error", session });
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  }

  let content: React.ReactNode;
  if (phase.kind === "loading") {
    content = (
      <section
        data-testid="checkout-loading"
        role="status"
        aria-live="polite"
        className={CARD}
      >
        <h1 className="sr-only">{t("checkout.title")}</h1>
        <div className="h-4 w-32 animate-pulse rounded-full bg-line/70" />
        <div className="mt-6 h-12 w-48 animate-pulse rounded-2xl bg-line/60" />
        <div className="mt-8 h-12 w-full animate-pulse rounded-2xl bg-line/60" />
        <p className="mt-6 text-sm text-ink-soft">{t("checkout.loading")}</p>
      </section>
    );
  } else if (phase.kind === "failed") {
    const copy = FAILURE_COPY[phase.reason];
    content = (
      <section data-testid="checkout-error" role="alert" className={CARD}>
        <h1 className="font-display text-2xl leading-tight tracking-tight text-ink">
          {t(copy.title)}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">{t(copy.body)}</p>
        <div className="mt-6">
          <ReturnToAppLink label={t("checkout.returnToApp")} />
        </div>
      </section>
    );
  } else if (phase.kind === "dismissed") {
    content = (
      <section data-testid="checkout-dismissed" role="status" className={CARD}>
        <h1 className="font-display text-2xl leading-tight tracking-tight text-ink">
          {t("checkout.dismissed.title")}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          {t("checkout.dismissed.body")}
        </p>
        <div className="mt-6">
          <ReturnToAppLink label={t("checkout.returnToApp")} />
        </div>
      </section>
    );
  } else if (phase.kind === "script_error") {
    content = (
      <section data-testid="checkout-script-error" role="alert" className={CARD}>
        <h1 className="font-display text-2xl leading-tight tracking-tight text-ink">
          {t("checkout.script.title")}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          {t("checkout.script.body")}
        </p>
        <div className="mt-6 space-y-3">
          <button
            type="button"
            data-testid="retry-payment"
            onClick={() => void startCheckout(phase.session)}
            disabled={opening}
            aria-busy={opening}
            className={PRIMARY}
          >
            {opening ? t("checkout.opening") : t("checkout.script.retry")}
          </button>
          <a href={CUSTOMER_APP_RETURN_URL} className={SECONDARY}>
            {t("checkout.returnToApp")}
          </a>
        </div>
      </section>
    );
  } else {
    const { session } = phase;
    const amount = formatMoney(session.amount_paise);
    content = (
      <section data-testid="checkout-ready" className={CARD}>
        <h1 className="font-display text-2xl leading-tight tracking-tight text-ink">
          {t("checkout.title")}
        </h1>
        <p className="mt-1 text-sm leading-relaxed text-ink-soft">
          {t("checkout.subtitle")}
        </p>

        <div className="mt-6 rounded-2xl bg-ice px-4 py-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
            {t("checkout.amountLabel")}
          </p>
          <p
            data-testid="checkout-amount"
            className="mt-1 font-display text-4xl tracking-tight text-ink"
          >
            {amount}
          </p>
          <p className="mt-1 text-xs text-ink-faint">{t("checkout.amountLocked")}</p>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3">
          <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
            {t("checkout.referenceLabel")}
          </span>
          <span
            data-testid="checkout-reference"
            className="font-mono text-sm font-semibold text-ink"
          >
            #{session.booking_reference}
          </span>
        </div>

        <button
          type="button"
          data-testid="pay-now"
          onClick={() => void startCheckout(session)}
          disabled={opening}
          aria-busy={opening}
          className={`${PRIMARY} mt-6`}
        >
          {opening ? t("checkout.opening") : t("checkout.pay", { amount })}
        </button>
        <p className="mt-4 text-xs leading-relaxed text-ink-faint">
          {t("checkout.secureNote")}
        </p>
      </section>
    );
  }

  return (
    <main className="min-h-dvh bg-paper px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-md">
        <header className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-10 place-items-center rounded-2xl bg-electric font-display text-xl text-white shadow-sm">
              C
            </span>
            <div>
              <p className="font-display text-lg leading-none tracking-tight text-ink">
                ClutchD
              </p>
              <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-faint">
                {t("checkout.brand")}
              </p>
            </div>
          </div>
          <LocaleToggle compact />
        </header>

        {content}

        <p className="mt-6 text-center text-xs text-ink-faint">
          {t("checkout.footerNote")}
        </p>
      </div>
    </main>
  );
}
