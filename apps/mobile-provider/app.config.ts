import type { ExpoConfig } from "expo/config";

const VARIANTS = ["development", "preview", "production"] as const;
type Variant = (typeof VARIANTS)[number];

function resolveVariant(): Variant {
  const raw = process.env.APP_VARIANT ?? "development";
  if (!(VARIANTS as readonly string[]).includes(raw)) {
    throw new Error(
      `APP_VARIANT must be one of ${VARIANTS.join(", ")}; received "${raw}"`,
    );
  }
  return raw as Variant;
}

const variant = resolveVariant();
const isProduction = variant === "production";

/**
 * Production bundle identifiers are owner-confirmed values supplied by CI.
 * We refuse to silently ship an unconfirmed store identifier.
 */
const appId =
  process.env.PROVIDER_APP_ID ??
  (isProduction
    ? ""
    : `com.clutchd.provider.${variant === "development" ? "dev" : variant}`);

if (!appId) {
  throw new Error(
    "PROVIDER_APP_ID must be set for production builds (owner-confirmed App Store / Play Console identifier).",
  );
}

const displayName = isProduction
  ? "ClutchD Provider"
  : variant === "preview"
    ? "ClutchD Provider (Preview)"
    : "ClutchD Provider (Dev)";

const config: ExpoConfig = {
  name: displayName,
  slug: "clutchd-provider",
  scheme: "clutchd-provider",
  version: "0.1.0",
  orientation: "portrait",
  userInterfaceStyle: "light",
  runtimeVersion: { policy: "appVersion" },
  ios: {
    supportsTablet: false,
    bundleIdentifier: appId,
    buildNumber: "1",
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      NSCameraUsageDescription:
        "ClutchD Provider uses the camera to capture vehicle and document images for a job.",
      NSPhotoLibraryUsageDescription:
        "ClutchD Provider lets you choose a vehicle or document photo from your library.",
      NSLocationWhenInUseUsageDescription:
        "ClutchD Provider uses your location to match nearby jobs and show your service base.",
    },
  },
  android: {
    package: appId,
    versionCode: 1,
    permissions: [
      "ACCESS_COARSE_LOCATION",
      "ACCESS_FINE_LOCATION",
      "CAMERA",
      "POST_NOTIFICATIONS",
    ],
    // Remove Expo's optional template permissions that this app never uses:
    // no overlay windows and no microphone/audio capture.
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.RECORD_AUDIO",
    ],
  },
  plugins: [
    // Listed first so its Info.plist/entitlements pass runs after the other
    // plugins that can add development-only keys.
    ["./plugins/with-release-hardening", { variant }],
    "expo-router",
    [
      "expo-build-properties",
      {
        android: { targetSdkVersion: 36 },
        ios: { deploymentTarget: "16.4" },
      },
    ],
    [
      "expo-secure-store",
      {
        faceIDPermission:
          "Allow ClutchD Provider to use Face ID to protect your signed-in session.",
      },
    ],
    [
      "expo-location",
      {
        // No background or "always" location: the apps only use location
        // while the user is choosing an address or service base.
        locationAlwaysAndWhenInUsePermission: false,
        locationAlwaysPermission: false,
        // Only balanced foreground accuracy is used, so no temporary
        // full-accuracy prompt or purpose string is needed.
        locationFullAccuracyPermission: false,
        locationWhenInUsePermission:
          "ClutchD Provider uses your location to match nearby jobs and set your service base.",
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission:
          "ClutchD Provider lets you choose a vehicle or document photo.",
        cameraPermission:
          "ClutchD Provider uses the camera to capture vehicle and document images.",
        // Photos only; the app never records audio.
        microphonePermission: false,
      },
    ],
    "expo-notifications",
  ],
  extra: {
    appVariant: variant,
    ...(process.env.EAS_PROJECT_ID
      ? { eas: { projectId: process.env.EAS_PROJECT_ID } }
      : {}),
  },
};

export default config;
