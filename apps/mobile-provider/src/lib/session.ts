import { ApiClient } from "@clutchd/mobile-core/api";
import {
  SessionController,
  createAuthGateway,
} from "@clutchd/mobile-core/session";

import { currentApiBaseUrl } from "./config.ts";
import { secureTokenStorage } from "./secure-storage.ts";

export interface AppSession {
  session: SessionController;
  /** Authenticated client used by screens for data requests. */
  api: ApiClient;
}

export function createAppSession(): AppSession {
  const baseUrl = currentApiBaseUrl();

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
