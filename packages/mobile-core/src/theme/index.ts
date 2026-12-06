/**
 * ClutchD design tokens, derived from the approved blue/white identity in
 * `apps/web/src/app/globals.css`. React Native cannot consume CSS variables,
 * so the same palette is expressed as typed constants.
 *
 * Every interactive primitive uses `touchTarget` (48dp) as its minimum height,
 * matching the accessibility requirement for both stores.
 */

export const colors = {
  paper: "#f3f7fd",
  paperDeep: "#e6eefb",
  surface: "#ffffff",
  line: "#d9e4f5",
  lineStrong: "#c3d4ec",
  ink: "#0a1b3d",
  inkSoft: "#33456b",
  inkFaint: "#66779a",
  royal: "#0b2a5b",
  royalDeep: "#071b3c",
  electric: "#2563ff",
  electricSoft: "#dfe9ff",
  ice: "#eaf2ff",
  teal: "#0f3f9e",
  tealSoft: "#dde9ff",
  moss: "#16805f",
  mossSoft: "#dcf1e8",
  ok: "#0f7a58",
  okSoft: "#dcf2e9",
  warn: "#96620c",
  warnSoft: "#fdf0d4",
  danger: "#b1273d",
  dangerSoft: "#fde4e8",
  white: "#ffffff",
  transparent: "transparent",
  overlay: "rgba(8, 24, 54, 0.55)",
} as const;

export type ColorToken = keyof typeof colors;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  pill: 999,
} as const;

export const touchTarget = 48;

export const typography = {
  display: { fontSize: 32, lineHeight: 38, fontWeight: "700" },
  title: { fontSize: 24, lineHeight: 30, fontWeight: "700" },
  heading: { fontSize: 19, lineHeight: 25, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 23, fontWeight: "400" },
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: "600" },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  overline: { fontSize: 11, lineHeight: 16, fontWeight: "700" },
} as const;

export type TypographyToken = keyof typeof typography;

export const elevation = {
  card: {
    shadowColor: "#0a1b3d",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 2,
  },
  raised: {
    shadowColor: "#0a1b3d",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 6,
  },
} as const;

export interface Tone {
  background: string;
  foreground: string;
}

const NEUTRAL_TONE: Tone = { background: colors.electricSoft, foreground: colors.teal };
const OK_TONE: Tone = { background: colors.okSoft, foreground: colors.ok };
const WARN_TONE: Tone = { background: colors.warnSoft, foreground: colors.warn };
const DANGER_TONE: Tone = { background: colors.dangerSoft, foreground: colors.danger };

/** Maps booking and provider statuses to a readable badge tone. */
export function statusTone(status: string): Tone {
  switch (status) {
    case "completed":
    case "verified":
    case "approved":
      return OK_TONE;
    case "assigned":
    case "en_route":
    case "in_progress":
    case "payment_pending":
    case "pending":
    case "submitted":
      return WARN_TONE;
    case "cancelled":
    case "expired":
    case "rejected":
    case "penalized":
      return DANGER_TONE;
    case "searching":
    default:
      return NEUTRAL_TONE;
  }
}
