import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  formatInr,
  paiseToRupees,
  rupeesToPaise,
  sumPaise,
} from "../src/money.ts";

describe("money", () => {
  it("converts rupees to paise without float drift", () => {
    assert.equal(rupeesToPaise(0.1 + 0.2), 30);
    assert.equal(rupeesToPaise(1234.56), 123456);
    assert.equal(paiseToRupees(123456), 1234.56);
  });

  it("rejects non-integer paise", () => {
    assert.throws(() => sumPaise([1, 2.5]), TypeError);
    assert.throws(() => paiseToRupees(12.5), TypeError);
  });

  it("formats INR from paise", () => {
    assert.equal(formatInr(40000), "₹400");
    assert.equal(formatInr(123456), "₹1,235");
    assert.equal(formatInr(123456, { withPaise: true }), "₹1,234.56");
  });
});
