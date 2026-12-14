import type { Booking } from "@clutchd/contracts";
import { asMobileError } from "@clutchd/mobile-core/api";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { JobCard } from "../../../src/components/job-card.tsx";
import { ScreenHeader } from "../../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import {
  fetchProviderJobs,
  updateJobStatus,
} from "../../../src/lib/providers-api.ts";
import {
  isActiveJob,
  jobListAction,
  jobListNote,
} from "../../../src/lib/provider-workflow.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

export default function JobsScreen() {
  const { api } = useSession();
  const { t } = useI18n();
  const router = useRouter();

  const jobs = useApiResource(
    (signal) => fetchProviderJobs(api, signal),
    [api],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Returning from the detail screen must show a freshly finalized invoice and
  // a booking that moved out of the active list.
  const reloadJobs = jobs.reload;
  useFocusEffect(
    useCallback(() => {
      reloadJobs();
    }, [reloadJobs]),
  );

  async function advance(booking: Booking, status: "en_route" | "in_progress") {
    setBusyId(booking.id);
    setActionError(null);
    try {
      await updateJobStatus(api, booking.id, status);
      jobs.reload();
    } catch (cause) {
      setActionError(t(messageKeyFor(asMobileError(cause))));
    } finally {
      setBusyId(null);
    }
  }

  function openJob(bookingId: string) {
    router.push(`/job/${bookingId}`);
  }

  function handleAction(booking: Booking) {
    const action = jobListAction(booking);
    if (!action) return;
    if (action.kind === "status") {
      if (action.nextStatus) void advance(booking, action.nextStatus);
      return;
    }
    // Invoice creation/viewing happens on the detail screen; the list never
    // mutates an in_progress or payment_pending booking.
    openJob(booking.id);
  }

  const allJobs = jobs.data ?? [];
  const activeJobs = allJobs.filter((booking) => isActiveJob(booking.status));
  const pastJobs = allJobs.filter((booking) => !isActiveJob(booking.status));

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
                const action = jobListAction(booking);
                const noteKey = jobListNote(booking);
                return (
                  <JobCard
                    key={booking.id}
                    booking={booking}
                    actionLabel={action ? t(action.labelKey) : null}
                    actionHint={action ? t(action.hintKey) : null}
                    onAction={action ? () => handleAction(booking) : null}
                    onPress={() => openJob(booking.id)}
                    note={noteKey ? t(noteKey) : null}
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
                  <JobCard
                    key={booking.id}
                    booking={booking}
                    onPress={() => openJob(booking.id)}
                  />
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
