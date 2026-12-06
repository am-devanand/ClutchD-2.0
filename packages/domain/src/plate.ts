/**
 * Indian vehicle number plate helpers.
 *
 * Canonical machine form:  TN38AB1234   (11 chars max, uppercase, no dashes)
 * Display form:            TN-38-AB-1234
 *
 * Format: <STATE><DISTRICT><SERIES><NUMBER>
 *   STATE    2 letters          e.g. TN, KA, DL
 *   DISTRICT 1-2 digits         e.g. 38, 07
 *   SERIES   1-3 letters        e.g. AB, Z, ABC
 *   NUMBER   1-4 digits         e.g. 1234
 *
 * Ported from ClutchD V1 `src/lib/plateFormatter.js` (behaviour preserved).
 */

export interface PlateParts {
  state: string;
  district: string;
  series: string;
  number: string;
}

export function normalizePlate(raw: string | null | undefined): string {
  return (raw ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function parsePlate(raw: string | null | undefined): PlateParts | null {
  const cleaned = normalizePlate(raw);
  if (cleaned.length < 5 || cleaned.length > 12) return null;

  const state = cleaned.slice(0, 2);
  if (!/^[A-Z]{2}$/.test(state)) return null;

  let rest = cleaned.slice(2);
  const districtMatch = rest.match(/^(\d{1,2})/);
  if (!districtMatch) return null;
  const district = districtMatch[1]!;
  rest = rest.slice(district.length);

  const seriesMatch = rest.match(/^([A-Z]{1,3})/);
  if (!seriesMatch) return null;
  const series = seriesMatch[1]!;
  rest = rest.slice(series.length);

  if (rest.length < 1 || rest.length > 4 || !/^\d+$/.test(rest)) return null;

  return { state, district, series, number: rest };
}

export function isValidIndianPlate(raw: string | null | undefined): boolean {
  return parsePlate(raw) !== null;
}

/** "tn38ab1234" / "TN-38-AB-1234" → "TN-38-AB-1234" (original text if unparseable). */
export function formatIndianPlate(raw: string | null | undefined): string {
  if (!raw) return "";
  const parts = parsePlate(raw);
  if (!parts) return raw;
  return `${parts.state}-${parts.district}-${parts.series}-${parts.number}`;
}

/** Any format → canonical "TN38AB1234" (best-effort cleaned string if unparseable). */
export function canonicalPlate(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = normalizePlate(raw);
  const parts = parsePlate(cleaned);
  if (!parts) return cleaned;
  return `${parts.state}${parts.district}${parts.series}${parts.number}`;
}

/**
 * Progressive formatter for license-plate inputs. Backspace-safe: it always
 * rebuilds from alphanumerics, so removing a dash removes the character before
 * it. Groups are capped at 2/2/3/4.
 */
export function formatPlateLive(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = normalizePlate(raw);
  if (!cleaned) return "";
  if (/^\d/.test(cleaned)) return cleaned;

  const stateMatch = cleaned.match(/^[A-Z]{1,2}/);
  if (!stateMatch) return cleaned;
  const state = stateMatch[0];
  let rest = cleaned.slice(state.length);
  if (!rest) return state;

  let district = "";
  const districtMatch = rest.match(/^(\d{1,2})/);
  if (districtMatch) {
    district = districtMatch[1]!;
    rest = rest.slice(district.length);
  }
  if (!rest) return district ? `${state}-${district}` : state;

  let series = "";
  const seriesMatch = rest.match(/^([A-Z]{1,3})/);
  if (seriesMatch) {
    series = seriesMatch[1]!;
    rest = rest.slice(series.length);
  }
  if (!rest) {
    const groups = [state];
    if (district) groups.push(district);
    if (series) groups.push(series);
    return groups.join("-");
  }

  const numberMatch = rest.match(/^(\d{1,4})/);
  const number = numberMatch ? numberMatch[1] : "";
  const groups = [state];
  if (district) groups.push(district);
  if (series) groups.push(series);
  if (number) groups.push(number);
  return groups.join("-");
}
