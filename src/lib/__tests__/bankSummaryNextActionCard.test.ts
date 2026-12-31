import { describe, it, expect } from "vitest";
import {
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  NEXT_ACTION_KINDS,
  SAFE_TO_SPEND_BANKS_NOT_READ,
  dashboardStatus,
  formatCents,
  keepBreakdown,
  type BankView,
  type DashboardStatus,
  type ScreenNextAction,
  type ScreenSummary,
} from "../bankSummaryView";

/**
 * The dashboard's status card (dashboardStatus), executed: which of its four
 * states it is in, and what each may say.
 *
 * Mutations that turn this file red:
 *   - the short amount taken from safe-to-spend while the engine picked a
 *     shortfall in checking, or a figure below 0 with no such
 *     pick called short or given an amount                     -> T2
 *   - an action row given to the free state for a pick that is
 *     not a move into savings                                   -> T3
 *   - a move into savings given to a figure below 0             -> T2
 *   - a move into savings left off the free state, drawn with
 *     no amount or 0, drawn above the free-to-spend amount,
 *     left off when equal to it, or worded with an account or
 *     as the app moving the money                               -> T6
 *   - an amount, or the first person, in a held-back sentence    -> T4
 *   - an amount the card draws that is not one the summary sent,
 *     formatted once (a sum, a difference, the safety floor
 *     added, the parts of what is kept back added up)            -> T5
 *   - the word before the date not following the horizon rule  -> "the date"
 */

type Kind = (typeof NEXT_ACTION_KINDS)[number];

const MONTH_END = { to: "2026-11-30", rule: "end_of_calendar_month" } as const;
const NEXT_INCOME = { to: "2026-11-20", rule: "next_income_date" } as const;
const SAFE_TO_SPEND_CENTS = 73500;
const CASH_CENTS = 200000;
const PENDING_MOVES_CENTS = 1000;
const CUSHION_CENTS = 75000;
const PICKED_CENTS = 12345;
// The parts below add up to 125503, three cents more than what the figure
// keeps back: each is rounded on its own.
const KEEP_CENTS = CASH_CENTS - PENDING_MOVES_CENTS - SAFE_TO_SPEND_CENTS;

function computed(
  over: { amountCents?: number | null; horizon?: { to: string; rule: "next_income_date" | "end_of_calendar_month" }; cushion?: number } = {}
): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: over.amountCents === undefined ? SAFE_TO_SPEND_CENTS : over.amountCents,
      keepCents: KEEP_CENTS,
      horizon: { ...(over.horizon ?? MONTH_END) },
      totals: {
        spendableCashCents: CASH_CENTS,
        upcomingRecurringCents: 20000,
        reservedCreditCents: 10000,
        bufferCents: 3001,
        essentialCents: 12001,
        discretionaryCents: 5001,
        lastYearReserveCents: 500,
        plannedExpensesCents: 0,
        pendingMovesCents: PENDING_MOVES_CENTS,
        cushionFloorCents: over.cushion ?? CUSHION_CENTS,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
    },
    recurring: { totalMonthlyCents: 4321, items: [] },
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  };
}

function notComputed(reason: string): ScreenSummary {
  return {
    ...computed(),
    coverage: { safeToSpendShowable: false },
    recurring: { totalMonthlyCents: null, items: [] },
    safeToSpend: { status: "unavailable", reason, amountCents: null, keepCents: null, horizon: null, totals: null },
  };
}

const READY: BankView = { figures: "ready", showSafeToSpend: true, actions: [], missingFrom: [] };
const HELD_BACK: BankView = { ...READY, showSafeToSpend: false };
const BANK_NOT_READ: BankView = {
  figures: "ready",
  showSafeToSpend: false,
  actions: [{ kind: "relink", itemId: "item-2", institutionName: "Bank 2" }],
  missingFrom: ["Bank 2"],
};

function picked(kind: Kind, amountCents: number | null = PICKED_CENTS): ScreenNextAction {
  return { reason: kind === "fix_connection" ? "data_incomplete" : "best", pick: { kind, amountCents } };
}

const amountsIn = (status: DashboardStatus): string[] => JSON.stringify(status).match(/\$[\d,]+\.\d{2}/g) ?? [];

describe("T2: short, with the engine's shortfall pick as the one amount", () => {
  it("move_to_checking: the picked amount, by the horizon's day, with a move from savings", () => {
    expect(dashboardStatus(READY, computed(), picked("move_to_checking"))).toEqual({
      kind: "short",
      line: "$123.45 short by Nov 30",
      action: { href: "/money", label: "Move $123.45 from savings" },
      breakdown: null,
    });
  });

  it("cover_bills: the picked amount, with money added to checking", () => {
    expect(dashboardStatus(READY, computed({ horizon: NEXT_INCOME }), picked("cover_bills"))).toEqual({
      kind: "short",
      line: "$123.45 short by Nov 20",
      action: { href: "/money", label: "Add $123.45 to checking" },
      breakdown: null,
    });
  });

  it("the shortfall pick wins over a safe-to-spend figure of 0 or more, and is the only amount", () => {
    const status = dashboardStatus(READY, computed(), picked("move_to_checking"));
    expect(amountsIn(status)).toEqual(["$123.45", "$123.45"]);
    expect(JSON.stringify(status)).not.toContain(formatCents(SAFE_TO_SPEND_CENTS));
  });

  it("a shortfall pick with no amount, or 0, is not a shortfall", () => {
    for (const amount of [null, 0]) {
      expect(dashboardStatus(READY, computed(), picked("cover_bills", amount)).kind).toBe("free");
    }
  });

  it("a negative safe-to-spend figure with no shortfall pick is nothing free to spend, with no amount and no action", () => {
    for (const kind of ["pay_card", "move_to_emergency", "review_recurring", "safe_spend"] as const) {
      expect(dashboardStatus(READY, computed({ amountCents: -5000 }), picked(kind))).toEqual({
        kind: "nothing",
        line: "Nothing free to spend through Nov 30",
        floor: null,
      });
      expect(keepBreakdown(computed({ amountCents: -5000 }), picked(kind))).toBeNull();
    }
    expect(dashboardStatus(READY, computed({ amountCents: -5000 }), null).kind).toBe("nothing");
  });
});

describe("T3: free, with no action row", () => {
  it("states the safe-to-spend amount and opens to the breakdown", () => {
    const breakdown = keepBreakdown(computed(), picked("safe_spend"));
    expect(breakdown).toMatchObject({
      spendable: { label: "Spendable cash", amount: "$2,000.00" },
      keptBack: { label: "Kept back", amount: "$1,255.00" },
      result: { label: "Free to spend", amount: "$735.00" },
    });
    expect(dashboardStatus(READY, computed(), picked("safe_spend"))).toEqual({
      kind: "free",
      line: "$735.00 free to spend through Nov 30",
      breakdown,
    });
  });

  it("every pick that is not a shortfall in checking or a move into savings leaves the free state without an action", () => {
    for (const kind of ["pay_card", "review_recurring", "safe_spend", "fix_connection"] as const) {
      const status = dashboardStatus(READY, computed(), picked(kind));
      expect(status.kind, kind).toBe("free");
      expect(status, kind).not.toHaveProperty("action");
    }
    expect(dashboardStatus(READY, computed(), null).kind).toBe("free");
    expect(dashboardStatus(READY, computed(), { reason: "nothing_to_do", pick: null }).kind).toBe("free");
  });

  it("a figure of 0 is free to spend $0.00, stated, not hidden", () => {
    expect(dashboardStatus(READY, computed({ amountCents: 0 }), null)).toMatchObject({
      kind: "free",
      line: "$0.00 free to spend through Nov 30",
    });
  });

  it("a safety floor of 0 still opens, and names the floor as $0.00", () => {
    const status = dashboardStatus(READY, computed({ cushion: 0 }), null);
    expect(status.kind).toBe("free");
    const breakdown = status.kind === "free" ? status.breakdown : null;
    expect(breakdown?.kept.filter((l) => l.label === "Safety floor")).toEqual([
      { label: "Safety floor", cents: 0, amount: "$0.00" },
    ]);
  });

  it("no sentence promises safety", () => {
    const status = dashboardStatus(READY, computed(), null);
    expect(JSON.stringify(status)).not.toMatch(/\bsafe(?:ly)?\b|guarantee|\bnever\b/i);
  });
});

describe("T6: free, with the engine's move into savings as its action", () => {
  it("move_to_emergency with an amount: the free line stays, and the move is the link row", () => {
    const breakdown = keepBreakdown(computed(), picked("move_to_emergency"));
    expect(dashboardStatus(READY, computed(), picked("move_to_emergency"))).toEqual({
      kind: "free",
      line: "$735.00 free to spend through Nov 30",
      action: { href: "/money", label: `Move ${formatCents(PICKED_CENTS)} to savings` },
      breakdown,
    });
    expect(formatCents(PICKED_CENTS)).toBe("$123.45");
  });

  it("move_to_emergency with no amount, or 0, gives no action at all", () => {
    for (const amount of [null, 0]) {
      const status = dashboardStatus(READY, computed(), picked("move_to_emergency", amount));
      expect(status.kind, String(amount)).toBe("free");
      expect(status, String(amount)).not.toHaveProperty("action");
    }
  });

  it("a move above the free-to-spend amount gives no action at all", () => {
    const status = dashboardStatus(READY, computed(), picked("move_to_emergency", SAFE_TO_SPEND_CENTS + 1));
    expect(status.kind).toBe("free");
    expect(status).not.toHaveProperty("action");
  });

  it("a move equal to the free-to-spend amount is still the link row", () => {
    expect(dashboardStatus(READY, computed(), picked("move_to_emergency", SAFE_TO_SPEND_CENTS))).toMatchObject({
      kind: "free",
      line: "$735.00 free to spend through Nov 30",
      action: { href: "/money", label: "Move $735.00 to savings" },
    });
  });

  it("the move's words name no account and do not say the app moves the money", () => {
    const status = dashboardStatus(READY, computed(), picked("move_to_emergency"));
    const label = status.kind === "free" ? status.action?.label : undefined;
    expect(label).toBe("Move $123.45 to savings");
    expect(label).not.toMatch(
      /\bauto\w*|\bwe\b|\bwe'll\b|\bus\b|\bour\b|\bNoor\b|for you|\bschedul\w*|\bmoving\b|\bmoved\b|\btransfer\w*/i
    );
    // Nothing account-shaped: no institution name, account id or mask.
    expect(label).not.toMatch(/Bank|Chase|account|item-|\*\*|\d{4}\b(?!\.)/i);
  });
});

describe("the date follows the horizon rule", () => {
  it("until the next income date, through the month's last day", () => {
    expect(dashboardStatus(READY, computed({ horizon: NEXT_INCOME }), null)).toMatchObject({
      line: "$735.00 free to spend until Nov 20",
    });
    expect(dashboardStatus(READY, computed({ horizon: MONTH_END }), null)).toMatchObject({
      line: "$735.00 free to spend through Nov 30",
    });
  });
});

describe("T4: held back, with the reason as a fact and no amount", () => {
  const cases: Array<[string, BankView, ScreenSummary, string]> = [
    ["a bank not read", BANK_NOT_READ, notComputed("history_incomplete"), SAFE_TO_SPEND_BANKS_NOT_READ],
    ["no checking account", HELD_BACK, notComputed("no_cash_account"), HIDDEN_SAFE_TO_SPEND_ANSWER.no_cash_account],
    ["a stale balance", HELD_BACK, notComputed("stale_balance"), HIDDEN_SAFE_TO_SPEND_ANSWER.balance_unknown],
    ["recurring unknown", HELD_BACK, notComputed("recurring_unavailable"), HIDDEN_SAFE_TO_SPEND_ANSWER.recurring_unknown],
    ["history incomplete", HELD_BACK, notComputed("history_incomplete"), HIDDEN_SAFE_TO_SPEND_ANSWER.history_incomplete],
    ["fewer than two full pay cycles", HELD_BACK, notComputed("insufficient_buffer_windows"), HIDDEN_SAFE_TO_SPEND_ANSWER.pay_cycles_short],
    ["no next payday", HELD_BACK, notComputed("no_income_cycle"), HIDDEN_SAFE_TO_SPEND_ANSWER.payday_unconfirmed],
    ["any other reason", HELD_BACK, notComputed("non_usd_account"), HIDDEN_SAFE_TO_SPEND_ANSWER.other],
  ];

  it.each(cases)("%s", (_label, view, summary, line) => {
    expect(dashboardStatus(view, summary, picked("fix_connection", null))).toEqual({ kind: "held_back", line });
  });

  it("the exact sentences", () => {
    expect(HIDDEN_SAFE_TO_SPEND_ANSWER).toEqual({
      no_cash_account: "No checking account is linked, so there is no spending number.",
      balance_unknown: "A balance isn't up to date yet, so there is no spending number.",
      recurring_unknown: "Recurring charges aren't known yet, so there is no spending number.",
      history_incomplete: "The transaction history isn't complete yet, so there is no spending number.",
      pay_cycles_short: "Your pay history doesn't show two full pay cycles yet, so there is no spending number.",
      payday_unconfirmed: "Your next payday can't be confirmed yet, so there is no spending number.",
      other: "A spending number can't be worked out from these accounts yet.",
    });
    expect(SAFE_TO_SPEND_BANKS_NOT_READ).toBe("Not every bank was read, so there is no spending number yet.");
  });

  it("no held-back sentence names an amount, speaks in the first person, or carries a Reconnect", () => {
    for (const line of [SAFE_TO_SPEND_BANKS_NOT_READ, ...Object.values(HIDDEN_SAFE_TO_SPEND_ANSWER)]) {
      expect(line).not.toMatch(/\$/);
      expect(line).not.toMatch(/\bI\b|\bI'm\b|\bI'd\b|\bme\b|\bmy\b/);
      expect(line).not.toMatch(/Reconnect/i);
    }
    for (const [, view, summary] of cases) {
      expect(dashboardStatus(view, summary, picked("move_to_checking"))).not.toHaveProperty("action");
    }
  });

  it("a shortfall pick while the figure is held back is still held back, with no amount", () => {
    const status = dashboardStatus(HELD_BACK, { ...computed(), coverage: { safeToSpendShowable: false } }, picked("move_to_checking"));
    expect(status.kind).toBe("held_back");
    expect(amountsIn(status)).toEqual([]);
  });
});

describe("T5: the card adds nothing up", () => {
  it("every amount drawn is one the summary or the pick sent, formatted once", () => {
    // Amounts the engine sent: the figure, what it keeps back, the pick, and
    // the totals the breakdown draws (a part of 0 is not drawn, the safety
    // floor always is). Nothing the app adds up is allowed.
    const sent = (s: ScreenSummary, n: ScreenNextAction | null) => {
      const t = s.safeToSpend.totals;
      const drawnTotals =
        t === null
          ? []
          : [
              t.spendableCashCents,
              t.cushionFloorCents,
              ...[
                t.pendingMovesCents,
                t.upcomingRecurringCents,
                t.reservedCreditCents,
                t.essentialCents,
                t.discretionaryCents,
                t.bufferCents,
                t.lastYearReserveCents,
                t.plannedExpensesCents,
                t.nextCycleDeficitCents,
                t.detectedTransfersCents,
              ].filter((c) => c !== 0),
            ];
      return [s.safeToSpend.amountCents, s.safeToSpend.keepCents, n?.pick?.amountCents, ...drawnTotals]
        .filter((c): c is number => typeof c === "number")
        .map((c) => formatCents(Math.abs(c)));
    };
    const inputs: Array<[ScreenSummary, ScreenNextAction | null]> = [
      [computed(), null],
      [computed(), picked("cover_bills")],
      [computed(), picked("move_to_checking")],
      [computed({ amountCents: -5000 }), picked("pay_card")],
      [computed({ amountCents: 0, cushion: 0 }), null],
      [computed({ horizon: NEXT_INCOME }), picked("move_to_emergency")],
    ];
    for (const [s, n] of inputs) {
      const allowed = sent(s, n);
      for (const amount of amountsIn(dashboardStatus(READY, s, n))) expect(allowed).toContain(amount);
    }
  });
});
