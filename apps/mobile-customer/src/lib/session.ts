import { ApiClient } from "@clutchd/mobile-core/api";
import { SessionController } from "@clutchd/mobile-core/session";

import { createAuthGateway } from "./auth-api.ts";
import { currentApiBaseUrl } from "./config.ts";
import { secureTokenStorage } from "./secure-storage.ts";

export interface AppSession {
  session: SessionController;
  /** Authenticated client used by screens for data requests. */
  api: ApiClient;
}

export function createAppSession(): AppSession {
  const baseUrl = currentApiBaseUrl();

  // Auth calls are unauthenticated and never trigger the refresh interceptor.
  const authClient = new ApiClient({ baseUrl });
  const gateway = createAuthGateway(authClient);

  const session = new SessionController({
    gateway,
    storage: secureTokenStorage,
  });

  const api = new ApiClient({
    baseUrl,
    getAccessToken: () => session.currentAccessToken(),
    refreshAccessToken: () => session.refreshAccessToken(),
  });

  return { session, api };
}
