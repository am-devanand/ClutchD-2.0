import { asMobileError, type MobileApiError } from "@clutchd/mobile-core/api";
import { Screen, StateView } from "@clutchd/mobile-core/ui";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { messageKeyFor } from "../../../src/lib/errors.ts";
import { fetchBooking } from "../../../src/lib/booking-api.ts";
import { fetchBookingPayments } from "../../../src/lib/payment-api.ts";
import {
  clearPaymentRecoveryContext,
  readPaymentRecoveryContext,
} from "../../../src/lib/payment-recovery-storage.ts";
import { paymentRecoveryStore } from "../../../src/lib/secure-storage.ts";
import {
  derivePaymentRecovery,
  shouldClearPaymentRecoveryContext,
} from "../../../src/lib/payments.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

type ReturnState = "loading" | "none" | "error" | "ready";

/**
 * Deep-link return target: clutchd-customer://payment/return.
 *
 * Nothing in the URL is trusted. The only inputs are the locally stored pending
 * booking id and the server's booking/payment responses; success is never
 * inferred from a browser status or query parameter.
 */
export default function PaymentReturnScreen() {
  const { api } = useSession();
  const { t } = useI18n();
  const router = useRouter();

  const [state, setState] = useState<ReturnState>("loading");
  const [error, setError] = useState<MobileApiError | null>(null);
  const request = useRef<AbortController | null>(null);

  const recover = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState("loading");
    setError(null);

    try {
      const context = await readPaymentRecoveryContext(paymentRecoveryStore);
      if (!context) {
        setState("none");
        return;
      }

      const [booking, payments] = await Promise.all([
        fetchBooking(api, context.booking_id, controller.signal),
        fetchBookingPayments(api, context.booking_id, controller.signal),
      ]);
      if (controller.signal.aborted) return;

      // A completed read does not mean payment completed. Keep the context
      // while the attempt can still settle through a late webhook; the booking
      // detail screen clears it after later authoritative polling.
      const recovery = derivePaymentRecovery(payments);
      if (shouldClearPaymentRecoveryContext(recovery, booking.status)) {
        await clearPaymentRecoveryContext(paymentRecoveryStore).catch(
          () => {},
        );
      }
      setState("ready");
      router.replace({
        pathname: "/(app)/booking/[id]",
        params: { id: booking.id },
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      const failure = asMobileError(cause);
      if (failure.code === "not_found" || failure.code === "forbidden") {
        await clearPaymentRecoveryContext(paymentRecoveryStore).catch(
          () => {},
        );
        setState("none");
        return;
      }
      setError(failure);
      setState("error");
    }
  }, [api, router]);

  useEffect(() => {
    void recover();
    return () => request.current?.abort();
  }, [recover]);

  if (state === "error") {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("payment.return.errorTitle")}
          message={`${t(messageKeyFor(error))} ${t("payment.return.errorBody")}`}
          actionLabel={t("payment.return.retry")}
          onAction={() => {
            void recover();
          }}
        />
      </Screen>
    );
  }

  if (state === "none") {
    return (
      <Screen scroll={false}>
        <StateView
          kind="empty"
          title={t("payment.return.noneTitle")}
          message={t("payment.return.noneBody")}
          actionLabel={t("payment.return.viewBookings")}
          onAction={() => router.replace("/(app)/bookings")}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll={false}>
      <StateView
        kind="loading"
        title={t("payment.return.title")}
        message={t("payment.return.body")}
      />
    </Screen>
  );
}
