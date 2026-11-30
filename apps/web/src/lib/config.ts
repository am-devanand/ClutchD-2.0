export const API_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "http://localhost:8000";

export const DEFAULT_CITY =
  process.env.NEXT_PUBLIC_DEFAULT_CITY ?? "Coimbatore";

export const DEFAULT_LAT = Number(process.env.NEXT_PUBLIC_DEFAULT_LAT ?? "11.0168");
export const DEFAULT_LON = Number(process.env.NEXT_PUBLIC_DEFAULT_LON ?? "76.9558");

export const CSRF_COOKIE = "clutchd_csrf";
export const CSRF_HEADER = "X-CSRF-Token";
export const LOCALE_COOKIE = "clutchd_locale";
