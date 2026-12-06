import type { Provider } from "@clutchd/contracts";
import type { MobileApiError } from "@clutchd/mobile-core/api";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { fetchMyProviders } from "../lib/providers-api.ts";
import { useSession } from "./session-provider.tsx";

const EMPTY_PROVIDERS: Provider[] = [];

interface ProviderContextValue {
  providers: Provider[];
  activeProvider: Provider | null;
  setActiveProviderId: (id: string) => void;
  loading: boolean;
  refreshing: boolean;
  error: MobileApiError | null;
  reload: () => void;
  reloadAsync: () => Promise<Provider[] | null>;
}

const ProviderContext = createContext<ProviderContextValue | null>(null);

/**
 * Loads the signed-in user's provider profiles once for the authenticated
 * area. A user may own several capabilities; the selected profile drives the
 * dashboard, offers and jobs screens.
 */
export function ProviderProvider({ children }: { children: ReactNode }) {
  const { api } = useSession();
  const resource = useApiResource(
    (signal) => fetchMyProviders(api, signal),
    [api],
  );

  const providers = resource.data ?? EMPTY_PROVIDERS;
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    if (providers.length === 0) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    if (!activeId || !providers.some((provider) => provider.id === activeId)) {
      setActiveId(providers[0]!.id);
    }
  }, [providers, activeId]);

  const activeProvider =
    providers.find((provider) => provider.id === activeId) ??
    providers[0] ??
    null;

  const setActiveProviderId = useCallback((id: string) => {
    setActiveId(id);
  }, []);

  const value = useMemo<ProviderContextValue>(
    () => ({
      providers,
      activeProvider,
      setActiveProviderId,
      loading: resource.loading,
      refreshing: resource.refreshing,
      error: resource.error,
      reload: resource.reload,
      reloadAsync: resource.refetch,
    }),
    [
      providers,
      activeProvider,
      setActiveProviderId,
      resource.loading,
      resource.refreshing,
      resource.error,
      resource.reload,
      resource.refetch,
    ],
  );

  return (
    <ProviderContext.Provider value={value}>
      {children}
    </ProviderContext.Provider>
  );
}

export function useProviders(): ProviderContextValue {
  const value = useContext(ProviderContext);
  if (!value) {
    throw new Error("useProviders must be used inside ProviderProvider");
  }
  return value;
}
