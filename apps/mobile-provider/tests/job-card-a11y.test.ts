import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { jobCardA11y } from "../src/lib/job-card-a11y.ts";

describe("job card accessibility", () => {
  it("exposes the card body as its own navigation control", () => {
    const a11y = jobCardA11y({
      title: "Brake pads",
      reference: "A1B2C3D4",
      cardHint: "Opens the job details",
    });

    assert.equal(a11y.card.role, "button");
    assert.match(a11y.card.label, /Brake pads/);
    assert.match(a11y.card.label, /A1B2C3D4/);
    assert.equal(a11y.card.hint, "Opens the job details");
    assert.equal(a11y.action, null);
  });

  it("keeps the action as a separate focusable control", () => {
    for (const actionLabel of [
      "Start journey",
      "Start work",
      "Create invoice",
      "View invoice",
    ]) {
      const a11y = jobCardA11y({
        title: "Brake pads",
        reference: "A1B2C3D4",
        cardHint: "Opens the job details",
        actionLabel,
        actionHint: "Runs the action",
      });

      assert.ok(a11y.action, actionLabel);
      assert.equal(a11y.action.role, "button", actionLabel);
      assert.equal(a11y.action.label, actionLabel);
      assert.equal(a11y.action.hint, "Runs the action");
      // The screen reader must not hear the card and action as one control.
      assert.notEqual(a11y.action.label, a11y.card.label);
    }
  });

  it("uses the action label as a fallback hint when none is supplied", () => {
    const a11y = jobCardA11y({
      title: "Brake pads",
      reference: "A1B2C3D4",
      cardHint: "Opens the job details",
      actionLabel: "View invoice",
    });
    assert.equal(a11y.action?.hint, "View invoice");
  });

  it("omits the action control for blank labels", () => {
    const a11y = jobCardA11y({
      title: "Brake pads",
      reference: "A1B2C3D4",
      cardHint: "Opens the job details",
      actionLabel: "   ",
    });
    assert.equal(a11y.action, null);
  });
});
