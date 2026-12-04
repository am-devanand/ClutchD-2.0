import assert from "node:assert/strict";
import test from "node:test";
import { createVisibilityPoller } from "../src/lib/polling.ts";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function harness(
  run: () => void | Promise<void>,
  initialHidden = false,
) {
  let hidden = initialHidden;
  let nextHandle = 1;
  const timers = new Map<number, () => void>();
  let listener: (() => void) | null = null;
  let addedListeners = 0;
  let removedListeners = 0;
  let setTimerCalls = 0;

  const poller = createVisibilityPoller({
    intervalMs: 15_000,
    run,
    isHidden: () => hidden,
    setIntervalFn: (callback) => {
      setTimerCalls += 1;
      const handle = nextHandle++;
      timers.set(handle, callback);
      return handle;
    },
    clearIntervalFn: (handle) => {
      timers.delete(handle);
    },
    addVisibilityListener: (callback) => {
      addedListeners += 1;
      listener = callback;
    },
    removeVisibilityListener: (callback) => {
      if (listener === callback) listener = null;
      removedListeners += 1;
    },
  });

  return {
    poller,
    setHidden: (value: boolean) => {
      hidden = value;
    },
    fireInterval: () => {
      for (const callback of [...timers.values()]) callback();
    },
    fireVisibility: () => listener?.(),
    get listener() {
      return listener;
    },
    get timerCount() {
      return timers.size;
    },
    get addedListeners() {
      return addedListeners;
    },
    get removedListeners() {
      return removedListeners;
    },
    get setTimerCalls() {
      return setTimerCalls;
    },
  };
}

test("a visible tab polls on each interval", async () => {
  let calls = 0;
  const h = harness(() => {
    calls += 1;
  });
  h.poller.start();
  h.fireInterval();
  await flush();
  assert.equal(calls, 1);
  h.fireInterval();
  await flush();
  assert.equal(calls, 2);
  h.poller.stop();
});

test("a hidden tab skips both interval ticks and visibility events", async () => {
  let calls = 0;
  const h = harness(() => {
    calls += 1;
  }, true);
  h.poller.start();
  h.fireInterval();
  h.fireVisibility();
  await flush();
  assert.equal(calls, 0);
  h.poller.stop();
});

test("becoming visible refreshes immediately", async () => {
  let calls = 0;
  const h = harness(() => {
    calls += 1;
  }, true);
  h.poller.start();
  h.fireInterval();
  await flush();
  assert.equal(calls, 0);

  h.setHidden(false);
  h.fireVisibility();
  await flush();
  assert.equal(calls, 1);
  h.poller.stop();
});

test("overlapping ticks collapse into one in-flight request", async () => {
  let calls = 0;
  const deferred: { release: (() => void) | null } = { release: null };
  const h = harness(
    () =>
      new Promise<void>((resolve) => {
        calls += 1;
        deferred.release = resolve;
      }),
  );
  h.poller.start();

  h.fireInterval();
  await flush();
  assert.equal(calls, 1);

  // A slow poll finishes after the next interval would normally fire.
  h.fireInterval();
  h.fireVisibility();
  await flush();
  assert.equal(calls, 1);

  deferred.release?.();
  await flush();
  assert.equal(calls, 1);

  h.fireInterval();
  await flush();
  assert.equal(calls, 2);
  deferred.release?.();
  h.poller.stop();
});

test("start is idempotent and stop clears the timer and listener", async () => {
  let calls = 0;
  const h = harness(() => {
    calls += 1;
  });
  h.poller.start();
  h.poller.start();
  assert.equal(h.setTimerCalls, 1);
  assert.equal(h.addedListeners, 1);
  assert.equal(h.timerCount, 1);

  const staleTick = h.fireInterval;
  h.poller.stop();
  h.poller.stop();
  assert.equal(h.timerCount, 0);
  assert.equal(h.listener, null);
  assert.equal(h.removedListeners, 1);

  // A callback retained by the browser after clearInterval must not poll.
  staleTick();
  h.fireVisibility();
  await flush();
  assert.equal(calls, 0);
});
