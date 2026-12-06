import type { Vehicle } from "@clutchd/contracts";
import { isValidIndianPlate } from "@clutchd/domain";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  StateView,
  TextField,
} from "@clutchd/mobile-core/ui";
import { useApiResource, useAsyncAction } from "@clutchd/mobile-core/hooks";
import { useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { ScreenHeader } from "../../src/components/screen-header.tsx";
import { VehicleCard } from "../../src/components/vehicle-card.tsx";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function VehiclesScreen() {
  const { api } = useSession();
  const { t } = useI18n();

  const vehicles = useApiResource(
    (signal) => api.get<Vehicle[]>("/api/v1/vehicles", { signal }),
    [],
  );

  const [showForm, setShowForm] = useState(false);
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [plate, setPlate] = useState("");
  const [nickname, setNickname] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const create = useAsyncAction(async (signal) => {
    await api.post<Vehicle>("/api/v1/vehicles", {
      signal,
      body: {
        make: make.trim(),
        model: model.trim(),
        plate: plate.trim().toUpperCase(),
        nickname: nickname.trim() || null,
      },
    });
    setMake("");
    setModel("");
    setPlate("");
    setNickname("");
    setShowForm(false);
    setSaved(true);
    vehicles.reload();
  });

  function handleAdd() {
    setFormError(null);
    setSaved(false);
    if (!make.trim() || !model.trim()) {
      setFormError(t("errors.validation_error"));
      return;
    }
    if (!isValidIndianPlate(plate)) {
      setFormError(t("vehicles.plateInvalid"));
      return;
    }
    create.run();
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={vehicles.refreshing}
          onRefresh={vehicles.reload}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader
        title={t("vehicles.title")}
        subtitle={t("vehicles.emptyBody")}
        right={
          <Button
            label={showForm ? t("common.cancel") : t("vehicles.add")}
            variant="ghost"
            fullWidth={false}
            onPress={() => {
              setShowForm((value) => !value);
              setFormError(null);
            }}
          />
        }
      />

      {showForm ? (
        <Card style={styles.form}>
          <TextField
            label={t("vehicles.make")}
            value={make}
            onChangeText={setMake}
            autoCapitalize="words"
            placeholder="Maruti Suzuki"
          />
          <TextField
            label={t("vehicles.model")}
            value={model}
            onChangeText={setModel}
            autoCapitalize="words"
            placeholder="Swift"
          />
          <TextField
            label={t("vehicles.plate")}
            value={plate}
            onChangeText={setPlate}
            autoCapitalize="characters"
            autoCorrect={false}
            hint={t("vehicles.plateHint")}
            placeholder="TN 38 AB 1234"
          />
          <TextField
            label={`${t("vehicles.nickname")} (${t("common.optional")})`}
            value={nickname}
            onChangeText={setNickname}
          />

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
            label={t("vehicles.save")}
            onPress={handleAdd}
            loading={create.loading}
            disabled={create.loading}
          />
        </Card>
      ) : null}

      {saved ? (
        <AppText variant="caption" tone="ok" accessibilityLiveRegion="polite">
          {t("vehicles.added")}
        </AppText>
      ) : null}

      {vehicles.loading ? (
        <StateView kind="loading" title={t("common.loading")} />
      ) : vehicles.error && !vehicles.data ? (
        <StateView
          kind="error"
          title={t("vehicles.loadError")}
          message={t(messageKeyFor(vehicles.error))}
          actionLabel={t("common.retry")}
          onAction={vehicles.reload}
        />
      ) : vehicles.data && vehicles.data.length > 0 ? (
        <View style={styles.list}>
          {vehicles.data.map((vehicle) => (
            <VehicleCard key={vehicle.id} vehicle={vehicle} />
          ))}
        </View>
      ) : (
        <StateView
          kind="empty"
          title={t("vehicles.empty")}
          message={t("vehicles.emptyBody")}
          actionLabel={showForm ? undefined : t("vehicles.add")}
          onAction={showForm ? undefined : () => setShowForm(true)}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: spacing.md,
  },
  list: {
    gap: spacing.md,
  },
});
