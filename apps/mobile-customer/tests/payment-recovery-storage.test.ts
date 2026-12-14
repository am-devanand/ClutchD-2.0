import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  clearPaymentRecoveryContext,
  readPaymentRecoveryContext,
  savePaymentRecoveryContext,
  type RecoveryStore,
} from "../src/lib/payment-recovery-storage.ts";
import {
  PAYMENT_RECOVERY_MAX_AGE_MS,
  PAYMENT_RECOVERY_STORAGE_KEY,
} from "../src/lib/payments.ts";

const BOOKING_ID = "22222222-2222-4222-8222-222222222222";

function memoryStore(initial: Record<string, string> = {}): {
  store: RecoveryStore;
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    store: {
      getItemAsync: async (key) => data.get(key) ?? null,
      setItemAsync: async (key, value) => {
        data.set(key, value);
      },
      deleteItemAsync: async (key) => {
        data.delete(key);
      },
    },
  };
}

describe("payment recovery storage", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");

  it("persists only the booking id and creation timestamp", async () => {
    const { store, data } = memoryStore();
    await savePaymentRecoveryContext(store, BOOKING_ID, now);

    const raw = data.get(PAYMENT_RECOVERY_STORAGE_KEY);
    assert.ok(raw);
    assert.deepEqual(JSON.parse(raw), {
      booking_id: BOOKING_ID,
      created_at: now,
    });
    assert.equal(raw.includes("checkout"), false);
    assert.equal(raw.includes("token"), false);
    assert.equal(raw.includes("signature"), false);
    assert.equal(raw.includes("status"), false);
  });

  it("reads a fresh context back", async () => {
    const { store } = memoryStore();
    await savePaymentRecoveryContext(store, BOOKING_ID, now);
    assert.deepEqual(await readPaymentRecoveryContext(store, now + 1_000), {
      booking_id: BOOKING_ID,
      created_at: now,
    });
  });

  it("expires a stale context instead of routing to a stale booking", async () => {
    const { store } = memoryStore();
    await savePaymentRecoveryContext(store, BOOKING_ID, now);
    assert.equal(
      await readPaymentRecoveryContext(
        store,
        now + PAYMENT_RECOVERY_MAX_AGE_MS + 1,
      ),
      null,
    );
  });

  it("ignores malformed stored data", async () => {
    for (const value of [
      "not-json",
      "{}",
      JSON.stringify({ booking_id: "bad", created_at: now }),
      JSON.stringify({ booking_id: BOOKING_ID, created_at: "yesterday" }),
    ]) {
      const { store } = memoryStore({ [PAYMENT_RECOVERY_STORAGE_KEY]: value });
      assert.equal(await readPaymentRecoveryContext(store, now), null);
    }
  });

  it("refuses to store an invalid booking id", async () => {
    const { store, data } = memoryStore();
    await assert.rejects(() =>
      savePaymentRecoveryContext(store, "not-a-uuid", now),
    );
    assert.equal(data.size, 0);
  });

  it("clears the context after authoritative recovery", async () => {
    const { store, data } = memoryStore();
    await savePaymentRecoveryContext(store, BOOKING_ID, now);
    await clearPaymentRecoveryContext(store);
    assert.equal(data.size, 0);
    assert.equal(await readPaymentRecoveryContext(store, now), null);
  });
});
