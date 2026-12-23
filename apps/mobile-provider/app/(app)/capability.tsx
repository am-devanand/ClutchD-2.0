import type { ProviderKind } from "@clutchd/contracts";
import { getExpertise, labelFor, serviceCategories } from "@clutchd/domain";
import { useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Badge,
  Button,
  Card,
  Screen,
  TextField,
} from "@clutchd/mobile-core/ui";
import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";

import { ScreenHeader } from "../../src/components/screen-header.tsx";
import {
  COIMBATORE_CENTRE,
  capabilityOptions,
  expertiseForServices,
  expertiseForUpdate,
  parseVehicleCapacity,
  unknownExpertiseIds,
  unknownServiceIds,
  vgFormValues,
} from "../../src/lib/capabilities.ts";
import { messageKeyFor } from "../../src/lib/errors.ts";
import {
  createProvider,
  updateProviderProfile,
} from "../../src/lib/providers-api.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../src/providers/provider-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function CapabilityScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ providerId?: string | string[] }>();
  const providerId = Array.isArray(params.providerId)
    ? params.providerId[0]
    : params.providerId;
  const editing = Boolean(providerId);

  const { api } = useSession();
  const { t, locale } = useI18n();
  const {
    providers,
    loading: providersLoading,
    reloadAsync,
  } = useProviders();

  const existing = editing
    ? (providers.find((item) => item.id === providerId) ?? null)
    : null;

  const [kind, setKind] = useState<ProviderKind>("virtual_garage");
  const [displayName, setDisplayName] = useState("");
  const [city, setCity] = useState("Coimbatore");
  const [phone, setPhone] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [services, setServices] = useState<string[]>(() =>
    existing ? [...existing.services] : [],
  );
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(
    null,
  );
  const [locationChanged, setLocationChanged] = useState(false);
  const [vgCapacity, setVgCapacity] = useState("0");
  const [accessHours, setAccessHours] = useState("");
  const [pickupAvailable, setPickupAvailable] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Seed the selection once the saved profile arrives (a cold start or a deep
  // link can open this screen before the provider list has loaded).
  const seeded = useRef(false);
  useEffect(() => {
    if (!editing || seeded.current || !existing) return;
    seeded.current = true;
    setKind(existing.kind);
    setServices([...existing.services]);
    setDisplayName(existing.display_name);
    setCity(existing.city);
    setPhone(existing.phone ?? "");
    setDescription(existing.description ?? "");
    setAddress(existing.address_line ?? "");
    setCoords({ lat: existing.base_lat, lon: existing.base_lon });
    const vg = vgFormValues(existing);
    setVgCapacity(vg.capacityText);
    setAccessHours(vg.accessHours);
    setPickupAvailable(vg.pickupAvailable);
  }, [editing, existing]);

  const derivedExpertise = expertiseForServices(services);
  const isVirtualGarage = (editing ? existing?.kind : kind) === "virtual_garage";

  const create = useAsyncAction(async (signal) => {
    const location = coords ?? COIMBATORE_CENTRE;
    const capacity = parseVehicleCapacity(vgCapacity);
    await createProvider(
      api,
      {
        kind,
        displayName,
        lat: location.lat,
        lon: location.lon,
        city,
        phone: phone || null,
        description: description || null,
        addressLine: address || null,
        expertise: derivedExpertise,
        services,
        storageCapacity:
          kind === "virtual_garage" && capacity.ok ? capacity.value : undefined,
        accessHours: kind === "virtual_garage" ? accessHours.trim() || null : undefined,
        pickupAvailable: kind === "virtual_garage" ? pickupAvailable : undefined,
      },
      signal,
    );
    await reloadAsync();
    router.replace("/(app)");
  });

  const update = useAsyncAction(async (signal) => {
    if (!providerId) return;
    const capacity = parseVehicleCapacity(vgCapacity);
    // Keep expertise the provider already declared; only add what the newly
    // selected services imply. The server unions the two lists as well.
    // Business fields were seeded from the saved profile, so sending the
    // current form values preserves anything the user did not change.
    // Coordinates are sent only when the user explicitly re-picked a
    // location, so an ordinary edit can never reset them.
    await updateProviderProfile(
      api,
      providerId,
      {
        displayName,
        city,
        addressLine: address,
        phone,
        description,
        ...(locationChanged && coords
          ? { lat: coords.lat, lon: coords.lon }
          : {}),
        services,
        expertise: expertiseForUpdate(existing?.expertise ?? [], services),
        ...(isVirtualGarage && capacity.ok
          ? {
              storageCapacity: capacity.value,
              accessHours: accessHours.trim() || null,
              pickupAvailable,
            }
          : {}),
      },
      signal,
    );
    await reloadAsync();
    router.back();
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
      setLocationChanged(true);
    } catch {
      setLocationError(t("capability.locationDenied"));
    } finally {
      setLocating(false);
    }
  }

  function toggleService(serviceId: string) {
    setServices((current) =>
      current.includes(serviceId)
        ? current.filter((item) => item !== serviceId)
        : [...current, serviceId],
    );
  }

  /** Block a submission that the API would reject, before it leaves the device. */
  function validationError(): string | null {
    if (services.length === 0) return t("capability.servicesRequired");
    if (unknownServiceIds(services).length > 0) {
      return t("capability.servicesUnknown");
    }
    if (unknownExpertiseIds(derivedExpertise).length > 0) {
      return t("capability.expertiseUnknown");
    }
    if (!editing && (!displayName.trim() || (!coords && !city.trim()))) {
      return t("capability.required");
    }
    if (isVirtualGarage) {
      if (!parseVehicleCapacity(vgCapacity).ok) {
        return t("capability.capacityInvalid");
      }
      if (accessHours.trim().length > 80) {
        return t("capability.accessHoursTooLong");
      }
    }
    return null;
  }

  function handleSubmit() {
    setFormError(null);
    const problem = validationError();
    if (problem) {
      setFormError(problem);
      return;
    }
    if (editing) update.run();
    else create.run();
  }

  if (editing && !existing) {
    return (
      <Screen>
        <ScreenHeader
          title={t("capability.editTitle")}
          right={
            <Button
              label={t("common.close")}
              variant="ghost"
              fullWidth={false}
              onPress={() => router.back()}
            />
          }
        />
        <Card style={styles.form}>
          <AppText variant="body" tone="inkSoft">
            {providersLoading
              ? t("capability.loadingProfile")
              : t("capability.notFound")}
          </AppText>
        </Card>
      </Screen>
    );
  }

  const action = editing ? update : create;

  return (
    <Screen>
      <ScreenHeader
        title={editing ? t("capability.editTitle") : t("capability.title")}
        subtitle={
          editing ? t("capability.editSubtitle") : t("capability.subtitle")
        }
        right={
          <Button
            label={t("common.close")}
            variant="ghost"
            fullWidth={false}
            onPress={() => router.back()}
          />
        }
      />

      {editing && existing ? (
        <Card style={styles.form}>
          <AppText variant="heading">{existing.display_name}</AppText>
          <Badge
            label={t(
              capabilityOptions.find((option) => option.kind === existing.kind)
                ?.labelKey ?? "capability.virtual_garage",
            )}
            status={existing.status}
          />
        </Card>
      ) : (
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
      )}

      <Card style={styles.form}>
        <AppText variant="heading">{t("capability.servicesTitle")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {t("capability.servicesHint")}
        </AppText>
        {serviceCategories.map((category) => (
          <View key={category.id} style={styles.section}>
            <AppText variant="label" tone="inkSoft">
              {labelFor(category, locale)}
            </AppText>
            <View style={styles.chips}>
              {category.services.map((service) => {
                const selected = services.includes(service.id);
                const label = labelFor(service, locale);
                return (
                  <Pressable
                    key={service.id}
                    accessibilityRole="checkbox"
                    accessibilityLabel={label}
                    accessibilityState={{ checked: selected }}
                    onPress={() => toggleService(service.id)}
                    testID={`service-${service.id}`}
                    style={[styles.chip, selected ? styles.chipSelected : null]}
                  >
                    <AppText variant="caption">{label}</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </Card>

      <Card style={styles.form}>
        <AppText variant="heading">{t("capability.expertiseTitle")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {t("capability.expertiseHint")}
        </AppText>
        {derivedExpertise.length > 0 ? (
          <View style={styles.chips}>
            {derivedExpertise.map((expertiseId) => {
              const expertise = getExpertise(expertiseId);
              return (
                <View
                  key={expertiseId}
                  style={[styles.chip, styles.chipDerived]}
                  testID={`expertise-${expertiseId}`}
                >
                  <AppText variant="caption">
                    {expertise ? labelFor(expertise, locale) : expertiseId}
                  </AppText>
                </View>
              );
            })}
          </View>
        ) : (
          <AppText variant="caption" tone="inkFaint">
            {t("capability.expertiseEmpty")}
          </AppText>
        )}
      </Card>

      {(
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
                onPress={() => {
                  setCoords({ ...COIMBATORE_CENTRE });
                  setLocationChanged(true);
                }}
              />
            </View>
            {locationError ? (
              <AppText variant="caption" tone="danger">
                {locationError}
              </AppText>
            ) : null}
          </View>
        </Card>
      )}

      {isVirtualGarage ? (
        <Card style={styles.form}>
          <AppText variant="heading">{t("capability.virtualGarageTitle")}</AppText>
          <TextField
            label={t("capability.storageCapacity")}
            value={vgCapacity}
            onChangeText={setVgCapacity}
            keyboardType="number-pad"
            placeholder="0"
            testID="vg-storage-capacity"
          />
          <AppText variant="caption" tone="inkSoft">
            {t("capability.storageCapacityHint")}
          </AppText>
          <TextField
            label={t("capability.accessHours")}
            value={accessHours}
            onChangeText={setAccessHours}
            autoCapitalize="none"
            placeholder={t("capability.accessHoursHint")}
            testID="vg-access-hours"
          />
          <View style={styles.pickupRow}>
            <AppText variant="label">{t("capability.pickupAvailable")}</AppText>
            <Switch
              value={pickupAvailable}
              onValueChange={setPickupAvailable}
              accessibilityLabel={t("capability.pickupAvailable")}
              testID="vg-pickup-available"
            />
          </View>
        </Card>
      ) : null}

      <Card style={styles.form}>
        {formError ? (
          <AppText
            variant="caption"
            tone="danger"
            accessibilityLiveRegion="polite"
          >
            {formError}
          </AppText>
        ) : null}
        {action.error ? (
          <AppText
            variant="caption"
            tone="danger"
            accessibilityLiveRegion="polite"
          >
            {t(messageKeyFor(action.error))}
          </AppText>
        ) : null}

        <Button
          label={
            action.loading
              ? editing
                ? t("capability.saving")
                : t("capability.creating")
              : editing
                ? t("capability.save")
                : t("capability.create")
          }
          onPress={handleSubmit}
          loading={action.loading}
          disabled={action.loading}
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
  section: {
    gap: spacing.sm,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  chip: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  chipSelected: {
    borderColor: colors.electric,
    backgroundColor: colors.electricSoft,
  },
  chipDerived: {
    borderColor: colors.line,
    backgroundColor: colors.ice,
  },
  multiline: {
    minHeight: 88,
    textAlignVertical: "top",
  },
  location: {
    gap: spacing.sm,
  },
  pickupRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  locationActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
});
