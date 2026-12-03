import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessAdmin,
  canOpenProviderConsole,
  hasRole,
  isActiveNav,
} from "../src/lib/navigation.ts";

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

test("active navigation matches a page and its nested routes only", () => {
  assert.equal(isActiveNav("/garages", "/garages"), true);
  assert.equal(isActiveNav("/garages/nearby", "/garages"), true);
  assert.equal(isActiveNav("/garage", "/garages"), false);
  assert.equal(isActiveNav("/garages", "/garage"), false);
  assert.equal(isActiveNav("/bookings/123", "/book"), false);
  assert.equal(isActiveNav("/bookings/123", "/bookings"), true);
});
