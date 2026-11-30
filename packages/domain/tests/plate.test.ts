import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  canonicalPlate,
  formatIndianPlate,
  formatPlateLive,
  isValidIndianPlate,
  parsePlate,
} from "../src/plate.ts";

describe("formatPlateLive", () => {
  it("formats progressively", () => {
    const cases: Array<[string, string]> = [
      ["", ""],
      ["T", "T"],
      ["t", "T"],
      ["TN", "TN"],
      ["TN3", "TN-3"],
      ["TN38", "TN-38"],
      ["TN38A", "TN-38-A"],
      ["TN38AB", "TN-38-AB"],
      ["TN38AB1", "TN-38-AB-1"],
      ["TN38AB1234", "TN-38-AB-1234"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(formatPlateLive(input), expected, `${input} -> ${expected}`);
    }
  });

  it("strips separators", () => {
    assert.equal(formatPlateLive("tn 38 ab 1234"), "TN-38-AB-1234");
    assert.equal(formatPlateLive("tn-38-ab-1234"), "TN-38-AB-1234");
  });

  it("is backspace safe", () => {
    assert.equal(formatPlateLive("TN-38-AB-123"), "TN-38-AB-123");
    assert.equal(formatPlateLive("TN-38-"), "TN-38");
    assert.equal(formatPlateLive("TN-38-A"), "TN-38-A");
  });

  it("does not fight digit-first input", () => {
    assert.equal(formatPlateLive("38TN"), "38TN");
    assert.equal(formatPlateLive("1"), "1");
  });

  it("caps groups and ignores overflow", () => {
    assert.equal(formatPlateLive("TN38AB12345"), "TN-38-AB-1234");
    assert.equal(formatPlateLive("TN38ABCD1234"), "TN-38-ABC");
  });

  it("supports 3-letter series", () => {
    assert.equal(formatPlateLive("TN38ABC"), "TN-38-ABC");
    assert.equal(formatPlateLive("TN38ABC1"), "TN-38-ABC-1");
    assert.equal(formatPlateLive("TN38ABC1234"), "TN-38-ABC-1234");
  });
});

describe("parsePlate / validity", () => {
  it("parses a valid Coimbatore plate", () => {
    assert.deepEqual(parsePlate("TN-38-AB-1234"), {
      state: "TN",
      district: "38",
      series: "AB",
      number: "1234",
    });
  });

  it("accepts BH-series style and rejects garbage", () => {
    assert.equal(isValidIndianPlate("TN38AB1234"), true);
    assert.equal(isValidIndianPlate("1234"), false);
    assert.equal(isValidIndianPlate(""), false);
    assert.equal(isValidIndianPlate("TNAB1234"), false);
  });
});

describe("display / canonical forms", () => {
  it("keeps 3-letter series", () => {
    assert.equal(formatIndianPlate("TN38AB1234"), "TN-38-AB-1234");
    assert.equal(formatIndianPlate("TN38ABC1234"), "TN-38-ABC-1234");
  });

  it("round-trips through canonical", () => {
    assert.equal(canonicalPlate("TN-38-AB-1234"), "TN38AB1234");
    assert.equal(canonicalPlate("TN-38-ABC-1234"), "TN38ABC1234");
    assert.ok(!canonicalPlate("TN-38-AB-1234").includes("-"));
  });

  it("returns original display input when unparseable", () => {
    assert.equal(formatIndianPlate("UNKNOWN"), "UNKNOWN");
    assert.equal(canonicalPlate("TN-38-"), "TN38");
  });
});
