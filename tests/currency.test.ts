import { describe, expect, it } from "vitest";
import {
  formatInrFromPaise,
  HIGH_VALUE_THRESHOLD_PAISE,
  paiseToRupees,
  requiresSecondConfirmation,
  rupeesToPaise,
} from "@/lib/currency";

describe("currency helpers (integer paise)", () => {
  it("converts rupees to exact integer paise", () => {
    expect(rupeesToPaise(343)).toBe(34300);
    expect(rupeesToPaise(17.15)).toBe(1715);
    expect(rupeesToPaise(0)).toBe(0);
  });

  it("converts integer paise back to rupees", () => {
    expect(paiseToRupees(34300)).toBe(343);
    expect(paiseToRupees(1715)).toBe(17.15);
  });

  it("rejects non-integer paise and non-finite rupees", () => {
    expect(() => paiseToRupees(12.5)).toThrow();
    expect(() => rupeesToPaise(Number.NaN)).toThrow();
  });

  it("formats INR cleanly", () => {
    expect(formatInrFromPaise(34300)).toContain("343");
    expect(formatInrFromPaise(1715)).toContain("17.15");
  });

  it("enforces strictly > ₹2,000 (200,000 paise) for second confirmation", () => {
    expect(HIGH_VALUE_THRESHOLD_PAISE).toBe(200000);
    expect(requiresSecondConfirmation(199999)).toBe(false);
    expect(requiresSecondConfirmation(200000)).toBe(false);
    expect(requiresSecondConfirmation(200001)).toBe(true);
  });
});
