import { describe, expect, it } from "vitest";
import {
  dashboardStatus,
  keepBreakdown,
  type KeepBreakdown,
  type ScreenNextAction,
  type ScreenSummary,
} from "../bankSummaryView";
import { currentFloorChoice } from "../safetyFloorClient";

/**
 * The floor in use on the keep-back breakdown's safety floor line
 * (keepBreakdown), executed: where it comes from, which line carries it, and
 * that without the breakdown only a figure below 0 still offers the choice.
 *
 * Mutations and the test each one turns red:
 *   the floor in use read from the kept total instead of the figure's
 *   inputs, so its source is lost                                  -> V1
 *   the source dropped or fixed, so a stored floor reads as the
 *   default                                                        -> V1, V2
 *   the floor carried by another line, or by every line            -> V3
 *   a floor carried when the summary sent no inputs                -> V4
 *   a floor offered under a shortfall pick or a held-back figure,
 *   or not offered when nothing is free to spend                   -> V5
 */

const TOTALS = {
  spendableCashCents: 250000,
  upcomingRecurringCents: 40000,
  reservedCreditCents: 25000,
  bufferCents: 10001,
  essentialCents: 30001,
  discretionaryCents: 20001,
  lastYearReserveCents: 3500,
  plannedExpensesCents: 0,
  pendingMovesCents: 10000,
  cushionFloorCents: 75000,
  nextCycleDeficitCents: 0,
  detectedTransfersCents: 0,
};

type Floor = { cents: number; source: "user" | "default"; asOf: string | null };

function summary(
  floor: Floor | null = { cents: 75000, source: "default", asOf: null },
  over: { showable?: boolean; amountCents?: number } = {}
): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: over.showable ?? true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: over.amountCents ?? 36498,
      keepCents: 203502,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule: "end_of_calendar_month" },
      totals: { ...TOTALS, cushionFloorCents: floor === null ? 75000 : floor.cents },
      inputs:
        floor === null
          ? null
          : {
              cushionFloor: floor,
              essential: { cents: 30001, days: 13, windowDays: 90 },
              discretionary: { cents: 20001, days: 13, windowDays: 90 },
            },
    },
    recurring: { totalMonthlyCents: 4321, items: [] },
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  };
}

function shown(s: ScreenSummary, next: ScreenNextAction | null = null): KeepBreakdown {
  const b = keepBreakdown(s, next);
  if (b === null) throw new Error("expected a breakdown");
  return b;
}

function floorLine(b: KeepBreakdown) {
  const lines = b.kept.filter((l) => l.label === "Safety floor");
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe("the floor in use on the breakdown", () => {
  it("V1 the safety floor line carries the floor the figure was computed with, and its source", () => {
    expect(floorLine(shown(summary())).floor).toEqual({ cents: 75000, source: "default" });
    expect(
      floorLine(shown(summary({ cents: 50000, source: "user", asOf: "2026-11-01" }))).floor
    ).toEqual({ cents: 50000, source: "user" });
    // The date it was set on is not passed to the screen.
    expect(
      Object.keys(floorLine(shown(summary({ cents: 50000, source: "user", asOf: "2026-11-01" }))).floor ?? {}).sort()
    ).toEqual(["cents", "source"]);
    // The line's own amount is unchanged by it.
    const line = floorLine(shown(summary({ cents: 50000, source: "user", asOf: null })));
    expect(line.cents).toBe(50000);
    expect(line.amount).toBe("$500.00");
    // A floor of 0 is still drawn, and still offers the choice.
    const zero = floorLine(shown(summary({ cents: 0, source: "user", asOf: null })));
    expect(zero.cents).toBe(0);
    expect(zero.floor).toEqual({ cents: 0, source: "user" });
  });

  it("V2 the option in use is read from that floor: the source first, then the amount", () => {
    const choiceOf = (floor: Floor) => {
      const carried = floorLine(shown(summary(floor))).floor;
      if (carried === undefined) throw new Error("expected a floor");
      return currentFloorChoice(carried);
    };
    expect(choiceOf({ cents: 75000, source: "default", asOf: null })).toBe("default");
    expect(choiceOf({ cents: 50000, source: "user", asOf: null })).toBe("preset_500");
    expect(choiceOf({ cents: 100000, source: "user", asOf: null })).toBe("preset_1000");
    expect(choiceOf({ cents: 75000, source: "user", asOf: null })).toBe("custom");
    expect(choiceOf({ cents: 61234, source: "user", asOf: null })).toBe("custom");
  });

  it("V3 no other line carries a floor", () => {
    const b = shown(summary({ cents: 50000, source: "user", asOf: null }));
    const others = [b.spendable, b.keptBack, b.result]
      .concat(b.approvedMoves === null ? [] : [b.approvedMoves])
      .concat(b.kept.filter((l) => l.label !== "Safety floor"));
    expect(others.length).toBeGreaterThan(4);
    for (const line of others) expect("floor" in line, line.label).toBe(false);
  });

  it("V4 without the figure's inputs the line is drawn and carries no floor", () => {
    const line = floorLine(shown(summary(null)));
    expect(line).toEqual({ label: "Safety floor", cents: 75000, amount: "$750.00" });
    expect("floor" in line).toBe(false);
  });

  it("V5 with no breakdown there is no line to choose a floor on", () => {
    const stored: Floor = { cents: 50000, source: "user", asOf: null };
    const pick = (kind: "cover_bills" | "move_to_checking"): ScreenNextAction => ({
      reason: "best",
      pick: { kind, amountCents: 12345 },
    });
    expect(keepBreakdown(summary(stored), pick("cover_bills"))).toBeNull();
    expect(keepBreakdown(summary(stored), pick("move_to_checking"))).toBeNull();
    expect(keepBreakdown(summary(stored, { showable: false }), null)).toBeNull();
    // A figure below zero with no shortfall pick has no breakdown either, but
    // the status keeps the floor, so one set too high can still be changed.
    const below = summary({ cents: 400000, source: "user", asOf: null }, { amountCents: -113502 });
    expect(keepBreakdown(below, null)).toBeNull();
    const status = dashboardStatus(
      { figures: "ready", showSafeToSpend: true, actions: [], missingFrom: [] },
      below,
      null
    );
    if (status.kind !== "nothing") throw new Error("expected nothing free to spend");
    expect(status.floor?.line.floor).toEqual({ cents: 400000, source: "user" });
  });
});
