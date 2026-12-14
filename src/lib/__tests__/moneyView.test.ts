import { describe, it, expect } from "vitest";
import {
  NOT_ENOUGH_HISTORY,
  PLAN_DATA_PROBLEM_NOTE,
  planNetWorth,
  planSpendingChart,
  type PlanAccount,
} from "../planView";
import {
  decideBankView,
  type BankView,
  type ScreenInsights,
  type ScreenSummary,
  type ScreenSummaryResponse,
  type ScreenTransaction,
} from "../bankSummaryView";
import {
  CASH_FLOW_NO_INCOME,
  CASH_FLOW_NOT_COUNTED,
  MONEY_LOAD_FAILED,
  MONEY_NO_CONNECTION,
  NO_DEBT_LINKED,
  RATES_NOT_AVAILABLE,
  RECURRING_UNKNOWN,
  accountsTab,
  cardInterestLine,
  cashFlowTab,
  debtTab,
  moneyLoadFailedLine,
  moneyUpdatedLine,
  spendChart,
  spendTab,
  type TabView,
} from "../../app/money/moneyView";

// T15 (data). Mutation: the spend tab's chart built from anything but the
// plan screen's chart function over the same insights.
describe("T15: the spend tab's chart is the plan screen's chart, unchanged", () => {
  it("equals planSpendingChart for months, too little history, and no insights", () => {
    const withMonths = insights();
    withMonths.monthlyFlow.months = {
      value: [
        { month: "2026-09", essentialCents: 100000, lumpyCents: 0, discretionaryCents: 5000, debtPaymentsCents: 10000 },
        { month: "2026-10", essentialCents: 90000, lumpyCents: 2000, discretionaryCents: 0, debtPaymentsCents: 10000 },
      ],
      missing: null,
    };
    const short = insights();
    short.monthlyFlow.months = { value: null, missing: "not_enough_history" };
    for (const input of [withMonths, short, null]) {
      expect(spendChart(input)).toEqual(planSpendingChart(input));
    }
    expect(spendChart(short).kind).toBe("not_enough_history");
    expect(spendChart(null).kind).toBe("data_problem");
  });
});

/**
 * What the money screen's four tabs show, decided from a summary response.
 * Every test is named after the property it holds; the mutation that breaks
 * it is written next to it.
 */

// ---- fixtures -------------------------------------------------------------------

type Connection = ScreenSummaryResponse["connections"][number];
const ok = (n: number, update: string | null = "2026-11-27T15:00:00Z"): Connection => ({
  itemId: `item-${n}`,
  institutionName: `Bank ${n}`,
  status: "ok",
  lastSuccessfulUpdate: update,
});

function planAccount(over: Partial<PlanAccount> & { accountId: string }): PlanAccount {
  return {
    type: "depository",
    name: over.accountId,
    currentCents: 0,
    currency: "USD",
    institutionName: "Bank 1",
    subtype: "checking",
    mask: null,
    ...over,
  };
}

const ACCOUNTS: PlanAccount[] = [
  planAccount({ accountId: "chk", name: "Checking", currentCents: 120000, mask: "1111" }),
  planAccount({ accountId: "od", name: "Old checking", currentCents: -4500, mask: "2222" }),
  planAccount({ accountId: "brk", name: "Brokerage", type: "brokerage", subtype: "brokerage", currentCents: 50000 }),
  planAccount({ accountId: "visa", name: "Visa", type: "credit", subtype: "credit card", currentCents: 25000 }),
  planAccount({ accountId: "car", name: "Car loan", type: "loan", subtype: "auto", currentCents: 800000 }),
];

function summary(over: Partial<ScreenSummary> = {}): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    // The display window's figures: deliberately unlike the insights' averages.
    cashFlow: { incomeCents: 999900, spendingNetCents: 888800, period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: 75000,
      // The parts add up to 85002, two cents over: each is rounded on its own.
      keepCents: 85000,
      horizon: { to: "2026-11-30", rule: "end_of_calendar_month" },
      totals: {
        spendableCashCents: 160000,
        upcomingRecurringCents: 1599,
        reservedCreditCents: 0,
        bufferCents: 0,
        essentialCents: 5701,
        discretionaryCents: 2702,
        lastYearReserveCents: 0,
        plannedExpensesCents: 0,
        pendingMovesCents: 0,
        cushionFloorCents: 75000,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
    },
    recurring: {
      totalMonthlyCents: 1599,
      items: [
        {
          streamId: "s1",
          label: "Music",
          monthlyCents: 1599,
          nextDate: "2026-12-03",
          nextDateAssumedToday: false,
          pastDue: false,
          paymentSincePredicted: null,
        },
      ],
    },
    creditUtilization: { accounts: [{ accountId: "visa", balanceCents: 25000, ratioBasisPoints: 5000 }] },
    cashBalanceCents: null,
    ...over,
  };
}

function response(over: Partial<ScreenSummaryResponse> = {}): ScreenSummaryResponse {
  return {
    connections: [ok(1)],
    accounts: ACCOUNTS.map((a) => ({
      accountId: a.accountId,
      type: a.type,
      name: a.name,
      institutionName: a.institutionName,
      mask: a.mask,
      currentCents: a.currentCents,
      availableCents: a.accountId === "chk" ? 110000 : null,
      limitCents: a.accountId === "visa" ? 50000 : null,
    })),
    summary: summary(),
    ...over,
  };
}

function insights(): ScreenInsights {
  return {
    monthlyFlow: {
      months: { value: [], missing: null },
      average: {
        value: {
          incomeCents: 500000,
          spendingCents: 420000,
          surplusCents: 80000,
          savingsRateBp: 1600,
          housingRatioBp: 3000,
          debtPaymentRatioBp: 1000,
          fixedCostRatioBp: null,
          months: ["2026-08", "2026-09", "2026-10"],
        },
        missing: null,
      },
      regularIncome: { value: { monthlyCents: 450000 }, missing: null },
      irregularIncome: {
        value: { lowCents: 10000, midCents: 33333, highCents: 60000, months: ["2026-08", "2026-09", "2026-10"] },
        missing: null,
      },
    },
    emergencyFund: { value: null, missing: "not_applicable" },
    cardInterest: {
      value: [{ accountId: "visa", interestCents: 4200, months: ["2026-08", "2026-09", "2026-10"], missing: null }],
      missing: null,
    },
    recurringDeposits: { value: null, missing: "not_applicable" },
    leftOut: { value: null, missing: "not_applicable" },
  };
}

const READY: BankView = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: response() });
const LOADING: BankView = decideBankView({ hasActiveConnection: true, fetchState: "loading", response: null });
const NONE: BankView = decideBankView({ hasActiveConnection: false, fetchState: "idle", response: null });
const FAILED: BankView = decideBankView({ hasActiveConnection: true, fetchState: "failed", response: null });

function ready<T>(tab: TabView<T>): T {
  if (tab.kind !== "ready") throw new Error(`expected a ready tab, got ${tab.kind}`);
  return tab.value;
}

/** Every string anywhere in a value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

const txn = (over: Partial<ScreenTransaction> = {}): ScreenTransaction => ({
  transactionId: "t1",
  accountId: "chk",
  amountCents: 4000,
  date: "2026-11-25",
  pending: false,
  name: "GROCER 123",
  merchantName: "Grocer",
  category: [],
  pfcPrimary: "FOOD_AND_DRINK",
  ...over,
});

// ---- the screen around the tabs -------------------------------------------------------

describe("the screen around the tabs", () => {
  // T13 — mutation: moneyLoadFailedLine returns the server's error.
  it("T13: a failed load is one fixed sentence; the server's words never reach the screen", () => {
    expect(moneyLoadFailedLine("unavailable", "Unauthorized")).toBe(MONEY_LOAD_FAILED);
    expect(moneyLoadFailedLine("unavailable", null)).toBe(MONEY_LOAD_FAILED);
    expect(MONEY_LOAD_FAILED).toBe("We couldn't read any of your banks just now.");
    expect(
      moneyLoadFailedLine("unavailable", "No active bank connections found. Please connect a bank first.")
    ).toBeNull();
    for (const figures of ["ready", "none", "loading"] as const) {
      expect(moneyLoadFailedLine(figures, "Unauthorized")).toBeNull();
    }
  });

  it("the update line follows the figures, on the request's calendar", () => {
    const late = response({ connections: [ok(1, "2026-11-27T02:30:00Z")] });
    expect(moneyUpdatedLine(READY, late, "America/Los_Angeles")).toBe("Updated Nov 26");
    expect(moneyUpdatedLine(READY, late, "UTC")).toBe("Updated Nov 27");
    expect(moneyUpdatedLine(LOADING, late, "UTC")).toBeNull();
    expect(moneyUpdatedLine(FAILED, late, "UTC")).toBeNull();
  });
});

// ---- no amount unless ready ----------------------------------------------------------

describe("no amount unless the figures are ready", () => {
  // T12 — mutation: a tab draws formatCents(0) (or any amount) with no connection.
  it("T12: loading, no connection and a failed load draw no dollar amount on any tab", () => {
    for (const view of [LOADING, NONE, FAILED]) {
      const tabs = [
        accountsTab(view, response(), ACCOUNTS),
        cashFlowTab(view, insights()),
        spendTab(view, response(), [txn()]),
        debtTab(view, response(), ACCOUNTS, insights()),
      ];
      for (const tab of tabs) {
        expect(tab.kind).not.toBe("ready");
        expect(strings(tab).filter((s) => s.indexOf("$") >= 0)).toEqual([]);
      }
    }
    expect(accountsTab(NONE, null, null)).toEqual({ kind: "none", line: MONEY_NO_CONNECTION });
    expect(cashFlowTab(NONE, null)).toEqual({ kind: "none", line: MONEY_NO_CONNECTION });
  });
});

// ---- Accounts ----------------------------------------------------------------------

describe("accountsTab", () => {
  it("groups by the plan's rules, names the overdrawn account in cash, and keeps it out of the cash total", () => {
    const value = ready(accountsTab(READY, response(), ACCOUNTS));
    const worth = planNetWorth(response().connections, ACCOUNTS, summary());
    if (worth.kind !== "total") throw new Error("fixture did not add up");
    expect(value.netWorth.kind).toBe("total");
    expect(value.groups.map((g) => [g.title, g.total, g.rows.map((r) => r.amount)])).toEqual([
      ["Cash", "$1,200.00", ["$1,200.00", "Overdrawn by $45.00"]],
      ["Investments", "$500.00", ["$500.00"]],
      ["Credit cards", "$250.00", ["$250.00"]],
      ["Loans", "$8,000.00", ["$8,000.00"]],
    ]);
    expect(worth.cashCents).toBe(120000);
  });

  // Mutation: the utilization bar, or "% used", kept; the limit not named.
  it("a card reads '{n}% of the {limit} limit', and cash its available amount", () => {
    const rows = ready(accountsTab(READY, response(), ACCOUNTS)).groups.flatMap((g) => g.rows);
    expect(rows.find((r) => r.id === "visa")?.note).toBe("50% of the $500.00 limit");
    expect(rows.find((r) => r.id === "chk")?.note).toBe("$1,100.00 available");
    expect(rows.find((r) => r.id === "chk")?.detail).toBe("Bank 1, ending in 1111");
    expect(rows.find((r) => r.id === "od")?.note).toBeNull();
  });

  it("an account list that does not fit its fields draws the unavailable line and no group", () => {
    const value = ready(accountsTab(READY, response(), null));
    expect(value.groups).toEqual([]);
    expect(value.netWorth).toEqual({ kind: "lines", lines: ["We couldn't work out what you own and owe just now."], notCounted: [] });
  });
});

// ---- Cash flow ----------------------------------------------------------------------

describe("cashFlowTab", () => {
  // T10 — mutation: the tab reads summary.cashFlow (the display window) instead of the insights.
  it("T10: reads the insights' averages, never the display window's figures", () => {
    const lines = ready(cashFlowTab(READY, insights())).lines;
    expect(lines[0]).toBe("Over the last 3 months, $5,000.00 came in each month and $4,200.00 went out.");
    expect(lines[1]).toBe("$800.00 was left over each month.");
    expect(strings(lines).join(" ")).not.toContain("$9,999.00");
    expect(strings(lines).join(" ")).not.toContain("$8,888.00");
  });

  it("T21: a shortfall is written as its size, never as a negative amount", () => {
    const i = insights();
    i.monthlyFlow.average.value!.surplusCents = -25000;
    const lines = ready(cashFlowTab(READY, i)).lines;
    expect(lines[1]).toBe("$250.00 more went out than came in each month.");
    expect(lines.join(" ")).not.toMatch(/-\$/);
  });

  it("T21: regular deposits and the range of other income, never its median", () => {
    const lines = ready(cashFlowTab(READY, insights())).lines;
    expect(lines).toContain("$4,500.00 a month came from regular deposits.");
    expect(lines).toContain("Other income was usually between $100.00 and $600.00 a month.");
    expect(lines.join(" ")).not.toContain("$333.33");
    expect(lines[lines.length - 1]).toBe(CASH_FLOW_NOT_COUNTED);
  });

  // Mutation: the high ≤ 0 condition dropped.
  it("T21: other income that tops out at or below zero has no line, and a range from zero says 'up to'", () => {
    const none = insights();
    none.monthlyFlow.irregularIncome.value = { lowCents: -5000, midCents: 0, highCents: 0, months: ["2026-10"] };
    expect(ready(cashFlowTab(READY, none)).lines.join(" ")).not.toContain("Other income");
    const fromZero = insights();
    fromZero.monthlyFlow.irregularIncome.value = { lowCents: 0, midCents: 100, highCents: 20000, months: ["2026-10"] };
    expect(ready(cashFlowTab(READY, fromZero)).lines).toContain("Other income was usually up to $200.00 a month.");
  });

  it("refunds above spending are said in words, with no negative amount", () => {
    const i = insights();
    i.monthlyFlow.average.value!.spendingCents = -3000;
    i.monthlyFlow.average.value!.surplusCents = 503000;
    const lines = ready(cashFlowTab(READY, i)).lines;
    expect(lines[0]).toBe("Over the last 3 months, $5,000.00 came in each month, and refunds came to more than spending.");
    expect(lines.join(" ")).not.toMatch(/-\$/);
  });

  it("one month reads in the singular, with no 'each month'", () => {
    const i = insights();
    i.monthlyFlow.average.value!.months = ["2026-10"];
    const lines = ready(cashFlowTab(READY, i)).lines;
    expect(lines[0]).toBe("Over the last month, $5,000.00 came in and $4,200.00 went out.");
    expect(lines[1]).toBe("$800.00 was left over.");
  });

  // Approval condition — mutation: not_applicable gives nothing.
  it("is never empty: each missing reason, no months, and no insights each give a sentence", () => {
    const cases: Array<[string, ScreenInsights | null, string]> = [];
    for (const [missing, expected] of [
      ["not_enough_history", NOT_ENOUGH_HISTORY],
      ["data_problem", PLAN_DATA_PROBLEM_NOTE],
      ["not_applicable", CASH_FLOW_NO_INCOME],
    ] as const) {
      const i = insights();
      i.monthlyFlow.average = { value: null, missing };
      cases.push([missing, i, expected]);
    }
    const noMonths = insights();
    noMonths.monthlyFlow.average.value!.months = [];
    cases.push(["no months", noMonths, NOT_ENOUGH_HISTORY]);
    cases.push(["no insights", null, PLAN_DATA_PROBLEM_NOTE]);
    for (const [name, i, expected] of cases) {
      const lines = ready(cashFlowTab(READY, i)).lines;
      expect(lines.length, name).toBeGreaterThan(0);
      expect(lines.every((l) => l.trim() !== ""), name).toBe(true);
      expect(lines, name).toEqual([expected]);
    }
    // No income found is not "no money came in": transfers and refunds are
    // not income.
    expect(CASH_FLOW_NO_INCOME).toBe(
      "We didn't find income in these accounts over the last few full months, so there's no monthly average yet. If your pay goes to another bank, connecting it fills this in."
    );
  });
});

// ---- Spend ------------------------------------------------------------------------

describe("spendTab", () => {
  it("a transaction names its date, category and pending state with commas, no icon", () => {
    const value = ready(spendTab(READY, response(), [txn(), txn({ transactionId: "t2", pending: true, pfcPrimary: null, merchantName: null })]));
    if (value.transactions.kind !== "rows") throw new Error("expected rows");
    expect(value.transactions.rows.map((r) => [r.name, r.detail, r.amount])).toEqual([
      ["Grocer", "Nov 25, Food and drink", "-$40.00"],
      ["GROCER 123", "Nov 25, Pending", "-$40.00"],
    ]);
  });

  it("a list that could not be read says so; recurring charges keep their order and date lines", () => {
    const value = ready(spendTab(READY, response(), null));
    expect(value.transactions.kind).toBe("unavailable");
    if (value.recurring.kind !== "items") throw new Error("expected items");
    expect(value.recurring.total).toBe("$15.99 a month");
    expect(value.recurring.items).toEqual([
      { id: "s1", label: "Music", amount: "$15.99 a month", dateLine: "Next expected Dec 3" },
    ]);
  });

  it("unknown recurring charges are said in words, never $0", () => {
    const r = response({ summary: summary({ recurring: { totalMonthlyCents: null, items: [] } }) });
    const value = ready(spendTab(READY, r, []));
    expect(value.recurring).toEqual({
      kind: "unknown",
      lines: [RECURRING_UNKNOWN, "Recurring charges show up once your bank has enough history."],
    });
  });

  // Mutation: a middle dot or an emoji brought back on any tab.
  it("T21: no tab writes a middle dot or an emoji, and every date reads 'Mon D'", () => {
    const all = strings([
      ready(accountsTab(READY, response(), ACCOUNTS)),
      ready(cashFlowTab(READY, insights())),
      ready(spendTab(READY, response(), [txn({ pending: true })])),
      ready(debtTab(READY, response(), ACCOUNTS, insights())),
    ]);
    for (const s of all) {
      expect(s, s).not.toContain("·");
      expect(s, s).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(s, s).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{2,4}/);
    }
  });
});

// ---- Debt -------------------------------------------------------------------------

describe("debtTab", () => {
  it("the total owed is the plan's, and cards, loans and the overdrawn account are listed", () => {
    const value = ready(debtTab(READY, response(), ACCOUNTS, insights()));
    // Card 250 + loan 8,000 + overdrawn 45.
    expect(value.totalLines).toEqual(["You owe $8,295.00 in total."]);
    expect(value.cards.map((c) => [c.name, c.amount, c.notes])).toEqual([
      ["Visa", "$250.00", ["50% of the $500.00 limit", "$42.00 interest in the last 3 months"]],
    ]);
    expect(value.loans.map((l) => [l.name, l.amount])).toEqual([["Car loan", "$8,000.00"]]);
    expect(value.overdrawn).toEqual({
      title: "Overdrawn accounts",
      rows: [{ id: "od", name: "Old checking", detail: "Bank 1, ending in 2222", amount: "$45.00", notes: [] }],
    });
  });

  // Mutation: the boundary written >= 0, or the lines swapped.
  it("T21: interest above zero is named; zero or below says none was charged", () => {
    const i = insights();
    expect(cardInterestLine(i, "visa")).toBe("$42.00 interest in the last 3 months");
    i.cardInterest.value![0].interestCents = 0;
    expect(cardInterestLine(i, "visa")).toBe("No interest charged in the last 3 months");
    i.cardInterest.value![0].interestCents = -150;
    expect(cardInterestLine(i, "visa")).toBe("No interest charged in the last 3 months");
  });

  it("a card counted over another number of months, or with interest missing, gets no interest line", () => {
    const short = insights();
    short.cardInterest.value![0].months = ["2026-10"];
    expect(cardInterestLine(short, "visa")).toBeNull();
    const missing = insights();
    missing.cardInterest.value![0] = { accountId: "visa", interestCents: null, months: [], missing: "not_enough_history" };
    expect(cardInterestLine(missing, "visa")).toBeNull();
    expect(cardInterestLine(null, "visa")).toBeNull();
  });

  // Mutation: the rates sentence written on every row.
  it("T21: rates, minimum payments and due dates are said once, only when something is owed", () => {
    const value = ready(debtTab(READY, response(), ACCOUNTS, insights()));
    expect(strings(value).filter((s) => s === RATES_NOT_AVAILABLE)).toHaveLength(1);
    const cashOnly = [ACCOUNTS[0]];
    const none = ready(
      debtTab(READY, response({ summary: summary({ creditUtilization: { accounts: [] } }) }), cashOnly, insights())
    );
    expect(none.ratesLine).toBeNull();
    expect(none.emptyLine).toBe(NO_DEBT_LINKED);
  });

  // F4 — mutation: totalLines kept beside the empty line ("You owe $0.00 in
  // total." with "No credit cards or loans are linked.").
  it("with nothing owed linked, says so alone, with no zero total", () => {
    // Nothing owed in the summary either: no card balance reported.
    const noCardUse = response({ summary: summary({ creditUtilization: { accounts: [] } }) });
    const none = ready(debtTab(READY, noCardUse, [ACCOUNTS[0]], insights()));
    expect(none.emptyLine).toBe(NO_DEBT_LINKED);
    expect(none.totalLines).toEqual([]);
    expect(strings(none).filter((s) => /in total/.test(s))).toEqual([]);
    // Something owed: the total stays and no empty line is said.
    const owed = ready(debtTab(READY, response(), ACCOUNTS, insights()));
    expect(owed.emptyLine).toBeNull();
    expect(owed.totalLines).toEqual(["You owe $8,295.00 in total."]);
  });

  // Mutation: the total lines emptied whenever the empty line is said, a line
  // saying why no total could be worked out included.
  it("with nothing owed linked and a balance not reported, the reason stays beside the empty line", () => {
    const noBalance = [
      ACCOUNTS[0],
      planAccount({ accountId: "sav", name: "Savings", subtype: "savings", currentCents: null }),
    ];
    const value = ready(debtTab(READY, response(), noBalance, insights()));
    expect(value.emptyLine).toBe(NO_DEBT_LINKED);
    expect(value.totalLines).toEqual(["No balance reported for Savings."]);
    expect(value.cards).toEqual([]);
    expect(value.loans).toEqual([]);
    expect(value.overdrawn).toBeNull();
  });

  // Mutation: the owed check dropped from the empty line's condition.
  it("with no card or loan listed but a total that owes something, says the total alone", () => {
    // The summary counts $250.00 of card use; the list holds only checking.
    const value = ready(debtTab(READY, response(), [ACCOUNTS[0]], insights()));
    expect(value.totalLines).toEqual(["You owe $250.00 in total."]);
    expect(value.emptyLine).toBeNull();
    expect(strings(value)).not.toContain(NO_DEBT_LINKED);
  });
});
