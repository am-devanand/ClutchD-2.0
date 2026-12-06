import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { AsyncActionRunner, type AsyncActionState } from "../src/hooks/index.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("AsyncActionRunner", () => {
  it("reports loading around a successful run", async () => {
    const states: AsyncActionState[] = [];
    const runner = new AsyncActionRunner(
      async () => "ok",
      (state) => states.push({ ...state }),
    );

    const result = await runner.run();

    assert.equal(result, "ok");
    assert.deepEqual(states, [
      { loading: true, error: null },
      { loading: false, error: null },
    ]);
  });

  it("ignores a result that settles after unmount", async () => {
    const gate = deferred<string>();
    const states: AsyncActionState[] = [];
    const runner = new AsyncActionRunner(
      async () => gate.promise,
      (state) => states.push({ ...state }),
    );

    const run = runner.run();
    // The action has started; unmount (sign-out / navigation) mid-flight.
    runner.unmount();
    const afterUnmount = states.length;
    gate.resolve("late");

    assert.equal(await run, null);
    // No loading=false or success state may be written after unmount.
    assert.equal(states.length, afterUnmount);
  });

  it("aborts the in-flight action when cancelled and never surfaces an error", async () => {
    const seen: { signal: AbortSignal | null } = { signal: null };
    const runner = new AsyncActionRunner<string[], string>(async (signal) => {
      seen.signal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    });

    const run = runner.run();
    runner.cancel();

    assert.equal(seen.signal?.aborted, true);
    assert.equal(await run, null);
    assert.equal(runner.getState().loading, false);
    assert.equal(runner.getState().error, null);
  });

  it("lets a newer run supersede a slower in-flight one", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    const runner = new AsyncActionRunner<string[], string>(async () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });

    const slow = runner.run();
    const fast = runner.run();
    second.resolve("second");
    assert.equal(await fast, "second");

    // The first run was superseded, so its late result is discarded.
    first.resolve("first");
    assert.equal(await slow, null);
    assert.equal(runner.getState().error, null);
  });

  it("records a non-abort failure as a PII-safe error", async () => {
    const runner = new AsyncActionRunner(async () => {
      throw new Error("server leaked customer@example.com");
    });

    assert.equal(await runner.run(), null);
    const state = runner.getState();
    assert.equal(state.loading, false);
    assert.equal(state.error?.kind, "network");
    // The thrown message is never copied onto the error object.
    assert.ok(!String(state.error?.message).includes("customer@example.com"));
  });

  it("does not start a run after unmount", async () => {
    let called = 0;
    const runner = new AsyncActionRunner(async () => {
      called += 1;
      return "value";
    });
    runner.unmount();

    assert.equal(await runner.run(), null);
    assert.equal(called, 0);
  });

  it("re-arms after a React Strict Mode effect remount", async () => {
    const runner = new AsyncActionRunner(async () => "value");
    runner.unmount();
    runner.mount();

    assert.equal(await runner.run(), "value");
  });
});
