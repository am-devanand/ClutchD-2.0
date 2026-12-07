/**
 * Lightweight scheduling presets for the booking wizard.
 *
 * A full date/time picker is deliberately out of scope for this milestone;
 * three honest choices cover the common cases without inventing a time zone
 * (the API stores timezone-aware ISO strings and the device supplies local
 * time).
 */

export type ScheduleChoice = "now" | "in2h" | "tomorrow";

export const SCHEDULE_CHOICES: readonly ScheduleChoice[] = [
  "now",
  "in2h",
  "tomorrow",
];

/** Returns the ISO instant to send, or null for "as soon as possible". */
export function scheduledAtFor(
  choice: ScheduleChoice,
  now: Date = new Date(),
): string | null {
  if (choice === "now") return null;

  const target = new Date(now.getTime());
  if (choice === "in2h") {
    target.setHours(target.getHours() + 2);
    return target.toISOString();
  }

  // Tomorrow morning, 09:00 local time.
  target.setDate(target.getDate() + 1);
  target.setHours(9, 0, 0, 0);
  return target.toISOString();
}
