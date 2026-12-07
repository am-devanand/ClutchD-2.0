import type { ProviderKind } from "@clutchd/contracts";
import { useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  TextField,
} from "@clutchd/mobile-core/ui";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { ScreenHeader } from "../../src/components/screen-header.tsx";
import {
  COIMBATORE_CENTRE,
  capabilityOptions,
} from "../../src/lib/capabilities.ts";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { createProvider } from "../../src/lib/providers-api.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../src/providers/provider-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function CapabilityScreen() {
  const router = useRouter();
  const { api } = useSession();
  const { t } = useI18n();
  const { reloadAsync } = useProviders();

  const [kind, setKind] = useState<ProviderKind>("virtual_garage");
  const [displayName, setDisplayName] = useState("");
  const [city, setCity] = useState("Coimbatore");
  const [phone, setPhone] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(
    null,
  );
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const create = useAsyncAction(async (signal) => {
    const location = coords ?? COIMBATORE_CENTRE;
    await createProvider(api, {
      kind,
      displayName,
      lat: location.lat,
      lon: location.lon,
      city,
      phone: phone || null,
      description: description || null,
      addressLine: address || null,
    }, signal);
    await reloadAsync();
    router.replace("/(app)");
  });

  async function useCurrentLocation() {
    setLocating(true);
    setLocationError(null);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setLocationError(t("capability.locationDenied"));
        return;
      }
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      setCoords({
        lat: position.coords.latitude,
        lon: position.coords.longitude,
      });
    } catch {
      setLocationError(t("capability.locationDenied"));
    } finally {
      setLocating(false);
    }
  }

  function handleCreate() {
    setFormError(null);
    if (!displayName.trim() || (!coords && !city.trim())) {
      setFormError(t("capability.required"));
      return;
    }
    create.run();
  }

  return (
    <Screen>
      <ScreenHeader
        title={t("capability.title")}
        subtitle={t("capability.subtitle")}
        right={
          <Button
            label={t("common.close")}
            variant="ghost"
            fullWidth={false}
            onPress={() => router.back()}
          />
        }
      />

      <View style={styles.options}>
        {capabilityOptions.map((option) => {
          const selected = kind === option.kind;
          return (
            <Pressable
              key={option.kind}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => setKind(option.kind)}
              style={[styles.option, selected ? styles.optionSelected : null]}
            >
              <View style={styles.optionHeader}>
                <AppText variant="bodyStrong">{t(option.labelKey)}</AppText>
                {option.recommended ? (
                  <AppText variant="overline" tone="electric">
                    {t("capability.recommended").toUpperCase()}
                  </AppText>
                ) : null}
              </View>
              <AppText variant="caption" tone="inkSoft">
                {t(option.bodyKey)}
              </AppText>
            </Pressable>
          );
        })}
      </View>

      <Card style={styles.form}>
        <TextField
          label={t("capability.displayName")}
          value={displayName}
          onChangeText={setDisplayName}
          autoCapitalize="words"
          placeholder="Sri Balaji Auto Care"
        />
        <TextField
          label={t("capability.city")}
          value={city}
          onChangeText={setCity}
          autoCapitalize="words"
        />
        <TextField
          label={`${t("capability.phone")} (${t("common.optional")})`}
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          autoComplete="tel"
        />
        <TextField
          label={`${t("capability.address")} (${t("common.optional")})`}
          value={address}
          onChangeText={setAddress}
          autoCapitalize="sentences"
        />
        <TextField
          label={`${t("capability.description")} (${t("common.optional")})`}
          value={description}
          onChangeText={setDescription}
          multiline
          numberOfLines={3}
          style={styles.multiline}
        />

        <View style={styles.location}>
          <AppText variant="label">{t("capability.location")}</AppText>
          <AppText variant="caption" tone="inkSoft">
            {coords
              ? `${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`
              : t("capability.locationHint")}
          </AppText>
          <View style={styles.locationActions}>
            <Button
              label={
                locating
                  ? t("capability.locating")
                  : t("capability.useLocation")
              }
              variant="secondary"
              fullWidth={false}
              loading={locating}
              disabled={locating}
              onPress={useCurrentLocation}
            />
            <Button
              label={t("capability.useCoimbatore")}
              variant="ghost"
              fullWidth={false}
              onPress={() => setCoords({ ...COIMBATORE_CENTRE })}
            />
          </View>
          {locationError ? (
            <AppText variant="caption" tone="danger">
              {locationError}
            </AppText>
          ) : null}
        </View>

        {formError ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {formError}
          </AppText>
        ) : null}
        {create.error ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {t(messageKeyFor(create.error))}
          </AppText>
        ) : null}

        <Button
          label={
            create.loading ? t("capability.creating") : t("capability.create")
          }
          onPress={handleCreate}
          loading={create.loading}
          disabled={create.loading}
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  options: {
    gap: spacing.sm,
  },
  option: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  optionSelected: {
    borderColor: colors.electric,
    backgroundColor: colors.ice,
  },
  optionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  form: {
    gap: spacing.md,
  },
  multiline: {
    minHeight: 88,
    textAlignVertical: "top",
  },
  location: {
    gap: spacing.sm,
  },
  locationActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
});
