import { providerKindLabel, providerStatusLabel } from "@clutchd/domain";
import { useApiResource, useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Badge,
  Button,
  Card,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback } from "react";
import { RefreshControl, StyleSheet, Switch, View } from "react-native";

import { LanguageToggle } from "../../../src/components/language-toggle.tsx";
import { ScreenHeader } from "../../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import {
  fetchKyc,
  fetchOffers,
  fetchProviderJobs,
  updateAvailability,
} from "../../../src/lib/providers-api.ts";
import { countActiveJobs } from "../../../src/lib/provider-workflow.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../../src/providers/provider-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

export default function DashboardScreen() {
  const { api, snapshot } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();
  const {
    activeProvider,
    providers,
    loading: providersLoading,
    error: providersError,
    reload: reloadProviders,
    reloadAsync,
  } = useProviders();

  const offers = useApiResource(
    (signal) => fetchOffers(api, signal),
    [api],
  );
  const jobs = useApiResource(
    (signal) => fetchProviderJobs(api, signal),
    [api],
  );
  const kyc = useApiResource(
    (signal) =>
      activeProvider
        ? fetchKyc(api, activeProvider.id, signal)
        : Promise.resolve([]),
    [api, activeProvider?.id],
  );

  const availability = useAsyncAction(async (signal, next: boolean) => {
    if (!activeProvider) return;
    await updateAvailability(api, activeProvider.id, next, signal);
    await reloadAsync();
  });

  const firstName = snapshot.user?.fullName?.trim().split(/\s+/)[0] ?? "";
  const offersCount = offers.data?.length ?? 0;
  const activeJobs = countActiveJobs(
    (jobs.data ?? []).map((booking) => booking.status),
  );
  const completedJobs = (jobs.data ?? []).filter(
    (booking) => booking.status === "completed",
  ).length;

  const latestKyc = kyc.data?.[0] ?? null;

  const reloadAll = useCallback(() => {
    reloadProviders();
    offers.reload();
    jobs.reload();
    kyc.reload();
  }, [reloadProviders, offers.reload, jobs.reload, kyc.reload]);

  // Jobs and invoices change elsewhere (detail screen, another device); refresh
  // the counters whenever the dashboard regains focus.
  useFocusEffect(
    useCallback(() => {
      reloadAll();
    }, [reloadAll]),
  );

  const loadError = providersError ?? offers.error ?? jobs.error;

  if (!providersLoading && providers.length === 0) {
    return (
      <Screen
        refreshControl={
          <RefreshControl
            refreshing={providersLoading}
            onRefresh={reloadAll}
            tintColor={colors.electric}
          />
        }
      >
        <ScreenHeader title={t("tabs.home")} right={<LanguageToggle />} />
        <Card style={styles.section}>
          <AppText variant="heading">{t("capability.title")}</AppText>
          <AppText variant="body" tone="inkSoft">
            {t("capability.subtitle")}
          </AppText>
          <Button
            label={t("provider.addCapability")}
            onPress={() => router.push("/(app)/capability")}
          />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={
            offers.refreshing || jobs.refreshing || providersLoading
          }
          onRefresh={reloadAll}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader
        title={t("provider.greeting", { name: firstName || "there" })}
        subtitle={
          activeProvider
            ? providerKindLabel(activeProvider.kind, locale)
            : undefined
        }
        right={<LanguageToggle />}
      />

      {providersLoading ? (
        <StateView kind="loading" title={t("provider.loading")} />
      ) : loadError && !offers.data && !jobs.data ? (
        <StateView
          kind="error"
          title={t("provider.loadError")}
          message={t(messageKeyFor(loadError))}
          actionLabel={t("common.retry")}
          onAction={reloadAll}
        />
      ) : (
        <>
          {activeProvider ? (
            <Card style={styles.section}>
              <View style={styles.row}>
                <View style={styles.flex}>
                  <AppText variant="bodyStrong">
                    {activeProvider.display_name}
                  </AppText>
                  <AppText variant="caption" tone="inkSoft">
                    {activeProvider.city} ·{" "}
                    {providerStatusLabel(activeProvider.status, locale)}
                  </AppText>
                </View>
                <Badge
                  label={t(
                    activeProvider.available
                      ? "provider.available"
                      : "provider.unavailable",
                  )}
                  status={activeProvider.available ? "verified" : "pending"}
                />
              </View>

              <View style={styles.row}>
                <View style={styles.flex}>
                  <AppText variant="label">{t("provider.availability")}</AppText>
                  {availability.error ? (
                    <AppText
                      variant="caption"
                      tone="danger"
                      accessibilityLiveRegion="polite"
                    >
                      {t(messageKeyFor(availability.error))}
                    </AppText>
                  ) : null}
                </View>
                <Switch
                  accessibilityLabel={t("provider.availability")}
                  value={activeProvider.available}
                  disabled={availability.loading}
                  onValueChange={(next) => {
                    availability.run(next);
                  }}
                  trackColor={{ true: colors.electric, false: colors.lineStrong }}
                  thumbColor={colors.surface}
                />
              </View>
            </Card>
          ) : null}

          <View style={styles.statsRow}>
            <Card style={styles.stat}>
              <AppText variant="display">{offersCount}</AppText>
              <AppText variant="caption" tone="inkSoft">
                {t("provider.offersCount")}
              </AppText>
            </Card>
            <Card style={styles.stat}>
              <AppText variant="display">{activeJobs}</AppText>
              <AppText variant="caption" tone="inkSoft">
                {t("provider.activeJobs")}
              </AppText>
            </Card>
            <Card style={styles.stat}>
              <AppText variant="display">{completedJobs}</AppText>
              <AppText variant="caption" tone="inkSoft">
                {t("provider.completedJobs")}
              </AppText>
            </Card>
          </View>

          <Card style={styles.section}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <AppText variant="heading">{t("provider.kyc")}</AppText>
                <AppText variant="caption" tone="inkSoft">
                  {latestKyc
                    ? latestKyc.status === "approved" || latestKyc.status === "verified"
                      ? t("provider.kycVerified")
                      : t("provider.kycPending")
                    : t("provider.kycMissing")}
                </AppText>
              </View>
              <Badge
                label={
                  latestKyc
                    ? latestKyc.status === "approved" || latestKyc.status === "verified"
                      ? t("provider.kycVerified")
                      : t("provider.kycPending")
                    : t("provider.kycMissing")
                }
                status={latestKyc?.status ?? "pending"}
              />
            </View>
          </Card>

          <Card style={styles.section}>
            <AppText variant="heading">
              {t("provider.virtualGarage")}
            </AppText>
            <AppText variant="body" tone="inkSoft">
              {t("provider.virtualGarageBody")}
            </AppText>
            <View style={styles.actions}>
              <Button
                label={t("provider.viewOffers")}
                onPress={() => router.push("/(app)/(tabs)/offers")}
              />
              <Button
                label={t("provider.viewJobs")}
                variant="secondary"
                onPress={() => router.push("/(app)/(tabs)/jobs")}
              />
            </View>
          </Card>

          <Card style={styles.section}>
            <AppText variant="heading">{t("provider.offersCount")}</AppText>
            {offers.data && offers.data.length > 0 ? (
              <AppText variant="body" tone="inkSoft">
                {t("provider.offersCount")}: {offers.data.length}
              </AppText>
            ) : (
              <AppText variant="body" tone="inkSoft">
                {t("provider.noOffersBody")}
              </AppText>
            )}
          </Card>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.md,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  flex: {
    flex: 1,
    gap: 2,
  },
  statsRow: {
    flexDirection: "row",
    gap: spacing.md,
  },
  stat: {
    flex: 1,
    alignItems: "center",
    gap: spacing.xs,
    borderRadius: radius.lg,
  },
  actions: {
    gap: spacing.sm,
  },
});
