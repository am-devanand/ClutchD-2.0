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

export interface AsyncActionState {
  loading: boolean;
  error: MobileApiError | null;
}

/**
 * Framework-free core of `useAsyncAction`, exported so its cancellation and
 * unmount guarantees can be unit-tested without a React renderer.
 *
 * Ordering guarantees:
 * - starting a new run aborts the previous one, so a slow first request cannot
 *   overwrite the result of a faster second request;
 * - a run that settles after `unmount()` (sign-out, navigation) is ignored and
 *   never writes state;
 * - an aborted run never produces an error toast.
 */
export class AsyncActionRunner<Args extends unknown[], T> {
  private mounted = true;
  private controller: AbortController | null = null;
  private state: AsyncActionState = { loading: false, error: null };
  private action: (signal: AbortSignal, ...args: Args) => Promise<T>;
  private readonly onChange: (state: AsyncActionState) => void;

  constructor(
    action: (signal: AbortSignal, ...args: Args) => Promise<T>,
    onChange: (state: AsyncActionState) => void = () => {},
  ) {
    this.action = action;
    this.onChange = onChange;
  }

  setAction(action: (signal: AbortSignal, ...args: Args) => Promise<T>): void {
    this.action = action;
  }

  getState(): AsyncActionState {
    return this.state;
  }

  private update(patch: Partial<AsyncActionState>): void {
    this.state = { ...this.state, ...patch };
    if (this.mounted) this.onChange(this.state);
  }

  async run(...args: Args): Promise<T | null> {
    if (!this.mounted) return null;

    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.update({ loading: true, error: null });

    try {
      const value = await this.action(controller.signal, ...args);
      if (!this.mounted || controller.signal.aborted) return null;
      return value;
    } catch (cause) {
      if (!this.mounted || controller.signal.aborted) return null;
      const failure = asMobileError(cause);
      if (failure.kind === "aborted") return null;
      this.update({ error: failure });
      return null;
    } finally {
      if (this.mounted && this.controller === controller) {
        this.controller = null;
        this.update({ loading: false });
      }
    }
  }

  cancel(): void {
    this.controller?.abort();
    this.controller = null;
    if (this.mounted) this.update({ loading: false });
  }

  unmount(): void {
    this.mounted = false;
    this.controller?.abort();
    this.controller = null;
  }

  /** Re-arms a runner after a React effect re-mount (Strict Mode). */
  mount(): void {
    this.mounted = true;
  }

  reset(): void {
    this.update({ error: null });
  }
}

export interface AsyncAction<Args extends unknown[], T> {
  run(...args: Args): Promise<T | null>;
  /** Aborts the in-flight action; its result and error are ignored. */
  cancel(): void;
  loading: boolean;
  error: MobileApiError | null;
  reset(): void;
}

/**
 * Small mutation helper with loading and PII-safe error state.
 *
 * The action receives an `AbortSignal` as its first argument so a network call
 * can be cancelled. The unmount/cancel behaviour lives in `AsyncActionRunner`
 * and is covered by unit tests.
 */
export function useAsyncAction<Args extends unknown[], T>(
  action: (signal: AbortSignal, ...args: Args) => Promise<T>,
): AsyncAction<Args, T> {
  const actionRef = useRef(action);
  actionRef.current = action;

  const [state, setState] = useState<AsyncActionState>({
    loading: false,
    error: null,
  });

  const runnerRef = useRef<AsyncActionRunner<Args, T> | null>(null);
  if (runnerRef.current === null) {
    runnerRef.current = new AsyncActionRunner<Args, T>(
      (signal, ...args) => actionRef.current(signal, ...args),
      setState,
    );
  }
  const runner = runnerRef.current;
  runner.setAction((signal, ...args) => actionRef.current(signal, ...args));

  useEffect(() => {
    runner.mount();
    return () => runner.unmount();
  }, [runner]);

  const run = useCallback(
    (...args: Args) => runner.run(...args),
    [runner],
  );
  const cancel = useCallback(() => runner.cancel(), [runner]);
  const reset = useCallback(() => runner.reset(), [runner]);

  return { run, cancel, loading: state.loading, error: state.error, reset };
}
