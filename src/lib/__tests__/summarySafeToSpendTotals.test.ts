import { describe, it, expect } from "vitest";
import {
  ENGINE_SUMMARY_FIELDS,
  parseFinanceSummaryResponse,
  pickFields,
  SCREEN_SUMMARY_FIELDS,
} from "../bankSummaryView";

/**
 * Safe-to-spend as the engine answers it, through the route's pick
 * (ENGINE_SUMMARY_FIELDS, then SCREEN_SUMMARY_FIELDS, as summaryOf picks) and
 * the screens' parse. The answer is written out by hand in the engine's
 * declared shape, so these hold the field lists, not one engine run.
 *
 * Mutations that turn this file red:
 *   - keepCents, a total, horizon.from, horizon.days or an aggregate input
 *     dropped from the field list                           -> "carried"
 *   - assumptions, a per-row input list, buffer, nextCycle, policy or
 *     provenance added to the field list                    -> "left out"
 *   - inputs or keepCents no longer allowed to be null      -> "unavailable"
 *   - essential's or discretionary's windowDays no longer allowed to be
 *     null                                                  -> "no window"
 */

const TOTALS = {
  spendableCashCents: 250000,
  upcomingRecurringCents: 4500,
  reservedCreditCents: 30000,
  bufferCents: 6000,
  essentialCents: 40000,
  discretionaryCents: 20000,
  lastYearReserveCents: 3500,
  plannedExpensesCents: 10000,
  pendingMovesCents: 5000,
  cushionFloorCents: 75000,
  nextCycleDeficitCents: 2000,
  detectedTransfersCents: 1000,
};
// The engine's contract: amountCents = spendableCashCents - pendingMovesCents
// - keepCents. The totals are rounded one by one, so in a real answer cash
// minus the other totals can differ from amountCents by a few cents; this
// example has none.
const AMOUNT_CENTS =
  TOTALS.spendableCashCents -
  (TOTALS.upcomingRecurringCents +
    TOTALS.reservedCreditCents +
    TOTALS.bufferCents +
    TOTALS.essentialCents +
    TOTALS.discretionaryCents +
    TOTALS.lastYearReserveCents +
    TOTALS.plannedExpensesCents +
    TOTALS.pendingMovesCents +
    TOTALS.cushionFloorCents +
    TOTALS.nextCycleDeficitCents +
    TOTALS.detectedTransfersCents);
const KEEP_CENTS = TOTALS.spendableCashCents - TOTALS.pendingMovesCents - AMOUNT_CENTS;

const PROVENANCE = { source: "plaid_balance", asOf: null, variable: true };

function computedSafeToSpend() {
  return {
    status: "computed",
    reason: null,
    basis: "movable",
    amountCents: AMOUNT_CENTS,
    uncoveredObligationsCents: 0,
    obligationsExceedCash: false,
    keepCents: KEEP_CENTS,
    horizon: {
      from: "2026-11-18",
      to: "2026-11-30",
      days: 13,
      rule: "end_of_calendar_month",
      dateBasis: "user_time_zone",
    },
    inputs: {
      balances: [
        { accountId: "chk", subtype: "checking", field: "available", cents: 250000, asOf: null },
      ],
      upcomingRecurring: [
        {
          streamId: "s1",
          label: "Streaming",
          dueDate: "2026-11-20",
          count: 1,
          unitCents: 4500,
          cents: 4500,
          pastDue: false,
          cardPayment: false,
          assumptions: [],
        },
      ],
      creditCardBalances: [
        { accountId: "card", cents: 30000, balanceCents: 30000, attachedRecurringCents: 0, asOf: null },
      ],
      plannedExpenses: [
        { label: "Trip", date: "2026-11-25", cents: 10000, amountCents: 10000, installments: null, paydaysTotal: null },
      ],
      lastYearReserve: [
        {
          pfcDetailed: "GENERAL_MERCHANDISE_GIFTS",
          lastYearDate: "2025-11-26",
          cents: 3500,
          classified: true,
          kind: "lumpy",
        },
      ],
      essential: { cents: 40000, days: 13, windowDays: 90 },
      discretionary: { cents: 20000, days: 13, windowDays: 90 },
      buffer: { cents: 6000, windowEnd: "2026-11-10", windowCount: 3 },
      pendingMoves: [{ amountCents: 5000, approvedAt: "2026-11-17T09:00:00Z" }],
      excludedRecurring: [{ streamId: "s0", reason: "inactive" }],
      excludedAccounts: [],
      nextCycle: {
        incomeDate: "2026-11-30",
        nextIncomeDate: "2026-12-14",
        incomeCents: 150000,
        recurringCents: 4500,
        essentialCents: 40000,
        discretionaryCents: 20000,
        deficitCents: 2000,
      },
      detectedTransfers: [{ basedOnDate: "2026-10-20", expectedDate: "2026-11-20", cents: 1000 }],
      cushionFloor: { cents: 75000, source: "user", asOf: "2026-11-01" },
    },
    totals: TOTALS,
    provenance: {
      cash: PROVENANCE,
      recurring: { ...PROVENANCE, source: "plaid_recurring" },
      spending: { ...PROVENANCE, source: "measured_transactions" },
    },
    policy: {
      freshnessHours: 48,
      pastDueGraceDays: null,
      bufferRule: "W1",
      cushionFloorDefaultCents: 75000,
    },
    assumptions: ["cushion_floor_reserved:user:75000", "last_year_reserve:GENERAL_MERCHANDISE_GIFTS:2025-11-26:3500"],
    freshness: { oldestAsOf: null, anyAsOfUnknown: true },
    dataIssues: [],
  };
}

function unavailableSafeToSpend() {
  return {
    status: "unavailable",
    reason: "stale_balance",
    basis: null,
    amountCents: null,
    uncoveredObligationsCents: null,
    obligationsExceedCash: null,
    keepCents: null,
    horizon: null,
    inputs: null,
    totals: null,
    provenance: null,
    policy: {
      freshnessHours: 48,
      pastDueGraceDays: null,
      bufferRule: "W1",
      cushionFloorDefaultCents: 75000,
    },
    assumptions: [],
    freshness: { oldestAsOf: null, anyAsOfUnknown: true },
    dataIssues: [{ reason: "stale_balance" }],
  };
}

function engineAnswer(safeToSpend: unknown) {
  return {
    inputHash: "h",
    coverage: { completeness: "complete", allConnectionsRead: true, safeToSpendShowable: true },
    cashFlow: { incomeCents: 1, spendingNetCents: 1, period: { completeness: "complete" } },
    safeToSpend,
    recurring: { totalMonthlyCents: 4500, items: [] },
  };
}

/** The route's two picks over an engine answer, then the screens' parse. */
function throughRouteAndParse(answer: unknown) {
  const picked = pickFields(ENGINE_SUMMARY_FIELDS, answer);
  expect(picked.ok).toBe(true);
  const engine = (picked as { ok: true; value: Record<string, unknown> }).value;
  const summary = pickFields(SCREEN_SUMMARY_FIELDS, {
    ...engine,
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  });
  expect(summary.ok).toBe(true);
  const sent = JSON.parse(
    JSON.stringify({ connections: [], accounts: [], summary: (summary as { value: unknown }).value })
  );
  const parsed = parseFinanceSummaryResponse(sent);
  expect(parsed).not.toBeNull();
  return { sent: sent.summary.safeToSpend, parsed: parsed!.summary!.safeToSpend };
}

describe("safe-to-spend's totals and aggregate inputs reach the response", () => {
  it("carried: every total, the horizon's start and length, and the aggregate inputs, as the engine gave them", () => {
    const { sent, parsed } = throughRouteAndParse(engineAnswer(computedSafeToSpend()));
    expect(AMOUNT_CENTS).toBe(53000);
    expect(KEEP_CENTS).toBe(192000);
    expect(sent.amountCents).toBe(AMOUNT_CENTS);
    expect(sent.keepCents).toBe(KEEP_CENTS);
    expect(sent.totals.spendableCashCents - sent.totals.pendingMovesCents - sent.keepCents).toBe(
      sent.amountCents
    );
    expect(sent.totals).toEqual(TOTALS);
    expect(sent.horizon).toEqual({
      from: "2026-11-18",
      to: "2026-11-30",
      days: 13,
      rule: "end_of_calendar_month",
    });
    expect(sent.inputs).toEqual({
      cushionFloor: { cents: 75000, source: "user", asOf: "2026-11-01" },
      essential: { cents: 40000, days: 13, windowDays: 90 },
      discretionary: { cents: 20000, days: 13, windowDays: 90 },
    });
    expect(parsed).toEqual(sent);
  });

  it("left out: assumptions, the per-row inputs and the rest of the engine's safe-to-spend", () => {
    const { sent } = throughRouteAndParse(engineAnswer(computedSafeToSpend()));
    expect(Object.keys(sent).sort()).toEqual([
      "amountCents",
      "horizon",
      "inputs",
      "keepCents",
      "reason",
      "status",
      "totals",
    ]);
    expect(Object.keys(sent.inputs).sort()).toEqual(["cushionFloor", "discretionary", "essential"]);
    expect(sent.horizon).not.toHaveProperty("dateBasis");
    const text = JSON.stringify(sent);
    // Keys are matched with their quotes, so "nextCycle" does not match
    // "nextCycleDeficitCents".
    for (const absent of [
      '"assumptions"',
      "GENERAL_MERCHANDISE_GIFTS",
      "Streaming",
      "Trip",
      '"approvedAt"',
      '"nextCycle"',
      '"windowEnd"',
      '"provenance"',
      '"policy"',
      '"basis"',
      '"uncoveredObligationsCents"',
    ]) {
      expect(text, absent).not.toContain(absent);
    }
  });

  it("no window: a computed figure with no spending window measured carries null windowDays and is read", () => {
    // With no window the engine counts no essential or discretionary spending:
    // both inputs are 0 cents with windowDays null, and the figure keeps that
    // much less back.
    const base = computedSafeToSpend();
    const spending = TOTALS.essentialCents + TOTALS.discretionaryCents;
    const answer = engineAnswer({
      ...base,
      amountCents: AMOUNT_CENTS + spending,
      keepCents: KEEP_CENTS - spending,
      inputs: {
        ...base.inputs,
        essential: { cents: 0, days: 13, windowDays: null },
        discretionary: { cents: 0, days: 13, windowDays: null },
      },
      totals: { ...TOTALS, essentialCents: 0, discretionaryCents: 0 },
    });
    const { sent, parsed } = throughRouteAndParse(answer);
    expect(sent.inputs.essential).toEqual({ cents: 0, days: 13, windowDays: null });
    expect(sent.inputs.discretionary).toEqual({ cents: 0, days: 13, windowDays: null });
    expect(sent.totals.spendableCashCents - sent.totals.pendingMovesCents - sent.keepCents).toBe(
      sent.amountCents
    );
    expect(parsed).toEqual(sent);
    expect(parsed.inputs!.essential.windowDays).toBeNull();
    expect(parsed.inputs!.discretionary.windowDays).toBeNull();
  });

  it("unavailable: a figure that could not be computed carries null inputs and is read", () => {
    const { sent, parsed } = throughRouteAndParse(engineAnswer(unavailableSafeToSpend()));
    expect(sent).toEqual({
      status: "unavailable",
      reason: "stale_balance",
      amountCents: null,
      keepCents: null,
      horizon: null,
      totals: null,
      inputs: null,
    });
    expect(parsed).toEqual(sent);
  });
});
