import { useCallback, useEffect, useRef, useState } from "react";

import { asMobileError, type MobileApiError } from "../api/errors.ts";

export interface ApiResource<T> {
  data: T | null;
  error: MobileApiError | null;
  loading: boolean;
  refreshing: boolean;
  reload(): void;
  /** Refetches immediately and resolves with the new data (or null). */
  refetch(): Promise<T | null>;
}

/**
 * Loads an API resource with cancellation and honest loading/error states.
 *
 * The loader receives an AbortSignal and must pass it to the API client. When
 * the screen unmounts or `deps` change, the in-flight request is aborted and
 * its result is ignored, so a stale response cannot overwrite newer data.
 */
export function useApiResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[] = [],
): ApiResource<T> {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<MobileApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setError(null);
    setRefreshing(data !== null);
    if (data === null) setLoading(true);

    loaderRef.current(controller.signal).then(
      (result) => {
        if (!active) return;
        setData(result);
        setLoading(false);
        setRefreshing(false);
      },
      (cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        const failure = asMobileError(cause);
        if (failure.kind === "aborted") return;
        setError(failure);
        setLoading(false);
        setRefreshing(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
    // The caller owns the dependency list; the loader itself is read from a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  const refetch = useCallback(async (): Promise<T | null> => {
    const controller = new AbortController();
    setRefreshing(true);
    try {
      const result = await loaderRef.current(controller.signal);
      setData(result);
      setError(null);
      setLoading(false);
      return result;
    } catch (cause) {
      const failure = asMobileError(cause);
      if (failure.kind !== "aborted") {
        setError(failure);
        setLoading(false);
      }
      return null;
    } finally {
      setRefreshing(false);
    }
  }, []);

  return { data, error, loading, refreshing, reload, refetch };
}

export interface AsyncAction<Args extends unknown[], T> {
  run(...args: Args): Promise<T | null>;
  loading: boolean;
  error: MobileApiError | null;
  reset(): void;
}

/** Small mutation helper with loading and PII-safe error state. */
export function useAsyncAction<Args extends unknown[], T>(
  action: (...args: Args) => Promise<T>,
): AsyncAction<Args, T> {
  const actionRef = useRef(action);
  actionRef.current = action;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<MobileApiError | null>(null);

  const run = useCallback(async (...args: Args): Promise<T | null> => {
    setLoading(true);
    setError(null);
    try {
      return await actionRef.current(...args);
    } catch (cause) {
      setError(asMobileError(cause));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const reset = useCallback(() => setError(null), []);

  return { run, loading, error, reset };
}
