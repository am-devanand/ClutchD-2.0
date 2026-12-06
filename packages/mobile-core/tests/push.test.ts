import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { registerForPush, type PushDependencies } from "../src/push/index.ts";

function makeDeps(overrides: Partial<PushDependencies> = {}): PushDependencies {
  return {
    getPermissions: async () => ({ granted: true, canAskAgain: true }),
    requestPermissions: async () => ({ granted: true, canAskAgain: true }),
    getProjectId: () => "project-1",
    getExpoPushToken: async (projectId) => `ExponentPushToken[${projectId}]`,
    getPlatform: () => "android",
    registerDevice: async () => undefined,
    ...overrides,
  };
}

describe("push registration", () => {
  it("registers a granted device with the API", async () => {
    const registered: Array<{ token: string; platform: string }> = [];
    const outcome = await registerForPush(
      makeDeps({
        registerDevice: async (token, platform) => {
          registered.push({ token, platform });
        },
      }),
    );

    assert.deepEqual(outcome, {
      status: "registered",
      token: "ExponentPushToken[project-1]",
    });
    assert.deepEqual(registered, [
      { token: "ExponentPushToken[project-1]", platform: "android" },
    ]);
  });

  it("asks for permission once when the user has not decided", async () => {
    let asked = 0;
    const outcome = await registerForPush(
      makeDeps({
        getPermissions: async () => ({ granted: false, canAskAgain: true }),
        requestPermissions: async () => {
          asked += 1;
          return { granted: true, canAskAgain: true };
        },
      }),
    );

    assert.equal(asked, 1);
    assert.equal(outcome.status, "registered");
  });

  it("does not register when permission is denied", async () => {
    let registered = 0;
    const outcome = await registerForPush(
      makeDeps({
        getPermissions: async () => ({ granted: false, canAskAgain: false }),
        requestPermissions: async () => ({ granted: false, canAskAgain: false }),
        registerDevice: async () => {
          registered += 1;
        },
      }),
    );

    assert.deepEqual(outcome, { status: "denied", canAskAgain: false });
    assert.equal(registered, 0);
  });

  it("returns an honest configuration error without an EAS project id", async () => {
    const outcome = await registerForPush(makeDeps({ getProjectId: () => null }));
    assert.deepEqual(outcome, {
      status: "unavailable",
      reason: "project_id_missing",
    });
  });

  it("reports registration failure instead of pretending delivery works", async () => {
    const outcome = await registerForPush(
      makeDeps({
        getExpoPushToken: async () => {
          throw new Error("no network");
        },
      }),
    );
    assert.deepEqual(outcome, {
      status: "unavailable",
      reason: "registration_failed",
    });
  });

  it("rejects unsupported platforms", async () => {
    const outcome = await registerForPush(makeDeps({ getPlatform: () => "web" }));
    assert.deepEqual(outcome, {
      status: "unavailable",
      reason: "unsupported_platform",
    });
  });
});
