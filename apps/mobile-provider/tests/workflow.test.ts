import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  countActiveJobs,
  isActiveJob,
  jobListAction,
  jobListNote,
  nextProviderAction,
} from "../src/lib/provider-workflow.ts";

describe("provider job workflow", () => {
  it("mirrors the server provider status edges", () => {
    assert.equal(nextProviderAction("assigned")?.status, "en_route");
    assert.equal(nextProviderAction("en_route")?.status, "in_progress");
  });

  it("never mutates in_progress to payment_pending", () => {
    // Finalisation is `POST /bookings/{id}/finalize`, not a status update.
    assert.equal(nextProviderAction("in_progress"), null);
    assert.equal(nextProviderAction("payment_pending"), null);
  });

  it("offers no action for terminal or unknown states", () => {
    assert.equal(nextProviderAction("completed"), null);
    assert.equal(nextProviderAction("cancelled"), null);
    assert.equal(nextProviderAction("expired"), null);
    assert.equal(nextProviderAction("searching"), null);
    assert.equal(nextProviderAction("mystery"), null);
  });

  it("labels each direct action through the dictionary", () => {
    assert.equal(nextProviderAction("assigned")?.labelKey, "jobs.action.en_route");
    assert.equal(
      nextProviderAction("en_route")?.labelKey,
      "jobs.action.in_progress",
    );
  });

  it("groups payment_pending with active jobs", () => {
    for (const status of [
      "assigned",
      "en_route",
      "in_progress",
      "payment_pending",
    ]) {
      assert.equal(isActiveJob(status), true, status);
    }
    for (const status of ["completed", "cancelled", "expired"]) {
      assert.equal(isActiveJob(status), false, status);
    }
    assert.equal(
      countActiveJobs([
        "assigned",
        "completed",
        "payment_pending",
        "expired",
      ]),
      2,
    );
  });

  it("routes owners to the invoice form from in_progress", () => {
    assert.deepEqual(
      jobListAction({ status: "in_progress", can_invoice: true }),
      {
        kind: "open_invoice",
        labelKey: "jobs.action.create_invoice",
        hintKey: "jobs.a11y.invoice",
      },
    );
  });

  it("fails a member's invoice capability closed", () => {
    for (const canInvoice of [false, undefined, null, "true", 1]) {
      const action = jobListAction({
        status: "in_progress",
        can_invoice: canInvoice as unknown as boolean,
      });
      assert.equal(action?.kind, "open_job");
      assert.equal(action?.labelKey, "jobs.action.view_job");
      assert.equal(action?.hintKey, "jobs.a11y.openJob");
    }
    assert.equal(
      jobListNote({
        status: "in_progress",
        can_invoice: false,
      }),
      "invoice.ownerOnlyShort",
    );
  });

  it("opens a read-only invoice for payment_pending", () => {
    assert.deepEqual(jobListAction({ status: "payment_pending" }), {
      kind: "open_invoice",
      labelKey: "jobs.action.view_invoice",
      hintKey: "jobs.a11y.invoice",
    });
    assert.equal(
      jobListNote({ status: "payment_pending" }),
      "invoice.awaitingPayment",
    );
  });

  it("keeps direct status CTAs off the invoice states", () => {
    assert.deepEqual(jobListAction({ status: "assigned" }), {
      kind: "status",
      nextStatus: "en_route",
      labelKey: "jobs.action.en_route",
      hintKey: "jobs.a11y.status",
    });
    assert.deepEqual(jobListAction({ status: "en_route" }), {
      kind: "status",
      nextStatus: "in_progress",
      labelKey: "jobs.action.in_progress",
      hintKey: "jobs.a11y.status",
    });
  });

  it("describes every CTA with a matching screen-reader hint", () => {
    const actions = [
      jobListAction({ status: "assigned" }),
      jobListAction({ status: "en_route" }),
      jobListAction({ status: "in_progress", can_invoice: true }),
      jobListAction({ status: "in_progress", can_invoice: false }),
      jobListAction({ status: "payment_pending" }),
    ];
    for (const action of actions) {
      assert.ok(action, "expected an action");
      assert.ok(action.hintKey.length > 0, action.labelKey);
    }
    assert.equal(
      jobListAction({ status: "assigned" })?.hintKey,
      "jobs.a11y.status",
    );
    assert.equal(
      jobListAction({ status: "payment_pending" })?.hintKey,
      "jobs.a11y.invoice",
    );
  });

  it("shows no CTA on terminal jobs", () => {
    for (const status of ["completed", "cancelled", "expired"] as const) {
      assert.equal(jobListAction({ status }), null, status);
      assert.equal(jobListNote({ status }), null, status);
    }
  });
});
