import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDistance,
  formatKm,
  formatMoney,
  formatOdometer,
  formatPaiseRange,
  humanise,
  statusTone,
} from "../src/lib/format.ts";

test("formatMoney renders whole rupees without decimals", () => {
  assert.equal(formatMoney(0), "₹0");
  assert.equal(formatMoney(123_400), "₹1,234");
  assert.equal(formatMoney(12_345_600), "₹1,23,456");
});

test("formatMoney keeps paise only when needed", () => {
  assert.equal(formatMoney(123_456), "₹1,234.56");
  assert.equal(formatMoney(null), "—");
});

test("formatMoney rejects non-integer paise", () => {
  assert.throws(() => formatMoney(12.5), TypeError);
});

test("formatPaiseRange joins two formatted amounts", () => {
  assert.equal(formatPaiseRange(20_000, 80_000), "₹200 – ₹800");
});

test("formatDistance switches from metres to kilometres", () => {
  assert.equal(formatDistance(850), "850 m");
  assert.equal(formatDistance(2_400), "2.4 km");
  assert.equal(formatDistance(12_600), "13 km");
  assert.equal(formatDistance(null), "—");
});

test("formatKm keeps one decimal below ten kilometres", () => {
  assert.equal(formatKm(0), "0.0 km");
  assert.equal(formatKm(7.25), "7.3 km");
  assert.equal(formatKm(21.4), "21 km");
});

test("formatOdometer groups Indian-style digits", () => {
  assert.equal(formatOdometer(41_250), "41,250 km");
  assert.equal(formatOdometer(null), "—");
});

test("humanise rebuilds machine ids", () => {
  assert.equal(humanise("payment_pending"), "Payment Pending");
  assert.equal(humanise("virtual-garage"), "Virtual Garage");
  assert.equal(humanise(null), "");
});

test("statusTone maps booking and provider statuses", () => {
  assert.equal(statusTone("searching"), "warning");
  assert.equal(statusTone("en_route"), "progress");
  assert.equal(statusTone("completed"), "success");
  assert.equal(statusTone("cancelled"), "danger");
  assert.equal(statusTone("something_else"), "neutral");
});
