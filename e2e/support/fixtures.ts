import { test as base, expect } from "@playwright/test";

export interface ConsoleGuard {
  errors: string[];
  /** Declare an expected browser error, e.g. an intentional 409 response. */
  allow: (pattern: RegExp | string) => void;
}

/**
 * Fail a test on any unexpected console error or uncaught page error.
 *
 * Intentional API conflicts make Chromium log "Failed to load resource … 409";
 * a test that exercises one must opt in with `consoleGuard.allow(/status of 409/)`.
 * Everything else stays fatal so a real application error cannot be hidden.
 */
export const test = base.extend<{ consoleGuard: ConsoleGuard }>({
  consoleGuard: [
    async ({ page }, use) => {
      const errors: string[] = [];
      const allowed: Array<RegExp | string> = [];

      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      page.on("pageerror", (error) => {
        errors.push(`pageerror: ${error.message}`);
      });

      await use({
        errors,
        allow: (pattern) => allowed.push(pattern),
      });

      const unexpected = errors.filter(
        (error) =>
          !allowed.some((pattern) =>
            typeof pattern === "string" ? error.includes(pattern) : pattern.test(error),
          ),
      );
      expect(
        unexpected,
        `Unexpected browser console errors:\n${unexpected.join("\n")}`,
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
