import {
  kycDocumentTypeLabel,
  kycRejectionReasonLabel,
  kycScanStatusLabel,
  kycStatusLabel,
  kycUploadStatusLabel,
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
import {
  fetchKyc,
  uploadKycDocument,
  type KycUploadFile,
} from "../../src/lib/providers-api.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useProviders } from "../../src/providers/provider-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

const MAX_KYC_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = new Set(["application/pdf", "image/jpeg", "image/png"]);

interface SelectedDocument extends KycUploadFile {
  size: number | null;
  idempotencyKey: string;
}

function inferMimeType(name: string, rawMime: string | null | undefined): string {
  const mime = (rawMime ?? "").toLowerCase().trim();
  if (ALLOWED_MIME.has(mime)) return mime;
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return mime || "application/octet-stream";
}

function makeIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2, 12);
  return `kyc-${Date.now()}-${rand}`;
}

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
  const [selected, setSelected] = useState<SelectedDocument | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = useAsyncAction(async (signal) => {
    if (!providerId || !selected) return;
    setNotice(null);
    await uploadKycDocument(
      api,
      providerId,
      {
        documentType,
        identifierMasked: identifier,
        file: {
          uri: selected.uri,
          name: selected.name,
          mimeType: selected.mimeType,
        },
        idempotencyKey: selected.idempotencyKey,
      },
      signal,
    );
    setIdentifier("");
    setSelected(null);
    setNotice(t("kyc.submitted"));
    kyc.reload();
  });

  function applySelection(
    uri: string,
    name: string,
    rawMime: string | null | undefined,
    size: number | null,
  ) {
    setFormError(null);
    setNotice(null);
    const mimeType = inferMimeType(name, rawMime);
    if (!ALLOWED_MIME.has(mimeType)) {
      setSelected(null);
      setFormError(t("errors.unsupported_media_type"));
      return;
    }
    if (size !== null && size > MAX_KYC_BYTES) {
      setSelected(null);
      setFormError(t("errors.payload_too_large"));
      return;
    }
    setSelected({
      uri,
      name,
      mimeType,
      size,
      idempotencyKey: makeIdempotencyKey(),
    });
  }

  async function pickFromCamera() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return;
    const result = await ImagePicker.launchCameraAsync({
      quality: 0.7,
      mediaTypes: ["images"],
    });
    if (!result.canceled && result.assets[0]) {
      const asset = result.assets[0];
      applySelection(
        asset.uri,
        asset.fileName ?? "camera-image.jpg",
        asset.mimeType ?? "image/jpeg",
        typeof asset.fileSize === "number" ? asset.fileSize : null,
      );
    }
  }

  async function pickDocument() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ["application/pdf", "image/jpeg", "image/png"],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (!result.canceled && result.assets[0]) {
      const asset = result.assets[0];
      applySelection(
        asset.uri,
        asset.name,
        asset.mimeType,
        typeof asset.size === "number" ? asset.size : null,
      );
    }
  }

  function handleSubmit() {
    setFormError(null);
    setNotice(null);
    if (!selected) {
      setFormError(t("kyc.fileRequired"));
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
          <View style={styles.statusBlock}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <AppText variant="bodyStrong">
                  {kycDocumentTypeLabel(latest.document_type, locale)}
                </AppText>
                {latest.upload_status ? (
                  <AppText variant="caption" tone="inkSoft">
                    {t("kyc.uploadStatus")}:{" "}
                    {kycUploadStatusLabel(latest.upload_status, locale)}
                  </AppText>
                ) : null}
                {latest.scan_status ? (
                  <AppText variant="caption" tone="inkSoft">
                    {t("kyc.scanStatus")}:{" "}
                    {kycScanStatusLabel(latest.scan_status, locale)}
                  </AppText>
                ) : null}
                {latest.rejection_reason ? (
                  <AppText variant="caption" tone="danger">
                    {t("kyc.rejectedReason", {
                      reason: kycRejectionReasonLabel(
                        latest.rejection_reason,
                        locale,
                      ),
                    })}
                  </AppText>
                ) : null}
                <AppText variant="caption" tone="inkSoft">
                  {latest.notes ?? t("kyc.pendingReview")}
                </AppText>
              </View>
              <Badge
                label={kycStatusLabel(latest.status, locale)}
                status={latest.status}
              />
            </View>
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
            const selectedType = option.id === documentType;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: selectedType }}
                onPress={() => setDocumentType(option.id)}
                style={[styles.chip, selectedType ? styles.chipSelected : null]}
              >
                <AppText
                  variant="caption"
                  tone={selectedType ? "white" : "inkSoft"}
                >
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
        {selected ? (
          <AppText variant="caption" tone="inkSoft">
            {t("kyc.selected", { name: selected.name })}
          </AppText>
        ) : (
          <AppText variant="caption" tone="inkFaint">
            {t("kyc.fileHint")}
          </AppText>
        )}

        {notice ? (
          <AppText variant="caption" tone="ink" accessibilityLiveRegion="polite">
            {notice}
          </AppText>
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
          label={submit.loading ? t("kyc.uploading") : t("kyc.submit")}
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
  statusBlock: {
    gap: spacing.xs,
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
