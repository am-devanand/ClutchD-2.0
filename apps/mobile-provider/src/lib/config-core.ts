export type AppVariant = "development" | "preview" | "production";

export function resolveAppVariant(value: string | undefined): AppVariant {
  if (value === "production" || value === "preview" || value === "development") {
    return value;
  }
  return "development";
}

export interface ResolveApiBaseUrlInput {
  envUrl?: string | null;
  variant: AppVariant;
  platform: string;
}

/**
 * Pure API URL resolution, unit-tested without React Native.
 *
 * Production must provide an explicit HTTPS origin. Development falls back to
 * the emulator loopback so a fresh checkout can talk to the local FastAPI
 * service without configuration.
 */
export function resolveApiBaseUrl(input: ResolveApiBaseUrlInput): string {
  const trimmed = input.envUrl?.trim();
  if (trimmed) {
    return trimmed.replace(/\/+$/, "");
  }
  if (input.variant === "production") {
    throw new Error(
      "EXPO_PUBLIC_API_URL must be set for production builds.",
    );
  }
  return input.platform === "android"
    ? "http://10.0.2.2:8000"
    : "http://localhost:8000";
}
