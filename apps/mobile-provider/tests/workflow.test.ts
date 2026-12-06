import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  countActiveJobs,
  isActiveJob,
  nextProviderAction,
} from "../src/lib/provider-workflow.ts";

describe("provider job workflow", () => {
  it("mirrors the server provider edges", () => {
    assert.equal(nextProviderAction("assigned")?.status, "en_route");
    assert.equal(nextProviderAction("en_route")?.status, "in_progress");
    assert.equal(nextProviderAction("in_progress")?.status, "payment_pending");
  });

  it("offers no action for terminal or unknown states", () => {
    assert.equal(nextProviderAction("payment_pending"), null);
    assert.equal(nextProviderAction("completed"), null);
    assert.equal(nextProviderAction("cancelled"), null);
    assert.equal(nextProviderAction("searching"), null);
    assert.equal(nextProviderAction("mystery"), null);
  });

  it("labels each action through the dictionary", () => {
    assert.equal(nextProviderAction("assigned")?.labelKey, "jobs.action.en_route");
    assert.equal(
      nextProviderAction("in_progress")?.labelKey,
      "jobs.action.payment_pending",
    );
  });

  it("counts active jobs only", () => {
    assert.equal(isActiveJob("assigned"), true);
    assert.equal(isActiveJob("payment_pending"), true);
    assert.equal(isActiveJob("completed"), false);
    assert.equal(isActiveJob("cancelled"), false);
    assert.equal(
      countActiveJobs(["assigned", "completed", "en_route", "expired"]),
      2,
    );
  });
});
