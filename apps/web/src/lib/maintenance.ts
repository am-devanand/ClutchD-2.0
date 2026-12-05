/**
 * Maintenance reminders derived from a vehicle's own odometer reading.
 *
 * Nothing here invents service history. The intervals are the standard Indian
 * passenger-car guidance (oil every 10,000 km, a fuller check every 20,000 km)
 * applied to the odometer the customer entered in their Virtual Garage. When a
 * vehicle has no odometer reading there is no reminder — the UI says so rather
 * than guessing.
 */

export type ReminderStatus = "due" | "soon" | "ok" | "unknown";

export interface MaintenanceReminder {
  id: "oil" | "service" | "inspection";
  /** Kilometers at which this reminder is next due, or null when unknown. */
  dueAtKm: number | null;
  /** Kilometers left before the reminder is due, or null when unknown. */
  remainingKm: number | null;
  status: ReminderStatus;
}

const INTERVALS: ReadonlyArray<{ id: MaintenanceReminder["id"]; km: number }> = [
  { id: "oil", km: 10_000 },
  { id: "service", km: 20_000 },
  { id: "inspection", km: 30_000 },
];

/** Below this many kilometers remaining a reminder reads as "due soon". */
export const SOON_THRESHOLD_KM = 1_500;

function statusFor(remaining: number | null): ReminderStatus {
  if (remaining === null) return "unknown";
  if (remaining <= 0) return "due";
  if (remaining <= SOON_THRESHOLD_KM) return "soon";
  return "ok";
}

/**
 * The next occurrence of each interval after the current odometer reading.
 * A reading exactly on an interval counts as due now, not as already passed.
 */
export function remindersFor(odometerKm: number | null | undefined): MaintenanceReminder[] {
  const odo = typeof odometerKm === "number" && Number.isFinite(odometerKm) ? odometerKm : null;
  return INTERVALS.map(({ id, km }) => {
    if (odo === null) {
      return { id, dueAtKm: km, remainingKm: null, status: "unknown" as ReminderStatus };
    }
    const dueAt = Math.ceil((odo + 1) / km) * km;
    const remaining = dueAt - odo;
    return {
      id,
      dueAtKm: dueAt,
      remainingKm: remaining,
      status: statusFor(remaining),
    };
  });
}

/** The single most urgent reminder, used by the compact home card. */
export function nextReminder(odometerKm: number | null | undefined): MaintenanceReminder | null {
  const list = remindersFor(odometerKm).filter((item) => item.status !== "unknown");
  if (list.length === 0) return null;
  return [...list].sort((a, b) => (a.remainingKm ?? Infinity) - (b.remainingKm ?? Infinity))[0]!;
}

/** Service history is any booking that consumed this vehicle and is closed. */
export function servicesForVehicle<
  T extends { vehicle_id: string; status: string },
>(bookings: readonly T[] | null | undefined, vehicleId: string): T[] {
  if (!bookings) return [];
  return bookings.filter(
    (booking) =>
      booking.vehicle_id === vehicleId &&
      (booking.status === "completed" || booking.status === "cancelled"),
  );
}
