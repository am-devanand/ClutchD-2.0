"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { AuthResponse, User } from "@clutchd/contracts";
import { api, ApiError } from "./api";

interface SessionContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string, totpCode?: string) => Promise<User>;
  register: (input: {
    email: string;
    password: string;
    full_name: string;
    phone?: string;
    locale?: string;
  }) => Promise<User>;
  logout: () => Promise<void>;
  reload: () => Promise<User | null>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async (): Promise<User | null> => {
    try {
      const me = await api.get<User>("/api/v1/me");
      setUser(me);
      return me;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
        return null;
      }
      throw error;
    }
  }, []);

  useEffect(() => {
    let active = true;
    reload()
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const login = useCallback(async (email: string, password: string, totpCode?: string) => {
    const result = await api.post<AuthResponse>("/api/v1/auth/login", {
      email,
      password,
      totp_code: totpCode || null,
    });
    setUser(result.user);
    return result.user;
  }, []);

  const register = useCallback(
    async (input: {
      email: string;
      password: string;
      full_name: string;
      phone?: string;
      locale?: string;
    }) => {
      const result = await api.post<AuthResponse>("/api/v1/auth/register", input);
      setUser(result.user);
      return result.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.post("/api/v1/auth/logout");
    } catch {
      // Cookies may already be gone; clearing local state is still correct.
    }
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, register, logout, reload }),
    [user, loading, login, register, logout, reload],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider");
  return context;
}
