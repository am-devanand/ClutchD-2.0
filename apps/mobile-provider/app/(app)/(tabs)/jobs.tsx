import type { Booking } from "@clutchd/contracts";
import { asMobileError } from "@clutchd/mobile-core/api";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { JobCard } from "../../../src/components/job-card.tsx";
import { ScreenHeader } from "../../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import {
  fetchProviderJobs,
  updateJobStatus,
} from "../../../src/lib/providers-api.ts";
import { nextProviderAction } from "../../../src/lib/provider-workflow.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

export default function JobsScreen() {
  const { api } = useSession();
  const { t } = useI18n();

  const jobs = useApiResource(
    (signal) => fetchProviderJobs(api, signal),
    [api],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function advance(booking: Booking) {
    const action = nextProviderAction(booking.status);
    if (!action) return;
    setBusyId(booking.id);
    setActionError(null);
    try {
      await updateJobStatus(api, booking.id, action.status);
      jobs.reload();
    } catch (cause) {
      setActionError(t(messageKeyFor(asMobileError(cause))));
    } finally {
      setBusyId(null);
    }
  }

  const activeJobs = (jobs.data ?? []).filter(
    (booking) => nextProviderAction(booking.status) !== null,
  );
  const pastJobs = (jobs.data ?? []).filter(
    (booking) => nextProviderAction(booking.status) === null,
  );

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={jobs.refreshing}
          onRefresh={jobs.reload}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader title={t("jobs.title")} />

      {actionError ? (
        <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
          {actionError}
        </AppText>
      ) : null}

      {jobs.loading ? (
        <StateView kind="loading" title={t("common.loading")} />
      ) : jobs.error && !jobs.data ? (
        <StateView
          kind="error"
          title={t("jobs.loadError")}
          message={t(messageKeyFor(jobs.error))}
          actionLabel={t("common.retry")}
          onAction={jobs.reload}
        />
      ) : activeJobs.length === 0 && pastJobs.length === 0 ? (
        <StateView
          kind="empty"
          title={t("jobs.empty")}
          message={t("jobs.emptyBody")}
        />
      ) : (
        <>
          {activeJobs.length > 0 ? (
            <View style={styles.list}>
              {activeJobs.map((booking) => {
                const action = nextProviderAction(booking.status);
                return (
                  <JobCard
                    key={booking.id}
                    booking={booking}
                    actionLabel={action ? t(action.labelKey) : null}
                    onAction={
                      action ? () => advance(booking) : null
                    }
                    busy={busyId === booking.id}
                  />
                );
              })}
            </View>
          ) : null}

          {pastJobs.length > 0 ? (
            <View style={styles.section}>
              <AppText variant="heading">{t("provider.completedJobs")}</AppText>
              <View style={styles.list}>
                {pastJobs.map((booking) => (
                  <JobCard key={booking.id} booking={booking} />
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.md,
  },
  section: {
    gap: spacing.md,
  },
});
