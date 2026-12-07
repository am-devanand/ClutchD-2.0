import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  afterCreateAttempt,
  requestIdFor,
  startDraft,
} from "../src/lib/booking-draft.ts";

function sequence(ids: string[]): () => string {
  let index = 0;
  return () => ids[index++]!;
}

describe("booking draft request id", () => {
  it("keeps the same id across retries after a network failure", () => {
    const draft = startDraft(sequence(["req-1"]));
    const id = requestIdFor(draft);

    // Three failed attempts: every retry must send the original id so the
    // server can deduplicate a create that actually committed.
    let current = draft;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = afterCreateAttempt(current, "failure", sequence([]));
      assert.equal(result.created, false);
      assert.equal(requestIdFor(result.draft), id);
      current = result.draft;
    }
  });

  it("keeps the same id when the customer confirms the same draft repeatedly", () => {
    const draft = startDraft(sequence(["req-repeat"]));
    assert.equal(requestIdFor(draft), "req-repeat");
    // Reading the id is side-effect free: a double tap before either attempt
    // resolves sends the same value twice.
    assert.equal(requestIdFor(draft), "req-repeat");
  });

  it("rotates the id only after a successful create", () => {
    const draft = startDraft(sequence(["req-first"]));
    const result = afterCreateAttempt(draft, "success", sequence(["req-second"]));

    assert.equal(result.created, true);
    assert.equal(requestIdFor(result.draft), "req-second");
    // The old draft is untouched, so a late retry of the first attempt still
    // carries the id the server already knows.
    assert.equal(requestIdFor(draft), "req-first");
  });

  it("gives a second distinct booking a new id", () => {
    const createId = sequence(["req-one", "req-two", "req-three"]);
    const first = startDraft(createId);
    const afterFirst = afterCreateAttempt(first, "success", createId);

    assert.notEqual(
      requestIdFor(afterFirst.draft),
      requestIdFor(first),
    );

    const afterSecond = afterCreateAttempt(
      afterFirst.draft,
      "success",
      createId,
    );
    assert.equal(requestIdFor(afterFirst.draft), "req-two");
    assert.equal(afterSecond.created, true);
  });

  it("never reuses an id for two drafts from the default generator", () => {
    const first = startDraft();
    const second = startDraft();
    assert.notEqual(requestIdFor(first), requestIdFor(second));
  });
});
