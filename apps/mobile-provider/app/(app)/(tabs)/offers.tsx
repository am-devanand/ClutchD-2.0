import type { BookingOffer } from "@clutchd/contracts";
import { getIssueTag, getService, labelFor } from "@clutchd/domain";
import { asMobileError } from "@clutchd/mobile-core/api";
import { formatDate, formatDistance, formatTime, bookingReference } from "@clutchd/mobile-core/format";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { ScreenHeader } from "../../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import {
  acceptOffer,
  declineOffer,
  fetchOffers,
} from "../../../src/lib/providers-api.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

export default function OffersScreen() {
  const { api } = useSession();
  const { t, locale } = useI18n();

  const offers = useApiResource((signal) => fetchOffers(api, signal), [api]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleAccept(offer: BookingOffer) {
    setBusyId(offer.id);
    setActionError(null);
    try {
      await acceptOffer(api, offer.id);
      offers.reload();
    } catch (cause) {
      setActionError(t(messageKeyFor(asMobileError(cause))));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDecline(offer: BookingOffer) {
    setBusyId(offer.id);
    setActionError(null);
    try {
      await declineOffer(api, offer.id);
      offers.reload();
    } catch (cause) {
      setActionError(t(messageKeyFor(asMobileError(cause))));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={offers.refreshing}
          onRefresh={offers.reload}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader title={t("offers.title")} />

      {actionError ? (
        <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
          {actionError}
        </AppText>
      ) : null}

      {offers.loading ? (
        <StateView kind="loading" title={t("common.loading")} />
      ) : offers.error && !offers.data ? (
        <StateView
          kind="error"
          title={t("offers.loadError")}
          message={t(messageKeyFor(offers.error))}
          actionLabel={t("common.retry")}
          onAction={offers.reload}
        />
      ) : offers.data && offers.data.length > 0 ? (
        <View style={styles.list}>
          {offers.data.map((offer) => {
            const busy = busyId === offer.id;
            const job = offer.booking ?? null;
            const jobTitle = job
              ? labelFor(getIssueTag(job.issue_tag), locale) ||
                labelFor(getService(job.service_id), locale) ||
                t("offers.issue")
              : null;
            return (
              <Card key={offer.id} style={styles.card}>
                <View style={styles.header}>
                  <View style={styles.flex}>
                    <AppText variant="bodyStrong">
                      {t("offers.booking", {
                        id: bookingReference(offer.booking_id),
                      })}
                    </AppText>
                    {jobTitle ? (
                      <AppText variant="body" tone="inkSoft">
                        {jobTitle}
                      </AppText>
                    ) : null}
                    {job?.scheduled_at ? (
                      <AppText variant="caption" tone="inkSoft">
                        {t("offers.scheduled", {
                          when: `${formatDate(job.scheduled_at, locale)} · ${formatTime(
                            job.scheduled_at,
                            locale,
                          )}`,
                        })}
                      </AppText>
                    ) : null}
                    <AppText variant="caption" tone="inkSoft">
                      {t("offers.distance", {
                        km: formatDistance(offer.distance_m),
                      })}
                    </AppText>
                    <AppText variant="caption" tone="inkFaint">
                      {t("offers.expires", {
                        time: formatTime(offer.expires_at, locale),
                      })}
                    </AppText>
                  </View>
                </View>
                <View style={styles.actions}>
                  <Button
                    label={t("offers.accept")}
                    onPress={() => handleAccept(offer)}
                    loading={busy}
                    disabled={busy}
                    fullWidth={false}
                    style={styles.flex}
                  />
                  <Button
                    label={t("offers.decline")}
                    variant="secondary"
                    onPress={() => handleDecline(offer)}
                    disabled={busy}
                    fullWidth={false}
                    style={styles.flex}
                  />
                </View>
              </Card>
            );
          })}
        </View>
      ) : (
        <StateView
          kind="empty"
          title={t("offers.empty")}
          message={t("offers.emptyBody")}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.md,
  },
  card: {
    gap: spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
  },
  flex: {
    flex: 1,
  },
  actions: {
    flexDirection: "row",
    gap: spacing.md,
  },
});
