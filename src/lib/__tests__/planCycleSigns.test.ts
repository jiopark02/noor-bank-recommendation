import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import {
  ADDED_BACK,
  TAKEN_AWAY,
  formatCents,
  keepBreakdown,
  type BreakdownLine,
  type ScreenSummary,
} from "../bankSummaryView";
import { KEPT_BACK_TOTAL_LABEL, nextCycle, planSheetAnswer, type NextCycle } from "../../app/plan/planSheet";
import { AmountLine } from "../../app/plan/PlanCharts";

/**
 * The signs drawn in the plan's Going out and Left over cells, executed: the
 * cycle is built from a summary answer and each line is rendered to markup.
 *
 * Mutations and the tests each one turns red:
 *   the Going out total built by spreading the kept-back line, so it
 *   inherits the taken-away mark                                   -> "going out total"
 *   the kept-back line in Left over losing its mark                 -> "left over"
 *   a taken-away line below 0 drawing the minus mark before a
 *   negative amount (takenAwayLine ignoring the sign)               -> "once"
 */

const SPENDABLE = 200_000;
const PENDING = 1_000;

function summary(keepCents: number): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: SPENDABLE - PENDING - keepCents,
      keepCents,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule: "end_of_calendar_month" },
      totals: {
        spendableCashCents: SPENDABLE,
        upcomingRecurringCents: 20_001,
        reservedCreditCents: 0,
        bufferCents: 0,
        essentialCents: 12_007,
        discretionaryCents: 0,
        lastYearReserveCents: 0,
        plannedExpensesCents: 0,
        pendingMovesCents: PENDING,
        cushionFloorCents: 75_011,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
      inputs: null,
    },
    recurring: { totalMonthlyCents: 20_001, items: [] },
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  } as ScreenSummary;
}

function cycleFor(keepCents: number): Extract<NextCycle["goingOut"], { kind: "lines" }> & {
  left: Extract<NextCycle["leftOver"], { kind: "lines" }>;
} {
  const body = JSON.parse(
    JSON.stringify({
      success: true,
      connections: [
        { itemId: "item-1", institutionName: "Bank 1", status: "ok", lastSuccessfulUpdate: "2026-11-27T15:00:00Z" },
      ],
      accounts: [],
      summary: { ...summary(keepCents), nextAction: { reason: "nothing_to_do", pick: null } },
      insights: null,
    })
  );
  const answer = planSheetAnswer(true, body);
  if (answer.kind !== "loaded") throw new Error("fixture did not load");
  const cycle = nextCycle(answer.response, answer.nextAction);
  if (cycle.goingOut.kind !== "lines" || cycle.leftOver.kind !== "lines") throw new Error("expected lines");
  return { ...cycle.goingOut, left: cycle.leftOver };
}

/** The text a sighted reader sees on the line's amount: the shown mark, then the amount. */
function seen(line: BreakdownLine): string {
  const html = renderToStaticMarkup(createElement(AmountLine, { line }));
  const amount = /<span class="ui-amount[^"]*">([\s\S]*?)<\/span><\/li>$/.exec(html);
  if (amount === null) throw new Error("amount span moved; re-point this probe");
  return amount[1]
    .replace(/<span class="sr-only">[\s\S]*?<\/span>/g, "")
    .replace(/<[^>]+>/g, "");
}

const SIGN = /[−+-]/g;

describe("plan cycle signs", () => {
  it("going out total: the parts' total carries no mark and draws no minus", () => {
    for (const keep of [123_499, -5_000]) {
      const c = cycleFor(keep);
      expect(c.total).toEqual({ label: KEPT_BACK_TOTAL_LABEL, cents: keep, amount: formatCents(keep) });
      expect(c.total).not.toHaveProperty("takenAway");
      const html = renderToStaticMarkup(createElement(AmountLine, { line: c.total, strong: true }));
      expect(html).not.toContain("−");
      expect(html).not.toMatch(/\bminus\b|\bplus\b/);
      for (const line of c.lines) expect(line, line.label).not.toHaveProperty("takenAway");
    }
  });

  it("left over: the kept-back line keeps its minus mark", () => {
    const c = cycleFor(123_499);
    const kept = c.left.lines.find((l) => l.label === "Kept back");
    expect(kept?.takenAway).toEqual(TAKEN_AWAY);
    expect(seen(kept!)).toBe(`− ${formatCents(123_499)}`);
    expect(renderToStaticMarkup(createElement(AmountLine, { line: kept! }))).toContain(
      '<span class="sr-only">minus </span>'
    );
  });

  it("once: no line of either cell draws a sign twice, also when what is kept back is below 0", () => {
    for (const keep of [123_499, -5_000]) {
      const c = cycleFor(keep);
      const lines = [...c.lines, c.total, ...c.left.lines, c.left.result];
      for (const line of lines) {
        expect((seen(line).match(SIGN) ?? []).length, `${keep} ${line.label}`).toBeLessThanOrEqual(1);
      }
    }
    // Below 0, taking the kept-back amount away adds it back.
    const kept = cycleFor(-5_000).left.lines.find((l) => l.label === "Kept back")!;
    expect(kept).toMatchObject({ cents: -5_000, amount: formatCents(5_000), takenAway: ADDED_BACK });
    expect(seen(kept)).toBe(`+ ${formatCents(5_000)}`);
  });

  it("once: approved moves below 0 are drawn the same way", () => {
    const s = summary(10_000);
    const b = keepBreakdown(
      { ...s, safeToSpend: { ...s.safeToSpend, totals: { ...s.safeToSpend.totals!, pendingMovesCents: -2_500 } } },
      null
    );
    expect(b?.approvedMoves).toMatchObject({ cents: -2_500, amount: formatCents(2_500), takenAway: ADDED_BACK });
  });
});
