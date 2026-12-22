/**
 * Integer currency helpers for Twiggy Genie.
 *
 * RULE: All money inside the database and backend calculations is stored as
 * integer PAISE (₹1 = 100 paise) so percentage math like 5% GST never suffers
 * floating-point rounding drift (e.g., 5% of ₹343 = 1715 paise = ₹17.15 exact).
 */

export const PAISE_PER_RUPEE = 100;

/**
 * High-value confirmation threshold: orders strictly above ₹2,000 require
 * a second explicit confirmation (M5 guardrail).
 */
export const HIGH_VALUE_THRESHOLD_PAISE = 200_000;

/** Convert whole or decimal INR rupees into rounded integer paise. */
export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) {
    throw new Error(`Invalid rupee amount: ${String(rupees)}`);
  }
  return Math.round(rupees * PAISE_PER_RUPEE);
}

/** Convert integer paise back to INR rupees (for display or JSON fields). */
export function paiseToRupees(paise: number): number {
  if (!Number.isInteger(paise)) {
    throw new Error(`Expected integer paise amount, received: ${String(paise)}`);
  }
  return paise / PAISE_PER_RUPEE;
}

/** Format integer paise into a human-friendly INR string (e.g., "₹343" or "₹343.15"). */
export function formatInrFromPaise(paise: number): string {
  const rupees = paiseToRupees(paise);
  const hasDecimals = paise % PAISE_PER_RUPEE !== 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(rupees);
}

/** Returns true strictly when total exceeds ₹2,000 (200,000 paise). */
export function requiresSecondConfirmation(totalPaise: number): boolean {
  if (!Number.isInteger(totalPaise) || totalPaise < 0) {
    throw new Error(`Expected non-negative integer paise, received: ${String(totalPaise)}`);
  }
  return totalPaise > HIGH_VALUE_THRESHOLD_PAISE;
}
