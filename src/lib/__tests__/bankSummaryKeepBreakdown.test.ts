import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  KEEP_BREAKDOWN_NOTE,
  NEXT_ACTION_KINDS,
  TAKEN_AWAY,
  formatCents,
  keepBreakdown,
  type KeepBreakdown,
  type ScreenNextAction,
  type ScreenSummary,
} from "../bankSummaryView";

/**
 * The keep-back breakdown (keepBreakdown), executed: when it is drawn, which
 * lines it has, and that every amount in it is one the summary sent.
 *
 * Mutations that turn this file red:
 *   - drawn for a figure that was not computed, that the engine does not
 *     allow to be shown, or under a shortfall pick                  -> "hidden"
 *   - drawn for a figure below 0                                    -> "lines", "arithmetic"
 *   - a part of 0 drawn, or the safety floor left out at 0          -> "lines"
 *   - the kept-back line given the sum of its parts instead of
 *     keepCents                                                     -> "total"
 *   - a line's amount taken from another field                      -> "lines", "arithmetic"
 *   - the note dropped when the parts happen to add up              -> "note"
 *   - a label that promises safety                                  -> "words"
 *   - the taken-away mark missing from approved moves or what is
 *     kept back, or put on any other line                           -> "taken away"
 *   - the card choosing or spelling the mark itself                 -> "taken away"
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

// The parts above add up to 203503; the engine rounds the buffer, essential
// and discretionary amounts as one sum, so it keeps back one cent less.
const KEEP_CENTS = 203502;
const AMOUNT_CENTS = TOTALS.spendableCashCents - TOTALS.pendingMovesCents - KEEP_CENTS;

function summary(
  over: {
    totals?: Partial<typeof TOTALS>;
    keepCents?: number | null;
    amountCents?: number | null;
    showable?: boolean;
  } = {}
): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: over.showable ?? true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: over.amountCents === undefined ? AMOUNT_CENTS : over.amountCents,
      keepCents: over.keepCents === undefined ? KEEP_CENTS : over.keepCents,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule: "end_of_calendar_month" },
      totals: { ...TOTALS, ...over.totals },
      inputs: {
        cushionFloor: { cents: 75000, source: "default", asOf: null },
        essential: { cents: 30001, days: 13, windowDays: 90 },
        discretionary: { cents: 20001, days: 13, windowDays: 90 },
      },
    },
    recurring: { totalMonthlyCents: 4321, items: [] },
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  };
}

function unavailable(): ScreenSummary {
  const s = summary();
  return {
    ...s,
    coverage: { safeToSpendShowable: false },
    safeToSpend: {
      ...s.safeToSpend,
      status: "unavailable",
      reason: "history_incomplete",
      amountCents: null,
      keepCents: null,
      horizon: null,
      totals: null,
      inputs: null,
    },
  };
}

const picked = (
  kind: (typeof NEXT_ACTION_KINDS)[number],
  amountCents: number | null = 12345
): ScreenNextAction => ({ reason: "best", pick: { kind, amountCents } });

function shown(s: ScreenSummary, next: ScreenNextAction | null = null): KeepBreakdown {
  const b = keepBreakdown(s, next);
  if (b === null) throw new Error("expected a breakdown");
  return b;
}

const labels = (b: KeepBreakdown) => b.kept.map((l) => l.label);

describe("hidden", () => {
  it("a figure that was not computed: null", () => {
    expect(keepBreakdown(unavailable(), null)).toBeNull();
  });

  it("a figure the engine does not allow to be shown: null", () => {
    expect(keepBreakdown(summary({ showable: false }), null)).toBeNull();
  });

  it("a shortfall pick in checking: null", () => {
    expect(keepBreakdown(summary(), picked("cover_bills"))).toBeNull();
    expect(keepBreakdown(summary(), picked("move_to_checking"))).toBeNull();
  });

  it("a pick that is not a shortfall, or a shortfall pick of no amount, leaves it drawn", () => {
    for (const next of [
      null,
      picked("safe_spend"),
      picked("pay_card"),
      picked("cover_bills", 0),
      picked("move_to_checking", null),
      { reason: "nothing_to_do", pick: null } as ScreenNextAction,
    ]) {
      expect(keepBreakdown(summary(), next)).not.toBeNull();
    }
  });

  it("an amount the engine did not send: null", () => {
    expect(keepBreakdown(summary({ keepCents: null }), null)).toBeNull();
    expect(keepBreakdown(summary({ amountCents: null }), null)).toBeNull();
  });
});

describe("lines", () => {
  it("the lines, in order, with their exact words and amounts", () => {
    expect(shown(summary())).toEqual({
      spendable: { label: "Spendable cash", cents: 250000, amount: "$2,500.00" },
      approvedMoves: { label: "Moves you've approved", cents: 10000, amount: "$100.00", takenAway: TAKEN_AWAY },
      keptBack: { label: "Kept back", cents: KEEP_CENTS, amount: "$2,035.02", takenAway: TAKEN_AWAY },
      kept: [
        { label: "Upcoming recurring bills", cents: 40000, amount: "$400.00" },
        { label: "Credit cards", cents: 25000, amount: "$250.00" },
        { label: "Essential spending, including a share of taxes and insurance", cents: 30001, amount: "$300.01" },
        { label: "Your usual other spending", cents: 20001, amount: "$200.01" },
        { label: "Extra for a heavier-than-usual stretch", cents: 10001, amount: "$100.01" },
        { label: "Costs you had around this time last year", cents: 3500, amount: "$35.00" },
        {
          label: "Safety floor",
          cents: 75000,
          amount: "$750.00",
          floor: { cents: 75000, source: "default" },
        },
      ],
      result: { label: "Free to spend", cents: AMOUNT_CENTS, amount: "$364.98" },
      note: KEEP_BREAKDOWN_NOTE,
    });
  });

  it("every part, when above 0, in the order drawn", () => {
    const b = shown(
      summary({ totals: { plannedExpensesCents: 1, nextCycleDeficitCents: 2, detectedTransfersCents: 3 } })
    );
    expect(labels(b)).toEqual([
      "Upcoming recurring bills",
      "Credit cards",
      "Essential spending, including a share of taxes and insurance",
      "Your usual other spending",
      "Extra for a heavier-than-usual stretch",
      "Costs you had around this time last year",
      "Planned expenses",
      "What your next paycheck won't cover",
      "Transfers that look like they repeat",
      "Safety floor",
    ]);
  });

  it("a part of 0 is left out, and approved moves of 0 are left out", () => {
    const zero = {
      upcomingRecurringCents: 0,
      reservedCreditCents: 0,
      bufferCents: 0,
      essentialCents: 0,
      discretionaryCents: 0,
      lastYearReserveCents: 0,
      pendingMovesCents: 0,
    };
    const b = shown(summary({ totals: zero }));
    expect(labels(b)).toEqual(["Safety floor"]);
    expect(b.approvedMoves).toBeNull();
  });

  it("a safety floor of 0 is drawn as $0.00", () => {
    // The floor is one value in a real summary: the total kept for it and the
    // figure's own input name the same amount.
    const s = summary({ totals: { cushionFloorCents: 0 } });
    const inputs = s.safeToSpend.inputs;
    if (inputs === null) throw new Error("expected inputs");
    const b = shown({
      ...s,
      safeToSpend: {
        ...s.safeToSpend,
        inputs: { ...inputs, cushionFloor: { ...inputs.cushionFloor, cents: 0 } },
      },
    });
    const floor = b.kept.filter((l) => l.label === "Safety floor");
    expect(floor).toEqual([
      {
        label: "Safety floor",
        cents: 0,
        amount: "$0.00",
        floor: { cents: 0, source: "default" },
      },
    ]);
  });

  it("a figure below 0 has no breakdown: its lines would give its size back", () => {
    for (const amountCents of [-1, -5000]) {
      expect(keepBreakdown(summary({ amountCents }), null), String(amountCents)).toBeNull();
    }
  });

  it("a figure of 0 is free to spend $0.00", () => {
    expect(shown(summary({ amountCents: 0 })).result).toEqual({
      label: "Free to spend",
      cents: 0,
      amount: "$0.00",
    });
  });
});

describe("total", () => {
  it("the kept-back line is keepCents, even where its parts add up to another amount", () => {
    const b = shown(summary());
    const parts = b.kept.reduce((sum, l) => sum + l.cents, 0);
    expect(parts).not.toBe(KEEP_CENTS);
    expect(b.keptBack.cents).toBe(KEEP_CENTS);
    expect(b.keptBack.amount).toBe(formatCents(KEEP_CENTS));
  });

  it("parts that add up a cent over or a cent under change nothing but the parts", () => {
    for (const keep of [KEEP_CENTS - 2, KEEP_CENTS + 1]) {
      expect(shown(summary({ keepCents: keep })).keptBack.cents).toBe(keep);
    }
  });
});

describe("arithmetic", () => {
  it("spendable cash less approved moves less kept back is the figure", () => {
    const noMoves = summary({
      totals: { pendingMovesCents: 0 },
      amountCents: TOTALS.spendableCashCents - KEEP_CENTS,
    });
    const short = summary({
      totals: { spendableCashCents: 200000 },
      amountCents: 200000 - TOTALS.pendingMovesCents - KEEP_CENTS,
    });
    expect(short.safeToSpend.amountCents).toBeLessThan(0);
    expect(keepBreakdown(short, null)).toBeNull();
    for (const s of [summary(), noMoves]) {
      const b = shown(s);
      const moves = b.approvedMoves === null ? 0 : b.approvedMoves.cents;
      expect(b.spendable.cents - moves - b.keptBack.cents).toBe(b.result.cents);
      expect(b.result.cents).toBe(s.safeToSpend.amountCents);
    }
  });

  it("every amount drawn is one the summary sent, formatted once", () => {
    for (const s of [summary(), summary({ amountCents: 0 })]) {
      const t = s.safeToSpend.totals!;
      const sent = [
        ...Object.keys(t).map((k) => t[k as keyof typeof t]),
        s.safeToSpend.keepCents!,
        s.safeToSpend.amountCents!,
      ];
      const b = shown(s);
      const lines = [b.spendable, b.approvedMoves!, b.keptBack, ...b.kept, b.result];
      for (const line of lines) {
        expect(sent).toContain(line.cents);
        expect(line.amount).toBe(formatCents(Math.abs(line.cents)));
      }
    }
  });
});

describe("note", () => {
  it("said whenever the lines are drawn, also when the parts add up to the total", () => {
    expect(shown(summary()).note).toBe(
      "Each line is rounded on its own, so the lines can add up to a few cents more or less than the total."
    );
    expect(shown(summary({ keepCents: 203503, amountCents: 36497 })).note).toBe(KEEP_BREAKDOWN_NOTE);
  });
});

describe("taken away", () => {
  it("approved moves and what is kept back are taken away; no other line is", () => {
    for (const s of [summary(), summary({ amountCents: 0 })]) {
      const b = shown(s);
      expect(b.approvedMoves?.takenAway).toEqual({ shown: "− ", spoken: "minus " });
      expect(b.keptBack.takenAway).toEqual({ shown: "− ", spoken: "minus " });
      expect(b.spendable).not.toHaveProperty("takenAway");
      expect(b.result).not.toHaveProperty("takenAway");
      for (const line of b.kept) expect(line, line.label).not.toHaveProperty("takenAway");
    }
  });

  it("the card draws the mark the line carries, and spells none itself", () => {
    const card = readFileSync(
      fileURLToPath(new URL("../../app/dashboard/StatusCard.tsx", import.meta.url)),
      "utf8"
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(card).toContain("{line.takenAway.shown}");
    expect(card).toContain("{line.takenAway.spoken}");
    expect(card).not.toMatch(/−|\bminus\b|TAKEN_AWAY/i);
  });
});

describe("words", () => {
  it("no line promises safety", () => {
    const b = shown(
      summary({ totals: { plannedExpensesCents: 1, nextCycleDeficitCents: 2, detectedTransfersCents: 3 } })
    );
    expect(b.kept).toHaveLength(10);
    const words = [b.spendable, b.approvedMoves!, b.keptBack, ...b.kept, b.result].map((l) => l.label);
    words.push(b.note);
    expect(words).toContain("Free to spend");
    expect(words).not.toContain("Short by");
    for (const w of words) expect(w).not.toMatch(/\bsafe(?:ly)?\b|guarantee|\bnever\b/i);
  });
});
