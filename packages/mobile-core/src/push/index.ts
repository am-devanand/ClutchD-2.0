/**
 * Push-notification orchestration, independent of the Expo runtime so it can
 * be unit-tested. The apps wire the real `expo-notifications` / `expo-device`
 * calls into these dependencies.
 *
 * Rules encoded here:
 * - never ask for permission without a product context (the caller decides
 *   when to call this);
 * - an Expo push token requires an EAS project id; without it we return an
 *   honest `unavailable` result rather than pretending delivery is configured;
 * - a denied permission is not retried in a loop.
 */

export type PushPlatform = "android" | "ios";

export interface PushPermission {
  granted: boolean;
  canAskAgain: boolean;
}

export interface PushDependencies {
  getPermissions(): Promise<PushPermission>;
  requestPermissions(): Promise<PushPermission>;
  getProjectId(): string | null;
  getExpoPushToken(projectId: string): Promise<string>;
  getPlatform(): string;
  registerDevice(token: string, platform: PushPlatform): Promise<void>;
}

export type PushOutcome =
  | { status: "registered"; token: string }
  | { status: "denied"; canAskAgain: boolean }
  | {
      status: "unavailable";
      reason:
        | "project_id_missing"
        | "unsupported_platform"
        | "registration_failed"
        | "simulator";
    };

export interface RegisterPushOptions {
  /** Ask the OS for permission if it has not been requested before. */
  requestIfNeeded?: boolean;
}

export async function registerForPush(
  deps: PushDependencies,
  options: RegisterPushOptions = {},
): Promise<PushOutcome> {
  const requestIfNeeded = options.requestIfNeeded ?? true;

  let permission = await deps.getPermissions();
  if (!permission.granted && requestIfNeeded && permission.canAskAgain) {
    permission = await deps.requestPermissions();
  }
  if (!permission.granted) {
    return { status: "denied", canAskAgain: permission.canAskAgain };
  }

  const platform = deps.getPlatform();
  if (platform !== "android" && platform !== "ios") {
    return { status: "unavailable", reason: "unsupported_platform" };
  }

  const projectId = deps.getProjectId();
  if (!projectId) {
    return { status: "unavailable", reason: "project_id_missing" };
  }

  try {
    const token = await deps.getExpoPushToken(projectId);
    if (!token) {
      return { status: "unavailable", reason: "registration_failed" };
    }
    await deps.registerDevice(token, platform);
    return { status: "registered", token };
  } catch {
    return { status: "unavailable", reason: "registration_failed" };
  }
}
