/**
 * Native map availability.
 *
 * `react-native-maps` uses Apple Maps on iOS (no key) and Google Maps on
 * Android (key required). When the Android key is absent the app must fail
 * closed to the manual address path instead of mounting a map that cannot
 * render. No key is ever invented in code.
 */

export type MapPlatform = "android" | "ios" | "web" | "windows" | "macos";

export function resolveGoogleMapsKey(
  value: string | null | undefined,
): string {
  return value?.trim() ?? "";
}

export function nativeMapAvailable(
  platform: MapPlatform | string,
  googleMapsKey: string,
): boolean {
  if (platform === "ios") return true;
  if (platform === "android") return googleMapsKey.length > 0;
  return false;
}
