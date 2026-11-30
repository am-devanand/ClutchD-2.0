/**
 * Pure display helpers. These are deliberately framework-free so they can be
 * unit tested with `node --test` without a DOM.
 */

const INR = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const INR_WITH_PAISE = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Format integer paise as INR. Whole rupees drop the decimal part. */
export function formatMoney(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  if (!Number.isInteger(paise)) throw new TypeError("paise must be an integer");
  return paise % 100 === 0 ? INR.format(paise / 100) : INR_WITH_PAISE.format(paise / 100);
}

/** A compact estimate band, e.g. "₹200 – ₹800". */
export function formatPaiseRange(min: number, max: number): string {
  return `${formatMoney(min)} – ${formatMoney(max)}`;
}

export function formatDistance(metres: number | null | undefined): string {
  if (metres === null || metres === undefined || !Number.isFinite(metres)) return "—";
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`;
}

export function formatKm(km: number | null | undefined): string {
  if (km === null || km === undefined || !Number.isFinite(km)) return "—";
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

export function formatDate(iso: string | null | undefined, locale = "en-IN"): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatDateTime(iso: string | null | undefined, locale = "en-IN"): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "—";
  const diffSeconds = Math.round((time - now) / 1000);
  const abs = Math.abs(diffSeconds);
  const formatter = new Intl.RelativeTimeFormat("en-IN", { numeric: "auto" });
  if (abs < 60) return formatter.format(diffSeconds, "second");
  if (abs < 3600) return formatter.format(Math.round(diffSeconds / 60), "minute");
  if (abs < 86_400) return formatter.format(Math.round(diffSeconds / 3600), "hour");
  return formatter.format(Math.round(diffSeconds / 86_400), "day");
}

export function formatOdometer(km: number | null | undefined): string {
  if (km === null || km === undefined) return "—";
  return `${new Intl.NumberFormat("en-IN").format(km)} km`;
}

/** Title-case a machine id such as `payment_pending` for fallback labels. */
export function humanise(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

export type Tone = "neutral" | "progress" | "success" | "warning" | "danger";

export function statusTone(status: string | null | undefined): Tone {
  switch (status) {
    case "searching":
    case "pending_verification":
    case "created":
    case "pending":
      return "warning";
    case "assigned":
    case "en_route":
    case "in_progress":
      return "progress";
    case "payment_pending":
      return "warning";
    case "completed":
    case "verified":
    case "captured":
    case "approved":
      return "success";
    case "cancelled":
    case "expired":
    case "suspended":
    case "rejected":
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}
