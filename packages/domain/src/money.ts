/**
 * Money helpers. INR only in V2 launch; every amount is an integer number of
 * paise (1 rupee = 100 paise). Floating-point rupees must never cross the API
 * boundary.
 */

export const PAISE_PER_RUPEE = 100;

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) throw new TypeError("rupees must be finite");
  return Math.round(rupees * PAISE_PER_RUPEE);
}

export function paiseToRupees(paise: number): number {
  if (!Number.isInteger(paise)) throw new TypeError("paise must be an integer");
  return paise / PAISE_PER_RUPEE;
}

/** Sum of integer paise values, with an integer guard. */
export function sumPaise(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isInteger(value)) throw new TypeError("paise must be an integer");
    total += value;
  }
  return total;
}

export function formatInr(paise: number, options: { withPaise?: boolean } = {}): string {
  if (!Number.isInteger(paise)) throw new TypeError("paise must be an integer");
  const withPaise = options.withPaise ?? false;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: withPaise ? 2 : 0,
    maximumFractionDigits: withPaise ? 2 : 0,
  }).format(paise / PAISE_PER_RUPEE);
}
