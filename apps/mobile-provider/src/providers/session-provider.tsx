import * as SplashScreen from "expo-splash-screen";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type { ApiClient } from "@clutchd/mobile-core/api";
import type {
  RegisterInput,
  SessionController,
  SessionSnapshot,
  SessionUser,
} from "@clutchd/mobile-core/session";

import { createAppSession } from "../lib/session.ts";

SplashScreen.preventAutoHideAsync().catch(() => {
  // The splash screen may already be hidden during a fast refresh.
});

interface SessionContextValue {
  session: SessionController;
  api: ApiClient;
  snapshot: SessionSnapshot;
  signIn: (
    email: string,
    password: string,
    totpCode?: string,
  ) => Promise<SessionUser>;
  signUp: (input: RegisterInput) => Promise<SessionUser>;
  signOut: () => Promise<void>;
  retryRestore: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const app = useMemo(() => createAppSession(), []);
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(() =>
    app.session.getSnapshot(),
  );

  useEffect(() => {
    const unsubscribe = app.session.subscribe(setSnapshot);
    app.session.bootstrap().catch(() => {
      // bootstrap records the failure in the snapshot; the entry screen shows
      // a retry affordance for transient failures.
    });
    return unsubscribe;
  }, [app]);

  useEffect(() => {
    if (snapshot.status !== "restoring") {
      SplashScreen.hideAsync().catch(() => {
        // Already hidden.
      });
    }
  }, [snapshot.status]);

  const signIn = useCallback(
    (email: string, password: string, totpCode?: string) =>
      app.session.login({ email, password, totpCode }),
    [app],
  );

  const signUp = useCallback(
    (input: RegisterInput) => app.session.register(input),
    [app],
  );

  const signOut = useCallback(() => app.session.logout(), [app]);

  const retryRestore = useCallback(() => app.session.bootstrap(), [app]);

  const value = useMemo<SessionContextValue>(
    () => ({
      session: app.session,
      api: app.api,
      snapshot,
      signIn,
      signUp,
      signOut,
      retryRestore,
    }),
    [app, snapshot, signIn, signUp, signOut, retryRestore],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error("useSession must be used inside SessionProvider");
  }
  return value;
}
