import assert from "node:assert/strict";
import test from "node:test";
import { canAccessAdmin, canOpenProviderConsole, hasRole } from "../src/lib/navigation.ts";

test("admin access is role based", () => {
  assert.equal(canAccessAdmin({ roles: ["admin"] }), true);
  assert.equal(canAccessAdmin({ roles: ["customer"] }), false);
  assert.equal(canAccessAdmin({ roles: [] }), false);
  assert.equal(canAccessAdmin(null), false);
});

test("hasRole is case sensitive and null safe", () => {
  assert.equal(hasRole({ roles: ["provider"] }, "provider"), true);
  assert.equal(hasRole({ roles: ["provider"] }, "admin"), false);
  assert.equal(hasRole(undefined, "admin"), false);
});

test("the provider console only requires a session", () => {
  assert.equal(canOpenProviderConsole({ roles: ["customer"] }), true);
  assert.equal(canOpenProviderConsole(null), false);
});
