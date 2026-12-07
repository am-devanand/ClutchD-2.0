import type { Estimate, Vehicle } from "@clutchd/contracts";
import {
  estimateForIssue,
  formatPlateLive,
  getIssueTag,
  getService,
  isValidIndianPlate,
  issueTags,
  labelFor,
  serviceCategories,
} from "@clutchd/domain";
import { asMobileError } from "@clutchd/mobile-core/api";
import { formatDistance, formatPaise } from "@clutchd/mobile-core/format";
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
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { LocationPicker } from "../../src/components/location-picker.tsx";
import {
  afterCreateAttempt,
  requestIdFor,
  startDraft,
  type BookingDraft,
} from "../../src/lib/booking-draft.ts";
import {
  createBooking,
  fetchEstimate,
  reverseGeocode,
  searchPlaces,
  type GeocodePlace,
} from "../../src/lib/booking-api.ts";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { scheduledAtFor, type ScheduleChoice } from "../../src/lib/schedule.ts";
import {
  COIMBATORE_CENTRE,
  isWithinServiceArea,
  type LatLon,
} from "../../src/lib/service-area.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

type Step = 0 | 1 | 2 | 3;
const TOTAL_STEPS = 4;

function ChoiceCard({
  title,
  subtitle,
  selected,
  onPress,
  style,
  testID,
}: {
  title: string;
  subtitle?: string | null;
  selected: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={subtitle ? `${title}. ${subtitle}` : title}
      onPress={onPress}
      style={[styles.choice, selected ? styles.choiceSelected : null, style]}
    >
      <View style={styles.choiceText}>
        <AppText variant="bodyStrong">{title}</AppText>
        {subtitle ? (
          <AppText variant="caption" tone="inkSoft">
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {selected ? (
        <View style={styles.check}>
          <AppText variant="label" tone="white">
            ✓
          </AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.summaryRow}>
      <AppText variant="caption" tone="inkFaint">
        {label}
      </AppText>
      <AppText variant="body" style={styles.summaryValue}>
        {value}
      </AppText>
    </View>
  );
}

export default function BookScreen() {
  const { api } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();

  const [step, setStep] = useState<Step>(0);

  // Step 1 — issue or service.
  const [issueTag, setIssueTag] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [description, setDescription] = useState("");

  // Step 2 — vehicle.
  const vehicles = useApiResource(
    (signal) => api.get<Vehicle[]>("/api/v1/vehicles", { signal }),
    [],
  );
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [showVehicleForm, setShowVehicleForm] = useState(false);
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [plate, setPlate] = useState("");
  const [nickname, setNickname] = useState("");
  const [vehicleError, setVehicleError] = useState<string | null>(null);

  // Step 3 — location.
  const [point, setPoint] = useState<LatLon>(COIMBATORE_CENTRE);
  const [address, setAddress] = useState<string | null>(null);
  const [locationConfirmed, setLocationConfirmed] = useState(false);
  const [pointChosen, setPointChosen] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeocodePlace[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);

  // Step 4 — schedule and estimate.
  const [schedule, setSchedule] = useState<ScheduleChoice>("now");
  const [estimate, setEstimate] = useState<Estimate | null>(null);

  // One id per draft, not per render. The booking tab persists across
  // navigation, so the id is held in a ref and rotated only after a create
  // commits; a retry after a network failure reuses it.
  const draftRef = useRef<BookingDraft | null>(null);
  if (draftRef.current === null) {
    draftRef.current = startDraft();
  }

  const createVehicle = useAsyncAction(async (signal) => {
    return api.post<Vehicle>("/api/v1/vehicles", {
      signal,
      body: {
        make: make.trim(),
        model: model.trim(),
        plate: plate.trim().toUpperCase(),
        nickname: nickname.trim() || null,
      },
    });
  });

  const estimateAction = useAsyncAction(async (signal) => {
    return fetchEstimate(
      api,
      {
        vehicle_id: vehicleId,
        issue_tag: issueTag,
        service_id: serviceId,
        lat: point.lat,
        lon: point.lon,
        scheduled_at: scheduledAtFor(schedule),
      },
      signal,
    );
  });

  const confirmAction = useAsyncAction(async (signal) => {
    return createBooking(
      api,
      {
        vehicle_id: vehicleId!,
        issue_tag: issueTag,
        service_id: serviceId,
        description: description.trim() || null,
        lat: point.lat,
        lon: point.lon,
        address,
        scheduled_at: scheduledAtFor(schedule),
        client_request_id: requestIdFor(draftRef.current!),
      },
      signal,
    );
  });

  // Load the estimate once the summary step is reached, and again when the
  // schedule changes (day/night rate and the confirmed total differ).
  useEffect(() => {
    if (step !== 3) return;
    setEstimate(null);
    estimateAction.run().then((result) => {
      if (result) setEstimate(result);
    });
    // The action reads the latest closures from a ref; the step/schedule are
    // the only inputs that should trigger a new estimate here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, schedule]);

  function handlePickLocation(next: LatLon) {
    setPoint(next);
    setPointChosen(true);
    setAddress(null);
    setLocationConfirmed(false);
    setSearchResults([]);
    setSearchNotice(null);
    setLocationError(
      isWithinServiceArea(next) ? null : t("book.location.outOfArea"),
    );
  }

  async function runSearch() {
    const query = searchQuery.trim();
    setSearchNotice(null);
    setSearchError(null);
    setSearchResults([]);
    if (query.length < 3) {
      setSearchError(t("book.location.searchTooShort"));
      return;
    }
    setSearching(true);
    try {
      const response = await searchPlaces(api, query);
      if (response.results.length === 0) {
        setSearchError(
          response.notConfigured
            ? t("book.location.searchUnavailable")
            : t("book.location.noResults"),
        );
        return;
      }
      if (response.degraded) {
        setSearchNotice(t("book.location.searchDegraded"));
      }
      setSearchResults(response.results);
    } catch (cause) {
      const failure = asMobileError(cause);
      if (failure.status === 429) {
        setSearchError(
          t("book.location.searchLimited", {
            seconds: failure.retryAfterSeconds ?? 1,
          }),
        );
      } else {
        setSearchError(t("book.location.searchUnavailable"));
      }
    } finally {
      setSearching(false);
    }
  }

  function selectPlace(place: GeocodePlace) {
    const next = { lat: place.lat, lon: place.lon };
    setPoint(next);
    setPointChosen(true);
    setAddress(place.label);
    setSearchResults([]);
    setSearchNotice(null);
    if (isWithinServiceArea(next)) {
      setLocationConfirmed(true);
      setLocationError(null);
    } else {
      setLocationConfirmed(false);
      setLocationError(t("book.location.outOfArea"));
    }
  }

  async function useCurrentLocation() {
    setLocationError(null);
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== "granted") {
        setLocationError(t("book.location.permissionDenied"));
        return;
      }
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const next = {
        lat: position.coords.latitude,
        lon: position.coords.longitude,
      };
      if (!isWithinServiceArea(next)) {
        setLocationError(t("book.location.outOfArea"));
        return;
      }
      setPoint(next);
      setPointChosen(true);
      setSearchResults([]);
      try {
        const reversed = await reverseGeocode(api, next.lat, next.lon);
        setAddress(reversed.address ?? null);
      } catch {
        // A missing address is not fatal; the coordinates are what dispatch
        // uses. Never invent one.
        setAddress(null);
      }
      setLocationConfirmed(true);
    } catch {
      setLocationError(t("book.location.searchUnavailable"));
    } finally {
      setLocating(false);
    }
  }

  async function confirmLocation() {
    if (!pointChosen) {
      setLocationError(t("book.location.chooseFirst"));
      return;
    }
    if (!isWithinServiceArea(point)) {
      setLocationError(t("book.location.outOfArea"));
      return;
    }
    if (!address) {
      setResolving(true);
      try {
        const reversed = await reverseGeocode(api, point.lat, point.lon);
        setAddress(reversed.address ?? null);
      } catch {
        setAddress(null);
      } finally {
        setResolving(false);
      }
    }
    setLocationConfirmed(true);
    setLocationError(null);
  }

  async function saveVehicle() {
    setVehicleError(null);
    if (!make.trim() || !model.trim()) {
      setVehicleError(t("errors.validation_error"));
      return;
    }
    if (!isValidIndianPlate(plate)) {
      setVehicleError(t("vehicles.plateInvalid"));
      return;
    }
    const created = await createVehicle.run();
    if (!created) return;
    setVehicleId(created.id);
    setShowVehicleForm(false);
    setMake("");
    setModel("");
    setPlate("");
    setNickname("");
    vehicles.reload();
  }

  function resetWizard() {
    setStep(0);
    setIssueTag(null);
    setServiceId(null);
    setDescription("");
    setVehicleId(null);
    setShowVehicleForm(false);
    setMake("");
    setModel("");
    setPlate("");
    setNickname("");
    setVehicleError(null);
    setPoint(COIMBATORE_CENTRE);
    setAddress(null);
    setLocationConfirmed(false);
    setPointChosen(false);
    setLocationError(null);
    setSearchQuery("");
    setSearchResults([]);
    setSearchError(null);
    setSearchNotice(null);
    setSearching(false);
    setLocating(false);
    setResolving(false);
    setSchedule("now");
    setEstimate(null);
    confirmAction.reset();
    estimateAction.reset();
  }

  async function confirmBooking() {
    const booking = await confirmAction.run();
    if (!booking) {
      // The draft is unchanged, so a retry sends the same client_request_id
      // and the server can return the original booking if it was committed.
      draftRef.current = afterCreateAttempt(draftRef.current!, "failure").draft;
      return;
    }

    // The create committed. Close this draft, rotate the id and clear every
    // field so reopening this persistent tab starts a genuinely new booking
    // instead of silently reusing the previous request id.
    const next = afterCreateAttempt(draftRef.current!, "success");
    draftRef.current = next.draft;
    if (next.created) resetWizard();

    router.replace({
      pathname: "/(app)/booking/[id]",
      params: { id: booking.id },
    });
  }

  const selectedIssue = getIssueTag(issueTag);
  const selectedService = getService(serviceId);
  const selectedLabel =
    labelFor(selectedIssue, locale) || labelFor(selectedService, locale);
  const selectedVehicle = vehicles.data?.find((item) => item.id === vehicleId);

  const canContinue =
    step === 0
      ? Boolean(issueTag || serviceId)
      : step === 1
        ? Boolean(vehicleId)
        : step === 2
          ? locationConfirmed && isWithinServiceArea(point)
          : true;

  return (
    <Screen>
      <View style={styles.header}>
        <Button
          label={t("book.back")}
          variant="ghost"
          fullWidth={false}
          onPress={() => {
            if (step === 0) router.back();
            else setStep((current) => (current - 1) as Step);
          }}
        />
        <AppText variant="caption" tone="inkFaint">
          {t("book.stepOf", { current: step + 1, total: TOTAL_STEPS })}
        </AppText>
      </View>

      <AppText variant="title">
        {step === 0
          ? t("book.step.issue")
          : step === 1
            ? t("book.vehicle.title")
            : step === 2
              ? t("book.location.title")
              : t("book.estimate.title")}
      </AppText>

      {step === 0 ? (
        <>
          <View style={styles.section}>
            <AppText variant="heading">{t("book.issue.title")}</AppText>
            <View style={styles.list}>
              {issueTags.map((tag) => {
                const band = estimateForIssue(tag.id);
                return (
                  <ChoiceCard
                    key={tag.id}
                    title={labelFor(tag, locale)}
                    subtitle={`${formatPaise(band.min)} – ${formatPaise(band.max)}`}
                    selected={issueTag === tag.id}
                    onPress={() => {
                      setIssueTag(tag.id);
                      setServiceId(null);
                    }}
                    testID={`issue-${tag.id}`}
                  />
                );
              })}
            </View>
          </View>

          <View style={styles.section}>
            <AppText variant="heading">{t("book.issue.services")}</AppText>
            {serviceCategories.map((category) => (
              <View key={category.id} style={styles.section}>
                <AppText variant="label" tone="inkSoft">
                  {labelFor(category, locale)}
                </AppText>
                <View style={styles.chips}>
                  {category.services.map((service) => (
                    <Pressable
                      key={service.id}
                      accessibilityRole="button"
                      accessibilityLabel={labelFor(service, locale)}
                      accessibilityState={{ selected: serviceId === service.id }}
                      onPress={() => {
                        setServiceId(service.id);
                        setIssueTag(null);
                      }}
                      style={[
                        styles.chip,
                        serviceId === service.id ? styles.choiceSelected : null,
                      ]}
                    >
                      <AppText variant="caption">
                        {labelFor(service, locale)}
                      </AppText>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
          </View>

          <TextField
            label={t("book.issue.description")}
            hint={t("book.issue.descriptionHint")}
            value={description}
            onChangeText={setDescription}
            multiline
            numberOfLines={4}
            maxLength={2000}
            textAlignVertical="top"
            style={styles.multiline}
          />
          {!canContinue ? (
            <AppText variant="caption" tone="inkFaint">
              {t("book.issue.select")}
            </AppText>
          ) : null}
        </>
      ) : null}

      {step === 1 ? (
        <>
          {vehicles.loading ? (
            <StateView kind="loading" title={t("common.loading")} />
          ) : vehicles.error && !vehicles.data ? (
            <StateView
              kind="error"
              title={t("common.error")}
              message={t(messageKeyFor(vehicles.error))}
              actionLabel={t("common.retry")}
              onAction={vehicles.reload}
            />
          ) : (
            <>
              {vehicles.data && vehicles.data.length > 0 ? (
                <View style={styles.list}>
                  {vehicles.data.map((vehicle) => (
                    <ChoiceCard
                      key={vehicle.id}
                      title={`${vehicle.make} ${vehicle.model}`}
                      subtitle={formatPlateLive(vehicle.plate)}
                      selected={vehicleId === vehicle.id}
                      onPress={() => setVehicleId(vehicle.id)}
                      testID={`vehicle-${vehicle.id}`}
                    />
                  ))}
                </View>
              ) : (
                <AppText variant="body" tone="inkSoft">
                  {t("book.vehicle.empty")}
                </AppText>
              )}

              {showVehicleForm ? (
                <Card style={styles.section}>
                  <AppText variant="heading">
                    {t("book.vehicle.addTitle")}
                  </AppText>
                  <TextField
                    label={t("book.vehicle.make")}
                    value={make}
                    onChangeText={setMake}
                    autoCapitalize="words"
                  />
                  <TextField
                    label={t("book.vehicle.model")}
                    value={model}
                    onChangeText={setModel}
                    autoCapitalize="words"
                  />
                  <TextField
                    label={t("book.vehicle.plate")}
                    value={plate}
                    onChangeText={(value) => setPlate(formatPlateLive(value))}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    error={vehicleError}
                  />
                  <TextField
                    label={t("book.vehicle.nickname")}
                    value={nickname}
                    onChangeText={setNickname}
                  />
                  <Button
                    label={t("book.vehicle.save")}
                    onPress={saveVehicle}
                    loading={createVehicle.loading}
                  />
                  {createVehicle.error ? (
                    <AppText variant="caption" tone="danger">
                      {t(messageKeyFor(createVehicle.error))}
                    </AppText>
                  ) : null}
                </Card>
              ) : (
                <Button
                  label={t("book.vehicle.add")}
                  variant="secondary"
                  onPress={() => setShowVehicleForm(true)}
                />
              )}
            </>
          )}
        </>
      ) : null}

      {step === 2 ? (
        <>
          <AppText variant="caption" tone="inkSoft">
            {t("book.location.subtitle")}
          </AppText>

          <LocationPicker
            point={point}
            onPick={handlePickLocation}
            unavailableLabel={t("book.location.mapUnavailable")}
            mapLabel={t("book.location.mapLabel")}
            markerLabel={t("book.location.markerLabel")}
          />

          <Card style={styles.section}>
            <TextField
              label={t("book.location.manual")}
              value={searchQuery}
              onChangeText={setSearchQuery}
              onSubmitEditing={runSearch}
              autoCorrect={false}
              returnKeyType="search"
              hint={t("book.location.manualHint")}
            />
            <Button
              label={t("book.location.searchAction")}
              variant="secondary"
              onPress={runSearch}
              loading={searching}
            />
            {searchNotice ? (
              <AppText variant="caption" tone="inkFaint">
                {searchNotice}
              </AppText>
            ) : null}
            {searchError ? (
              <AppText variant="caption" tone="danger">
                {searchError}
              </AppText>
            ) : null}
            {searchResults.length > 0 ? (
              <View style={styles.list}>
                {searchResults.map((place) => (
                  <Pressable
                    key={`${place.lat},${place.lon},${place.label}`}
                    accessibilityRole="button"
                    accessibilityLabel={place.label}
                    onPress={() => selectPlace(place)}
                    style={styles.result}
                  >
                    <AppText variant="body">{place.label}</AppText>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </Card>

          <Button
            label={
              locating ? t("book.location.locating") : t("book.location.useCurrent")
            }
            variant="secondary"
            onPress={useCurrentLocation}
            loading={locating}
            accessibilityHint={t("book.location.permissionBody")}
          />

          {address ? (
            <Card style={styles.addressCard}>
              <Badge
                label={t("book.location.confirmed")}
                status="verified"
              />
              <AppText variant="body">{address}</AppText>
            </Card>
          ) : null}

          {locationError ? (
            <AppText variant="caption" tone="danger">
              {locationError}
            </AppText>
          ) : null}

          <Button
            label={t("book.location.confirm")}
            onPress={confirmLocation}
            loading={resolving}
            disabled={!pointChosen || !isWithinServiceArea(point)}
          />
        </>
      ) : null}

      {step === 3 ? (
        <>
          <Card style={styles.section}>
            <AppText variant="heading">{t("book.schedule.title")}</AppText>
            <View style={styles.scheduleRow}>
              {(
                ["now", "in2h", "tomorrow"] as const
              ).map((choice) => (
                <Pressable
                  key={choice}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    choice === "now"
                      ? "book.schedule.now"
                      : choice === "in2h"
                        ? "book.schedule.in2h"
                        : "book.schedule.tomorrow",
                  )}
                  accessibilityState={{ selected: schedule === choice }}
                  onPress={() => setSchedule(choice)}
                  style={[
                    styles.scheduleOption,
                    schedule === choice ? styles.choiceSelected : null,
                  ]}
                >
                  <AppText variant="caption">
                    {t(
                      choice === "now"
                        ? "book.schedule.now"
                        : choice === "in2h"
                          ? "book.schedule.in2h"
                          : "book.schedule.tomorrow",
                    )}
                  </AppText>
                </Pressable>
              ))}
            </View>
            <AppText variant="caption" tone="inkFaint">
              {estimate
                ? t("book.schedule.minNotice", {
                    minutes: estimate.scheduled_min_lead_minutes,
                  })
                : t("book.schedule.minNoticeGeneric")}
            </AppText>
          </Card>

          {estimateAction.loading && !estimate ? (
            <StateView
              kind="loading"
              title={t("book.estimate.loading")}
            />
          ) : estimateAction.error && !estimate ? (
            <StateView
              kind="error"
              title={t("book.estimate.error")}
              message={t(messageKeyFor(estimateAction.error))}
              actionLabel={t("common.retry")}
              onAction={() => {
                estimateAction.run().then((result) => {
                  if (result) setEstimate(result);
                });
              }}
            />
          ) : estimate ? (
            <>
              <Card style={styles.estimateCard}>
                <AppText variant="caption" tone="inkFaint">
                  {t("book.estimate.total")}
                </AppText>
                <AppText variant="display" tone="royal">
                  {`${formatPaise(estimate.total_paise_min)} – ${formatPaise(
                    estimate.total_paise_max,
                  )}`}
                </AppText>
                <AppText variant="caption" tone="inkSoft">
                  {t("book.estimate.note")}
                </AppText>
                <View style={styles.breakdown}>
                  <SummaryRow
                    label={t("book.estimate.service")}
                    value={`${formatPaise(estimate.service_paise_min)} – ${formatPaise(
                      estimate.service_paise_max,
                    )}`}
                  />
                  <SummaryRow
                    label={t("book.estimate.distance")}
                    value={`${formatPaise(
                      estimate.distance_fee_paise_min,
                    )} – ${formatPaise(estimate.distance_fee_paise_max)}`}
                  />
                  <SummaryRow
                    label={t("book.estimate.convenience")}
                    value={formatPaise(estimate.convenience_fee_paise)}
                  />
                  <SummaryRow
                    label={t("book.estimate.gst", {
                      rate: estimate.gst_rate_bp / 100,
                    })}
                    value={`${formatPaise(estimate.gst_paise_min)} – ${formatPaise(
                      estimate.gst_paise_max,
                    )}`}
                  />
                </View>
                <AppText
                  variant="caption"
                  tone={estimate.provider_available ? "ok" : "warn"}
                >
                  {estimate.provider_available
                    ? t("book.estimate.providerAvailable")
                    : t("book.estimate.noProvider")}
                </AppText>
                {estimate.nearest_provider_distance_m !== null ? (
                  <AppText variant="caption" tone="inkFaint">
                    {formatDistance(estimate.nearest_provider_distance_m)}
                  </AppText>
                ) : null}
              </Card>

              <Card style={styles.section}>
                <AppText variant="heading">{t("book.summary")}</AppText>
                <SummaryRow
                  label={t("book.summary.issue")}
                  value={selectedLabel || "—"}
                />
                <SummaryRow
                  label={t("book.summary.vehicle")}
                  value={
                    selectedVehicle
                      ? `${selectedVehicle.make} ${selectedVehicle.model} · ${formatPlateLive(
                          selectedVehicle.plate,
                        )}`
                      : "—"
                  }
                />
                <SummaryRow
                  label={t("book.summary.address")}
                  value={address ?? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`}
                />
                <SummaryRow
                  label={t("book.summary.when")}
                  value={t(
                    schedule === "now"
                      ? "book.schedule.now"
                      : schedule === "in2h"
                        ? "book.schedule.in2h"
                        : "book.schedule.tomorrow",
                  )}
                />
              </Card>
            </>
          ) : null}

          <Button
            label={t("book.confirm")}
            onPress={confirmBooking}
            loading={confirmAction.loading}
            disabled={!canContinue}
            accessibilityHint={t("book.confirmHint")}
            testID="confirm-booking"
          />
          {confirmAction.error ? (
            <AppText variant="caption" tone="danger">
              {t(messageKeyFor(confirmAction.error))}
            </AppText>
          ) : null}
          <AppText variant="caption" tone="inkFaint">
            {t("book.confirmHint")}
          </AppText>
        </>
      ) : null}

      {step < 3 ? (
        <Button
          label={t("book.next")}
          onPress={() => setStep((current) => (current + 1) as Step)}
          disabled={!canContinue}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  section: {
    gap: spacing.sm,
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
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  choice: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  choiceSelected: {
    borderColor: colors.electric,
    backgroundColor: colors.electricSoft,
  },
  choiceText: {
    flex: 1,
    gap: 2,
  },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.electric,
    alignItems: "center",
    justifyContent: "center",
  },
  multiline: {
    minHeight: 96,
    paddingTop: spacing.md,
  },
  result: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
  },
  addressCard: {
    gap: spacing.xs,
  },
  scheduleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  scheduleOption: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  estimateCard: {
    gap: spacing.sm,
  },
  breakdown: {
    gap: spacing.xs,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  summaryValue: {
    flex: 1,
    textAlign: "right",
  },
});
