import Constants from "expo-constants";
import {
  getExpertise,
  getService,
  labelFor,
  providerKindLabel,
  providerStatusLabel,
} from "@clutchd/domain";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Badge,
  Button,
  Card,
  ListRow,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { LanguageToggle } from "../../../src/components/language-toggle.tsx";
import { ScreenHeader } from "../../../src/components/screen-header.tsx";
import { initials } from "@clutchd/mobile-core/format";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import { enablePushNotifications } from "../../../src/lib/push.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../../src/providers/provider-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

type PushState = "idle" | "working" | "enabled" | "denied" | "unavailable";

export default function AccountScreen() {
  const { api, snapshot, signOut } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();
  const {
    providers,
    activeProvider,
    setActiveProviderId,
    loading,
    error,
    reload,
  } = useProviders();
  const [pushState, setPushState] = useState<PushState>("idle");

  const user = snapshot.user;

  async function handleEnablePush() {
    setPushState("working");
    const outcome = await enablePushNotifications(api);
    if (outcome.status === "registered") setPushState("enabled");
    else if (outcome.status === "denied") setPushState("denied");
    else setPushState("unavailable");
  }

  function confirmSignOut() {
    Alert.alert(t("account.signOut"), t("account.signOutConfirm"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("account.signOut"),
        style: "destructive",
        onPress: () => {
          signOut().catch(() => {
            // Local state is cleared even when server revocation fails.
          });
        },
      },
    ]);
  }

  if (loading) {
    return (
      <Screen scroll={false}>
        <StateView kind="loading" title={t("common.loading")} />
      </Screen>
    );
  }

  if (error && !activeProvider) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("provider.loadError")}
          message={t(messageKeyFor(error))}
          actionLabel={t("common.retry")}
          onAction={reload}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenHeader title={t("account.title")} />

      {user ? (
        <Card style={styles.section}>
          <View style={styles.identity}>
            <View style={styles.avatar}>
              <AppText variant="heading" tone="white">
                {initials(user.fullName)}
              </AppText>
            </View>
            <View style={styles.identityText}>
              <AppText variant="bodyStrong">{user.fullName}</AppText>
              <AppText variant="caption" tone="inkSoft">
                {user.email}
              </AppText>
            </View>
          </View>
        </Card>
      ) : null}

      {activeProvider ? (
        <Card style={styles.section}>
          <View style={styles.row}>
            <View style={styles.flex}>
              <AppText variant="heading">
                {activeProvider.display_name}
              </AppText>
              <AppText variant="caption" tone="inkSoft">
                {t("account.business")}
              </AppText>
            </View>
            <Badge
              label={providerStatusLabel(activeProvider.status, locale)}
              status={activeProvider.status}
            />
          </View>
          <View style={styles.metaGrid}>
            <View style={styles.meta}>
              <AppText variant="caption" tone="inkFaint">
                {t("account.kind")}
              </AppText>
              <AppText variant="bodyStrong">
                {providerKindLabel(activeProvider.kind, locale)}
              </AppText>
            </View>
            <View style={styles.meta}>
              <AppText variant="caption" tone="inkFaint">
                {t("account.verification")}
              </AppText>
              <AppText variant="bodyStrong">
                {activeProvider.verified
                  ? t("provider.kycVerified")
                  : t("provider.kycPending")}
              </AppText>
            </View>
            <View style={styles.meta}>
              <AppText variant="caption" tone="inkFaint">
                {t("account.rating")}
              </AppText>
              <AppText variant="bodyStrong">
                {activeProvider.rating_count > 0
                  ? `${activeProvider.rating.toFixed(1)} (${activeProvider.rating_count})`
                  : "—"}
              </AppText>
            </View>
          </View>

          {activeProvider.kind === "virtual_garage" &&
          activeProvider.virtual_garage_details ? (
            <View style={styles.section}>
              <AppText variant="caption" tone="inkFaint">
                {t("capability.virtualGarageTitle")}
              </AppText>
              <View style={styles.metaGrid}>
                <View style={styles.meta}>
                  <AppText variant="caption" tone="inkFaint">
                    {t("capability.storageCapacity")}
                  </AppText>
                  <AppText variant="bodyStrong">
                    {activeProvider.virtual_garage_details.storage_capacity}
                  </AppText>
                </View>
                <View style={styles.meta}>
                  <AppText variant="caption" tone="inkFaint">
                    {t("capability.accessHours")}
                  </AppText>
                  <AppText variant="bodyStrong">
                    {activeProvider.virtual_garage_details.access_hours ?? "—"}
                  </AppText>
                </View>
                <View style={styles.meta}>
                  <AppText variant="caption" tone="inkFaint">
                    {t("capability.pickupAvailable")}
                  </AppText>
                  <AppText variant="bodyStrong">
                    {activeProvider.virtual_garage_details.pickup_available
                      ? t("capability.yes")
                      : t("capability.no")}
                  </AppText>
                </View>
              </View>
              <Button
                label={t("account.editProfile")}
                variant="secondary"
                onPress={() =>
                  router.push({
                    pathname: "/(app)/capability",
                    params: { providerId: activeProvider.id },
                  })
                }
              />
            </View>
          ) : null}

          <View style={styles.section}>
            <AppText variant="caption" tone="inkFaint">
              {t("account.services")}
            </AppText>
            {activeProvider.services.length > 0 ? (
              <>
                <View style={styles.chips}>
                  {activeProvider.services.map((serviceId) => {
                    const service = getService(serviceId);
                    return (
                      <View key={serviceId} style={styles.chip}>
                        <AppText variant="caption">
                          {service ? labelFor(service, locale) : serviceId}
                        </AppText>
                      </View>
                    );
                  })}
                </View>
                {activeProvider.expertise.length > 0 ? (
                  <AppText variant="caption" tone="inkSoft">
                    {t("account.expertise")}:{" "}
                    {activeProvider.expertise
                      .map((expertiseId) => {
                        const expertise = getExpertise(expertiseId);
                        return expertise
                          ? labelFor(expertise, locale)
                          : expertiseId;
                      })
                      .join(", ")}
                  </AppText>
                ) : null}
              </>
            ) : (
              <AppText variant="body" tone="inkSoft">
                {t("account.servicesEmpty")}
              </AppText>
            )}
            <Button
              label={t("account.editServices")}
              variant="secondary"
              onPress={() =>
                router.push({
                  pathname: "/(app)/capability",
                  params: { providerId: activeProvider.id },
                })
              }
            />
          </View>
        </Card>
      ) : (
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
      )}

      {providers.length > 1 ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("account.switchProfile")}</AppText>
          <View style={styles.list}>
            {providers.map((provider) => (
              <ListRow
                key={provider.id}
                title={provider.display_name}
                subtitle={providerKindLabel(provider.kind, locale)}
                meta={provider.city}
                trailing={
                  provider.id === activeProvider?.id ? (
                    <Badge label={t("provider.available")} status="verified" />
                  ) : undefined
                }
                onPress={() => setActiveProviderId(provider.id)}
              />
            ))}
          </View>
        </Card>
      ) : null}

      <Card style={styles.section}>
        <AppText variant="heading">{t("kyc.title")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {t("kyc.subtitle")}
        </AppText>
        <Button
          label={t("kyc.submit")}
          variant="secondary"
          disabled={!activeProvider}
          onPress={() => router.push("/(app)/kyc")}
        />
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.language")}</AppText>
        <LanguageToggle />
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.notifications")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {pushState === "enabled"
            ? t("account.notificationsEnabled")
            : pushState === "denied"
              ? t("account.notificationsDenied")
              : pushState === "unavailable"
                ? t("account.notificationsUnavailable")
                : t("account.enableNotifications")}
        </AppText>
        <Button
          label={t("account.enableNotifications")}
          variant="secondary"
          onPress={handleEnablePush}
          loading={pushState === "working"}
          disabled={pushState === "working"}
        />
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.deleteAccount")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {t("account.deleteAccountNote")}
        </AppText>
      </Card>

      <Button
        label={t("account.signOut")}
        variant="danger"
        onPress={confirmSignOut}
      />

      <AppText variant="caption" tone="inkFaint" align="center">
        {t("account.version", {
          version: Constants.expoConfig?.version ?? "0.1.0",
        })}
      </AppText>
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
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.royal,
    alignItems: "center",
    justifyContent: "center",
  },
  identityText: {
    flex: 1,
    gap: 2,
  },
  metaGrid: {
    flexDirection: "row",
    gap: spacing.md,
  },
  meta: {
    flex: 1,
    gap: 2,
  },
  list: {
    gap: spacing.sm,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  chip: {
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.ice,
  },
});
