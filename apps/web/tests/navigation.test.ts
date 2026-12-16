import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessAdmin,
  canOpenProviderConsole,
  hasRole,
  isActiveNav,
  isPublicCheckoutRoute,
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

test("public checkout routes are isolated from the customer app", () => {
  assert.equal(isPublicCheckoutRoute("/pay"), true);
  assert.equal(isPublicCheckoutRoute("/pay/return"), true);
  assert.equal(isPublicCheckoutRoute("/pay/return/"), true);
  assert.equal(isPublicCheckoutRoute("/pay?x=1"), true);
  assert.equal(isPublicCheckoutRoute("/payment"), false);
  assert.equal(isPublicCheckoutRoute("/payments"), false);
  assert.equal(isPublicCheckoutRoute("/dashboard"), false);
  assert.equal(isPublicCheckoutRoute(null), false);
  assert.equal(isPublicCheckoutRoute(""), false);
});
