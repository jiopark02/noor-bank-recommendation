import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import {
  SAFETY_FLOOR_DEFAULT_CENTS,
  floorChangeNeedsConfirm,
  floorRequestFor,
} from "../safetyFloorClient";

/**
 * When changing the safety floor asks once before saving
 * (floorChangeNeedsConfirm, safetyFloorClient.ts): only when the new floor is
 * higher than the floor in use and more than the spendable cash.
 *
 * Mutations and the test each one turns red:
 *   the comparison with the floor in use dropped, so lowering asks   -> R3
 *   the comparison with the floor in use made >=, so keeping the
 *   same amount asks                                                 -> R4
 *   the comparison with the spendable cash dropped, so every raise
 *   asks                                                             -> R2
 *   the comparison with the spendable cash made >=                   -> R2
 *   both comparisons dropped, so a raise over the cash is not asked  -> R1
 *   the picker passing anything but the floor in use as the current
 *   floor, or calling the earlier two-argument check                 -> R6
 */
describe("safety floor confirmation on change", () => {
  it("R1 asks when the floor is raised above the spendable cash", () => {
    expect(floorChangeNeedsConfirm(50000, 100000, 80000)).toBe(true);
    expect(floorChangeNeedsConfirm(50000, 80001, 80000)).toBe(true);
    // A raise from a floor already above the cash still asks.
    expect(floorChangeNeedsConfirm(90000, 100000, 80000)).toBe(true);
  });

  it("R2 does not ask when the floor is raised to the spendable cash or below it", () => {
    expect(floorChangeNeedsConfirm(50000, 80000, 80000)).toBe(false);
    expect(floorChangeNeedsConfirm(50000, 75000, 80000)).toBe(false);
  });

  it("R3 does not ask when the floor is lowered, even below a floor over the cash", () => {
    expect(floorChangeNeedsConfirm(100000, 90000, 50000)).toBe(false);
    expect(floorChangeNeedsConfirm(100000, 50000, 80000)).toBe(false);
    expect(floorChangeNeedsConfirm(100000, 50001, 0)).toBe(false);
  });

  it("R4 does not ask when the floor stays the same amount, even over the cash", () => {
    expect(floorChangeNeedsConfirm(100000, 100000, 50000)).toBe(false);
    expect(floorChangeNeedsConfirm(50000, 50000, 80000)).toBe(false);
  });

  it("R5 compares the default by the amount it puts in use", () => {
    const reset = floorRequestFor("default", "");
    expect(reset.kind).toBe("store");
    if (reset.kind === "store") {
      // From a lower floor to the default, over the cash: a raise, asked.
      expect(floorChangeNeedsConfirm(50000, reset.inUseCents, SAFETY_FLOOR_DEFAULT_CENTS - 1)).toBe(true);
      // From a higher floor back to the default, over the cash: a lowering, not asked.
      expect(floorChangeNeedsConfirm(100000, reset.inUseCents, 0)).toBe(false);
      // A stored floor of the default's own amount back to the default: the same amount, not asked.
      expect(floorChangeNeedsConfirm(SAFETY_FLOOR_DEFAULT_CENTS, reset.inUseCents, 0)).toBe(false);
    }
  });

  it("R6 the picker decides with the floor in use, the new floor and the spendable cash", () => {
    const source = readFileSync(
      join(__dirname, "..", "..", "app", "dashboard", "SafetyFloorPicker.tsx"),
      "utf8"
    );
    expect(source).toContain(
      "if (floorChangeNeedsConfirm(floor.cents, request.inUseCents, spendableCents)) {"
    );
    expect(source).not.toMatch(/\bfloorNeedsConfirm\s*\(/);
  });
});
