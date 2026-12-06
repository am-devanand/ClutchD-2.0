import {
  kycDocumentTypeLabel,
  kycStatusLabel,
  taxonomy,
} from "@clutchd/domain";
import { useApiResource, useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Badge,
  Button,
  Card,
  Screen,
  StateView,
  TextField,
} from "@clutchd/mobile-core/ui";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { ScreenHeader } from "../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { fetchKyc, submitKyc } from "../../src/lib/providers-api.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../src/providers/provider-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function KycScreen() {
  const router = useRouter();
  const { api } = useSession();
  const { t, locale } = useI18n();
  const { activeProvider } = useProviders();

  const providerId = activeProvider?.id ?? null;
  const kyc = useApiResource(
    (signal) =>
      providerId ? fetchKyc(api, providerId, signal) : Promise.resolve([]),
    [api, providerId],
  );

  const [documentType, setDocumentType] = useState("aadhaar");
  const [identifier, setIdentifier] = useState("");
  const [localFile, setLocalFile] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const submit = useAsyncAction(async (signal) => {
    if (!providerId) return;
    await submitKyc(api, providerId, documentType, identifier, signal);
    setIdentifier("");
    setLocalFile(null);
    kyc.reload();
  });

  async function pickFromCamera() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return;
    const result = await ImagePicker.launchCameraAsync({
      quality: 0.5,
      mediaTypes: ["images"],
    });
    if (!result.canceled && result.assets[0]) {
      setLocalFile(result.assets[0].fileName ?? "camera-image.jpg");
    }
  }

  async function pickDocument() {
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (!result.canceled && result.assets[0]) {
      setLocalFile(result.assets[0].name);
    }
  }

  function handleSubmit() {
    setFormError(null);
    if (!identifier.trim()) {
      setFormError(t("errors.validation_error"));
      return;
    }
    submit.run();
  }

  if (!providerId) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="empty"
          title={t("capability.title")}
          message={t("capability.subtitle")}
        />
      </Screen>
    );
  }

  const latest = kyc.data?.[0] ?? null;

  return (
    <Screen>
      <ScreenHeader
        title={t("kyc.title")}
        subtitle={t("kyc.subtitle")}
        right={
          <Button
            label={t("common.close")}
            variant="ghost"
            fullWidth={false}
            onPress={() => router.back()}
          />
        }
      />

      <Card style={styles.section}>
        <AppText variant="heading">{t("kyc.title")}</AppText>
        {kyc.loading ? (
          <AppText variant="caption" tone="inkSoft">
            {t("common.loading")}
          </AppText>
        ) : latest ? (
          <View style={styles.row}>
            <View style={styles.flex}>
              <AppText variant="bodyStrong">
                {kycDocumentTypeLabel(latest.document_type, locale)}
              </AppText>
              <AppText variant="caption" tone="inkSoft">
                {latest.notes ?? t("kyc.pendingReview")}
              </AppText>
            </View>
            <Badge
              label={kycStatusLabel(latest.status, locale)}
              status={latest.status}
            />
          </View>
        ) : (
          <AppText variant="caption" tone="inkSoft">
            {t("kyc.empty")}
          </AppText>
        )}
      </Card>

      <Card style={styles.section}>
        <AppText variant="label">{t("kyc.documentType")}</AppText>
        <View style={styles.chips}>
          {taxonomy.kyc_document_types.map((option) => {
            const selected = option.id === documentType;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => setDocumentType(option.id)}
                style={[styles.chip, selected ? styles.chipSelected : null]}
              >
                <AppText variant="caption" tone={selected ? "white" : "inkSoft"}>
                  {kycDocumentTypeLabel(option.id, locale)}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        <TextField
          label={t("kyc.identifier")}
          value={identifier}
          onChangeText={setIdentifier}
          autoCapitalize="characters"
          autoCorrect={false}
          hint={t("kyc.identifierHint")}
          placeholder="XXXX-XXXX-1234"
        />

        <View style={styles.actions}>
          <Button
            label={t("kyc.camera")}
            variant="secondary"
            fullWidth={false}
            onPress={pickFromCamera}
          />
          <Button
            label={t("kyc.document")}
            variant="secondary"
            fullWidth={false}
            onPress={pickDocument}
          />
        </View>
        {localFile ? (
          <>
            <AppText variant="caption" tone="inkSoft">
              {t("kyc.selected", { name: localFile })}
            </AppText>
            <AppText variant="caption" tone="inkFaint">
              {t("kyc.localOnly")}
            </AppText>
          </>
        ) : null}

        {formError ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {formError}
          </AppText>
        ) : null}
        {submit.error ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {t(messageKeyFor(submit.error))}
          </AppText>
        ) : null}

        <Button
          label={t("kyc.submit")}
          onPress={handleSubmit}
          loading={submit.loading}
          disabled={submit.loading}
        />
      </Card>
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
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  chip: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
  },
  chipSelected: {
    backgroundColor: colors.royal,
    borderColor: colors.royal,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
});
