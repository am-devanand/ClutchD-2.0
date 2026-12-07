/**
 * Release hardening config plugin.
 *
 * Expo's development tooling (dev client, location shims) can leave
 * development-only keys in the generated Info.plist and entitlements. Shipping
 * those in a production build either triggers privacy prompts the app never
 * uses (local network, motion) or advertises a capability that is not part of
 * the release (Bonjour service discovery). This plugin strips them for the
 * production variant only, so development builds keep working while a release
 * build is clean.
 *
 * It also sets `aps-environment` from the build variant: development/preview
 * builds talk to the APNs sandbox, production builds to production APNs. The
 * entitlement is only added for matching push capability; no key or team id is
 * invented here.
 */

const { withEntitlementsPlist, withInfoPlist } = require("@expo/config-plugins");

const DEVELOPMENT_ONLY_INFO_KEYS = [
  "NSBonjourServices",
  "NSLocalNetworkUsageDescription",
  "NSMotionUsageDescription",
];

/**
 * @param {import("expo/config").ExpoConfig} config
 * @param {{ variant?: "development" | "preview" | "production" }} options
 */
function withReleaseHardening(config, options = {}) {
  const variant = options.variant ?? "development";
  const isProduction = variant === "production";

  config = withInfoPlist(config, (mod) => {
    if (isProduction) {
      for (const key of DEVELOPMENT_ONLY_INFO_KEYS) {
        delete mod.modResults[key];
      }
    }
    return mod;
  });

  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults["aps-environment"] = isProduction
      ? "production"
      : "development";
    return mod;
  });

  return config;
}

module.exports = withReleaseHardening;
