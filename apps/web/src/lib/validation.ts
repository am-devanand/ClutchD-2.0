/**
 * Framework-free form validation helpers. Kept pure so they can be unit tested
 * with `node --test`. The API remains the final authority; these only stop
 * obviously invalid input from reaching it (for example `Number("") === 0`).
 */

export interface IntParseResult {
  ok: boolean;
  value: number | null;
}

/** Parse a latitude/longitude string, rejecting blanks and out-of-range values. */
export function parseCoordinate(raw: string, kind: "lat" | "lon"): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  const limit = kind === "lat" ? 90 : 180;
  if (value < -limit || value > limit) return null;
  return value;
}

/**
 * Parse an optional whole number in an inclusive range.
 *
 * An empty string is valid and means "not provided"; anything else must be a
 * plain non-negative integer inside the range.
 */
export function parseIntInRange(raw: string, min: number, max: number): IntParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false, value: null };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, value: null };
  }
  return { ok: true, value };
}

/** A registration year the API will accept. */
export function parseVehicleYear(raw: string): IntParseResult {
  return parseIntInRange(raw, 1950, 2100);
}

/** An odometer reading in kilometres. */
export function parseOdometer(raw: string): IntParseResult {
  return parseIntInRange(raw, 0, 2_000_000);
}

/**
 * Only allow redirects back into this application. Blocks protocol-relative
 * (`//evil.example`), absolute URLs and backslash tricks used for open
 * redirects.
 */
export function safeNextPath(candidate: string | null | undefined, fallback = "/dashboard"): string {
  if (!candidate) return fallback;
  if (!candidate.startsWith("/") || candidate.startsWith("//")) return fallback;
  if (candidate.includes("\\")) return fallback;
  return candidate;
}

/** True when an optional `datetime-local` value is already in the past. */
export function isPastDateTime(raw: string, now = Date.now()): boolean {
  if (!raw.trim()) return false;
  const time = new Date(raw).getTime();
  if (Number.isNaN(time)) return false;
  return time < now;
}

export type PasswordProblem = "length" | "tooLong" | "lower" | "upper" | "digit";

/**
 * Mirror the API password policy (`app/core/security.py`) so the client can
 * show a specific, localised message before the request is sent. Returns the
 * first unmet rule, or `null` when the password looks acceptable.
 *
 * Length is checked before composition, exactly like the server. The input is
 * never truncated: a 129th character produces `tooLong` instead of being
 * silently dropped.
 */
export function passwordProblem(password: string): PasswordProblem | null {
  if (password.length < 10) return "length";
  if (password.length > 128) return "tooLong";
  if (!/[a-z]/.test(password)) return "lower";
  if (!/[A-Z]/.test(password)) return "upper";
  if (!/\d/.test(password)) return "digit";
  return null;
}
