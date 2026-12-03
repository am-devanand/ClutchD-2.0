"use client";

/**
 * Visibility-aware polling.
 *
 * The dashboard and booking screens refresh data in the background. A plain
 * `setInterval` keeps hammering the API in hidden tabs, can overlap requests
 * when one poll is slow, and leaks listeners when a screen unmounts.
 *
 * `createVisibilityPoller` is deliberately framework-free so the timer and
 * listener behaviour can be unit tested without a browser. The React wrapper
 * only supplies the real `document`/`window` implementations.
 */

import { useEffect, useRef } from "react";

export interface VisibilityPollerOptions {
  intervalMs: number;
  run: () => void | Promise<void>;
  isHidden: () => boolean;
  setIntervalFn?: (callback: () => void, ms: number) => number;
  clearIntervalFn?: (handle: number) => void;
  addVisibilityListener?: (listener: () => void) => void;
  removeVisibilityListener?: (listener: () => void) => void;
}

export interface VisibilityPoller {
  /** Register the interval and visibility listener. Safe to call twice. */
  start: () => void;
  /** Clear the interval and remove the listener. Safe to call twice. */
  stop: () => void;
  /**
   * Run one poll now. Returns immediately when hidden, stopped or another
   * poll is still in flight, so overlapping ticks can never stack requests.
   */
  refresh: () => Promise<void>;
}

export function createVisibilityPoller({
  intervalMs,
  run,
  isHidden,
  setIntervalFn = (callback, ms) => window.setInterval(callback, ms),
  clearIntervalFn = (handle) => window.clearInterval(handle),
  addVisibilityListener = (listener) =>
    document.addEventListener("visibilitychange", listener),
  removeVisibilityListener = (listener) =>
    document.removeEventListener("visibilitychange", listener),
}: VisibilityPollerOptions): VisibilityPoller {
  let handle: number | null = null;
  let started = false;
  let stopped = true;
  let inFlight = false;

  const refresh = async () => {
    if (stopped || inFlight || isHidden()) return;
    inFlight = true;
    try {
      await run();
    } catch {
      // A transient API failure must not break the screen or the next tick.
      // Callers update their own error state from inside `run`.
    } finally {
      inFlight = false;
    }
  };

  const onVisibilityChange = () => {
    if (!isHidden()) void refresh();
  };

  const start = () => {
    if (started) return;
    started = true;
    stopped = false;
    handle = setIntervalFn(() => {
      void refresh();
    }, intervalMs);
    addVisibilityListener(onVisibilityChange);
  };

  const stop = () => {
    if (!started) return;
    started = false;
    stopped = true;
    if (handle !== null) {
      clearIntervalFn(handle);
      handle = null;
    }
    removeVisibilityListener(onVisibilityChange);
  };

  return { start, stop, refresh };
}

/**
 * Poll while `enabled` and the tab is visible. The callback is kept in a ref so
 * a new render does not tear down and re-register the interval; only a change
 * to `enabled` or `intervalMs` restarts it.
 */
export function useVisibilityPolling(
  run: () => void | Promise<void>,
  intervalMs: number,
  enabled = true,
): void {
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const poller = createVisibilityPoller({
      intervalMs,
      run: () => runRef.current(),
      isHidden: () => document.visibilityState === "hidden",
    });
    poller.start();
    return () => poller.stop();
  }, [enabled, intervalMs]);
}
