import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { colors, spacing, statusTone, touchTarget, typography } from "../src/theme/index.ts";

describe("design tokens", () => {
  it("keeps the approved ClutchD palette", () => {
    assert.equal(colors.royal, "#0b2a5b");
    assert.equal(colors.electric, "#2563ff");
    assert.equal(colors.paper, "#f3f7fd");
    assert.equal(colors.ink, "#0a1b3d");
    assert.equal(colors.surface, "#ffffff");
  });

  it("meets the 48dp minimum touch target", () => {
    assert.ok(touchTarget >= 48);
    assert.ok(spacing.lg >= 16);
  });

  it("exposes a complete type scale", () => {
    for (const [name, token] of Object.entries(typography)) {
      assert.ok(token.fontSize > 0, `${name} fontSize`);
      assert.ok(token.lineHeight >= token.fontSize, `${name} lineHeight`);
    }
  });

  it("maps statuses to readable tones", () => {
    assert.equal(statusTone("completed").foreground, colors.ok);
    assert.equal(statusTone("cancelled").foreground, colors.danger);
    assert.equal(statusTone("assigned").foreground, colors.warn);
    assert.equal(statusTone("searching").foreground, colors.teal);
    assert.equal(statusTone("something-new").foreground, colors.teal);
  });
});
