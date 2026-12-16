import { resolveApiOrigin } from "./api-origin.ts";

export const API_URL = resolveApiOrigin(process.env.NEXT_PUBLIC_API_URL);

export const DEFAULT_CITY =
  process.env.NEXT_PUBLIC_DEFAULT_CITY ?? "Coimbatore";

export const DEFAULT_LAT = Number(process.env.NEXT_PUBLIC_DEFAULT_LAT ?? "11.0168");
export const DEFAULT_LON = Number(process.env.NEXT_PUBLIC_DEFAULT_LON ?? "76.9558");

/** The label used before the customer has chosen a point of their own. */
export const DEFAULT_ADDRESS = DEFAULT_CITY;

/** Where the confirmed service point is remembered for this browser session. */
export const LOCATION_STORAGE_KEY = "clutchd_service_location";

export const CSRF_COOKIE = "clutchd_csrf";
export const CSRF_HEADER = "X-CSRF-Token";
export const LOCALE_COOKIE = "clutchd_locale";
