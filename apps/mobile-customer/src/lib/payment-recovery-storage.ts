/**
 * Cold-start recovery context persistence.
 *
 * Only the pending booking id and its creation time are stored. The checkout
 * URL, raw token, signature, payment data and browser status are never written
 * to disk. The store is injected so the rules can be tested without a device.
 */

import {
  createPaymentRecoveryContext,
  parsePaymentRecoveryContext,
  PAYMENT_RECOVERY_STORAGE_KEY,
  serializePaymentRecoveryContext,
  type PaymentRecoveryContext,
} from "./payments.ts";

export interface RecoveryStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export async function savePaymentRecoveryContext(
  store: RecoveryStore,
  bookingId: string,
  now: number = Date.now(),
): Promise<PaymentRecoveryContext> {
  const context = createPaymentRecoveryContext(bookingId, now);
  await store.setItemAsync(
    PAYMENT_RECOVERY_STORAGE_KEY,
    serializePaymentRecoveryContext(context),
  );
  return context;
}

export async function readPaymentRecoveryContext(
  store: RecoveryStore,
  now: number = Date.now(),
): Promise<PaymentRecoveryContext | null> {
  const raw = await store.getItemAsync(PAYMENT_RECOVERY_STORAGE_KEY);
  return parsePaymentRecoveryContext(raw, now);
}

export async function clearPaymentRecoveryContext(
  store: RecoveryStore,
): Promise<void> {
  await store.deleteItemAsync(PAYMENT_RECOVERY_STORAGE_KEY);
}
