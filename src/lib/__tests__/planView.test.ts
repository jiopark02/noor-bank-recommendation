import { describe, it, expect } from "vitest";
import {
  connectionsUpdatedLine,
  creditUsedCents,
  formatCents,
  type ScreenInsights,
  type ScreenSummary,
} from "../bankSummaryView";
import {
  NET_WORTH_UNAVAILABLE,
  NOT_ENOUGH_HISTORY,
  PLAN_DATA_PROBLEM_NOTE,
  SPENDING_NONE,
  SPENDING_NONE_IN_MONTHS,
  SPENDING_REFUNDS_EXCEEDED,
  SPENDING_REFUNDS_EXCEEDED_IN_MONTHS,
  SPENDING_REFUNDS_MATCHED,
  cushionSentence,
  netWorthComposition,
  netWorthSentence,
  netWorthTotalSentence,
  netWorthView,
  notCountedLine,
  planAccountGroups,
  planAccountKind,
  planIndicators,
  planNetWorth,
  planScreen,
  planSpendingChart,
  planSummaryAnswer,
  selectedSpendingRow,
  type PlanAccount,
  type SpendingChart,
  type PlanNetWorth,
  type PlanScreen,
} from "../planView";

/**
 * What the plan screen shows, decided from a summary response. Every test is
 * named after the property it holds; the mutation that breaks the property is
 * written next to it.
 */

type Connection = {
  itemId: string;
  institutionName: string | null;
  status: "ok" | "login_required" | "syncing" | "failed";
  lastSuccessfulUpdate: string | null;
};

const ok = (n: number): Connection => ({
  itemId: `item-${n}`,
  institutionName: `Bank ${n}`,
  status: "ok",
  lastSuccessfulUpdate: "2026-11-27T15:00:00Z",
});
const failed = (n: number): Connection => ({
  itemId: `item-${n}`,
  institutionName: `Bank ${n}`,
  status: "failed",
  lastSuccessfulUpdate: null,
});

function account(over: Partial<PlanAccount> & { accountId: string }): PlanAccount {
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

const card = (id: string, cents: number | null, over: Partial<PlanAccount> = {}): PlanAccount =>
  account({ accountId: id, type: "credit", subtype: "credit card", currentCents: cents, ...over });

/**
 * A summary as the route sends it. `cards` is the summary's own credit
 * entries: the cards the engine kept, in US dollars.
 */
function summary(cards: Array<{ accountId: string; balanceCents: number | null }> = []): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { incomeCents: 250000, spendingNetCents: 4000, period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: 75000,
      keepCents: 25000,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule: "end_of_calendar_month" },
      totals: {
        spendableCashCents: 100000,
        upcomingRecurringCents: 1500,
        reservedCreditCents: 0,
        bufferCents: 2000,
        essentialCents: 6000,
        discretionaryCents: 3000,
        lastYearReserveCents: 0,
        plannedExpensesCents: 0,
        pendingMovesCents: 0,
        cushionFloorCents: 75000,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
      inputs: {
        cushionFloor: { cents: 75000, source: "default", asOf: null },
        essential: { cents: 6000, days: 13, windowDays: 90 },
        discretionary: { cents: 3000, days: 13, windowDays: 90 },
      },
    },
    recurring: { totalMonthlyCents: null, items: [] },
    creditUtilization: {
      accounts: cards.map((c) => ({ accountId: c.accountId, balanceCents: c.balanceCents, ratioBasisPoints: null })),
    },
    cashBalanceCents: null,
  };
}

/** The summary entries for the USD cards among `accounts`, as the route builds them. */
function summaryFor(accounts: PlanAccount[]): ScreenSummary {
  return summary(
    accounts
      .filter((a) => a.type === "credit" && a.currency === "USD")
      .map((a) => ({ accountId: a.accountId, balanceCents: a.currentCents }))
  );
}

function months(list: string[]) {
  return list.map((month, i) => ({
    month,
    essentialCents: 100000 + i,
    lumpyCents: 20000,
    discretionaryCents: 30000,
    debtPaymentsCents: 10000,
  }));
}

function insights(): ScreenInsights {
  return {
    monthlyFlow: {
      months: { value: months(["2026-08", "2026-09", "2026-10"]), missing: null },
      average: {
        value: {
          incomeCents: 500000,
          spendingCents: 400000,
          surplusCents: 100000,
          savingsRateBp: 2000,
          housingRatioBp: 3000,
          debtPaymentRatioBp: 1000,
          fixedCostRatioBp: null,
          months: ["2026-08", "2026-09", "2026-10"],
        },
        missing: null,
      },
      regularIncome: { value: { monthlyCents: 500000 }, missing: null },
      irregularIncome: { value: null, missing: "not_applicable" },
    },
    emergencyFund: { value: { currentCents: 300000, monthsCoveredTimes100: 250, monthsMissing: null }, missing: null },
    cardInterest: { value: null, missing: "not_applicable" },
    recurringDeposits: { value: null, missing: "not_applicable" },
    leftOut: { value: null, missing: "not_applicable" },
  };
}

/** A summary body as the route sends it. */
function body(
  connections: Connection[],
  accounts: PlanAccount[],
  s: ScreenSummary | null,
  ins: ScreenInsights | null
): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify({
      success: true,
      connections,
      accounts: accounts.map((a) => ({ ...a, availableCents: null, limitCents: null })),
      summary: s,
      insights: ins,
    })
  );
}

/** The zone the fixtures' summary request carried. */
const TIME_ZONE = "UTC";

function screenOf(
  connections: Connection[],
  accounts: PlanAccount[],
  ins: ScreenInsights | null,
  s: ScreenSummary | null = summaryFor(accounts)
): PlanScreen {
  const answer = planSummaryAnswer(true, body(connections, accounts, s, ins));
  if (answer.kind !== "loaded") throw new Error("fixture did not load");
  return planScreen(answer, TIME_ZONE);
}

/** Every string anywhere in a value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

const ZERO_DOLLARS = /\$0\.00(?!\d)/;

function total(r: PlanNetWorth): Extract<PlanNetWorth, { kind: "total" }> {
  if (r.kind !== "total") throw new Error(`expected a total, got ${r.kind}`);
  return r;
}

function totalFor(accounts: PlanAccount[], connections: Connection[] = [ok(1)]) {
  return planNetWorth(connections, accounts, summaryFor(accounts));
}

// ---- what the user owns and owes ----------------------------------------------

describe("planNetWorth", () => {
  // Mutation: the total is computed apart from the parts.
  it("T1: the parts under each side add up to that side, and the sides to the net", () => {
    const fixtures: PlanAccount[][] = [
      [account({ accountId: "chk", currentCents: 120000 })],
      [
        account({ accountId: "chk", currentCents: 120000 }),
        account({ accountId: "sav", subtype: "savings", currentCents: 500000 }),
        account({ accountId: "ira", type: "investment", subtype: "ira", currentCents: 900000 }),
        account({ accountId: "brk", type: "brokerage", subtype: "brokerage", currentCents: 10000 }),
        card("visa", 45000),
        account({ accountId: "car", type: "loan", subtype: "auto", currentCents: 1200000 }),
      ],
      [account({ accountId: "chk", currentCents: -5000 }), account({ accountId: "sav", subtype: "savings", currentCents: 100000 }), card("visa", 20000)],
      [card("visa", 30000)],
    ];
    for (const accounts of fixtures) {
      const r = total(totalFor(accounts));
      expect(r.cashCents + r.investmentsCents).toBe(r.ownCents);
      expect(r.creditCardsCents + r.loansCents + r.overdrawnCents).toBe(r.oweCents);
      expect(r.ownCents - r.oweCents).toBe(r.netCents);
      expect(netWorthSentence(r.netCents)).toContain(formatCents(Math.abs(r.netCents)));
      const sides = netWorthComposition(r);
      expect(sides.own.heading).toBe(`You own ${formatCents(r.ownCents)}`);
      // Nothing owed means no owe side (T34).
      if (r.oweCents === 0) expect(sides.owe).toBeNull();
      else expect(sides.owe?.heading).toBe(`You owe ${formatCents(r.oweCents)}`);
      // A kind is listed when an account of that kind is counted or its amount is not zero.
      const ownKinds: Array<[boolean, number]> = [
        [r.held.cash, r.cashCents],
        [r.held.investments, r.investmentsCents],
      ];
      expect(sides.own.parts.map((p) => p.amount)).toEqual(
        ownKinds.filter(([held, cents]) => held || cents !== 0).map(([, cents]) => formatCents(cents))
      );
    }
  });

  // Mutation: a null balance is added as 0.
  it("T2: an account with no balance means no total, and names the account", () => {
    const r = totalFor([account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "Savings", subtype: "savings", currentCents: null })]);
    expect(r.kind).toBe("missing");
    expect("netCents" in r).toBe(false);
    if (r.kind === "missing") expect(r.accounts).toEqual(["Savings"]);
  });

  // Mutation: the connection statuses are not checked.
  it("T3: a bank that was not read means no total, and names the bank", () => {
    const r = planNetWorth([ok(1), failed(2)], [account({ accountId: "chk", currentCents: 100000 })], summary());
    expect(r.kind).toBe("missing");
    expect("netCents" in r).toBe(false);
    if (r.kind === "missing") expect(r.banks).toEqual(["Bank 2"]);
  });

  // Mutation: an account of type other is added to cash.
  it("T4: an account of unknown type is left out and named", () => {
    const r = total(totalFor([account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "Mystery", type: "other", subtype: null, currentCents: 70000 })]));
    expect(r.cashCents).toBe(100000);
    expect(r.notCounted).toEqual([{ name: "Mystery", reason: "type_unknown" }]);
    expect(notCountedLine(r.notCounted[0])).toBe("Not counted: Mystery (account type unknown)");
  });

  // Mutation: the currency check is removed.
  it("T5: an account in another currency than US dollars is left out and named", () => {
    for (const currency of ["CAD", "EUR", "usd"]) {
      const r = total(totalFor([account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "Abroad", currency, currentCents: 900000 })]));
      expect(r.cashCents).toBe(100000);
      expect(r.netCents).toBe(100000);
      expect(r.notCounted.map(notCountedLine)).toEqual(["Not counted: Abroad (not in US dollars)"]);
    }
  });

  // Mutation: cards are added from the accounts list directly.
  it("T6: a card with a credit balance counts as 0 owed", () => {
    const accounts = [account({ accountId: "chk", currentCents: 100000 }), card("visa", -5000)];
    const r = total(totalFor(accounts));
    expect(r.creditCardsCents).toBe(0);
    expect(r.oweCents).toBe(0);
    expect(r.netCents).toBe(100000);
  });

  // Mutation: cards are added from the accounts list directly.
  it("T17: a card seen through two banks is counted once, as the summary counts it", () => {
    const twin = { institutionName: "Bank 1", subtype: "credit card", mask: "4242", name: "Visa" };
    const accounts = [
      account({ accountId: "chk", currentCents: 100000 }),
      card("card-old", 30000, twin),
      card("card-new", 50000, twin),
    ];
    // The route's credit entries leave out the copy the engine did not keep.
    const r = total(planNetWorth([ok(1), ok(2)], accounts, summary([{ accountId: "card-new", balanceCents: 50000 }])));
    expect(r.creditCardsCents).toBe(50000);
    expect(r.netCents).toBe(50000);
  });

  // Mutation: cards are summed here instead of through creditUsedCents.
  it("T18: the card figure is the dashboard's figure, and an unknown one means no total", () => {
    const fixtures: Array<{ accounts: PlanAccount[]; s: ScreenSummary }> = [
      { accounts: [card("a", 30000), card("b", 12000)], s: summary([{ accountId: "a", balanceCents: 30000 }, { accountId: "b", balanceCents: 12000 }]) },
      { accounts: [card("a", -100)], s: summary([{ accountId: "a", balanceCents: -100 }]) },
      { accounts: [card("a", 900, { currency: "CAD" }), card("b", 500)], s: summary([{ accountId: "b", balanceCents: 500 }]) },
    ];
    for (const f of fixtures) {
      expect(total(planNetWorth([ok(1)], f.accounts, f.s)).creditCardsCents).toBe(creditUsedCents(f.s));
    }
    const unknown = planNetWorth([ok(1)], [card("a", 30000), card("Store card", null)], summary([{ accountId: "a", balanceCents: 30000 }, { accountId: "Store card", balanceCents: null }]));
    expect(unknown.kind).toBe("missing");
    if (unknown.kind === "missing") expect(unknown.accounts).toEqual(["Store card"]);
  });

  // Mutation: the look-alike check is removed.
  it("T19: two accounts that look like the same account mean no total", () => {
    const pairs: Array<Partial<PlanAccount>> = [
      { type: "depository", subtype: "checking" },
      { type: "loan", subtype: "student" },
      { type: "investment", subtype: "ira" },
    ];
    for (const kind of pairs) {
      const twin = { ...kind, institutionName: "Bank 1", mask: "0001", name: "Everyday" };
      const r = planNetWorth([ok(1), ok(2)], [account({ accountId: "x", currentCents: 1000, ...twin }), account({ accountId: "y", currentCents: 2000, ...twin })], summary());
      expect(r.kind).toBe("missing");
      expect("netCents" in r).toBe(false);
      if (r.kind === "missing") expect(r.lookAlike).toEqual(["Everyday"]);
    }
    const twin = { institutionName: "Bank 1", mask: "0001", name: "Everyday" };
    const differs: Array<Partial<PlanAccount>> = [
      { institutionName: "Bank 2" },
      { subtype: "savings" },
      { mask: "0002" },
      { name: "Rainy day" },
      { type: "loan" },
    ];
    for (const change of differs) {
      const r = planNetWorth([ok(1)], [account({ accountId: "x", currentCents: 1000, ...twin }), account({ accountId: "y", currentCents: 2000, ...twin, ...change })], summary());
      expect(r.kind, JSON.stringify(change)).toBe("total");
    }
  });

  // Mutation: empty or missing parts are compared as equal.
  it("T20: accounts with a part missing are never taken as look-alikes", () => {
    for (const mask of [null, "", "  "]) {
      const twin = { institutionName: "Bank 1", mask, name: "Everyday" };
      const r = planNetWorth([ok(1)], [account({ accountId: "x", currentCents: 1000, ...twin }), account({ accountId: "y", currentCents: 2000, ...twin })], summary());
      expect(r.kind).toBe("total");
    }
  });

  // Mutation: a negative checking balance is added to cash as it is.
  it("T21: an overdrawn account is listed with what the user owes", () => {
    const r = total(totalFor([account({ accountId: "chk", currentCents: -5000 }), account({ accountId: "sav", subtype: "savings", currentCents: 100000 }), card("visa", 20000)]));
    expect(r).toMatchObject({ cashCents: 100000, overdrawnCents: 5000, ownCents: 100000, oweCents: 25000, netCents: 75000 });
    expect(netWorthSentence(r.netCents)).toBe("You own $750.00 more than you owe.");
    // No loan account is counted and the loan amount is zero, so Loans is not listed.
    expect(netWorthComposition(r).owe.parts.map((p) => [p.label, p.amount])).toEqual([
      ["Credit cards", "$200.00"],
      ["Overdrawn accounts", "$50.00"],
    ]);
  });

  // Mutation: the overdrawn amount is drawn as a negative figure.
  it("T22: no line about what the user owns or owes shows a negative amount", () => {
    const fixtures = [
      [account({ accountId: "chk", currentCents: -5000 }), account({ accountId: "sav", subtype: "savings", currentCents: 100000 }), card("visa", 20000)],
      [account({ accountId: "chk", currentCents: -5000 })],
      [account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "car", type: "loan", subtype: "auto", currentCents: -2500 })],
      [account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "ira", type: "investment", subtype: "ira", currentCents: -7000 })],
      [account({ accountId: "brk", type: "brokerage", subtype: "brokerage", currentCents: -300 }), card("visa", 20000)],
    ];
    for (const accounts of fixtures) {
      const screen = screenOf([ok(1)], accounts, insights());
      expect(strings(screen).filter((s) => s.indexOf("-$") >= 0)).toEqual([]);
    }
    const alone = total(totalFor([account({ accountId: "chk", currentCents: -5000 })]));
    expect(netWorthSentence(alone.netCents)).toBe("You owe $50.00 more than you own.");
    const none = total(totalFor([account({ accountId: "chk", currentCents: 5000 })]));
    // Nothing is owed, so there is no owe side to list an overdrawn line in.
    expect(netWorthComposition(none).owe).toBeNull();
  });

  // Mutation: the owe side is left out only when the amount owed is below zero.
  it("T34: the owe side is drawn only when the user owes something", () => {
    const nothingOwed = [
      [account({ accountId: "chk", currentCents: 32000 })],
      // A counted card with a $0.00 balance still owes nothing.
      [account({ accountId: "chk", currentCents: 32000 }), card("visa", 0)],
    ];
    for (const accounts of nothingOwed) {
      const r = total(totalFor(accounts));
      expect(r.oweCents).toBe(0);
      expect(netWorthComposition(r).owe).toBeNull();
      const screen = screenOf([ok(1)], accounts, insights());
      if (screen.netWorth.kind !== "total") throw new Error("expected a total");
      expect(screen.netWorth.owe).toBeNull();
      expect(strings(screen).filter((s) => s.indexOf("You owe") === 0)).toEqual([]);
    }
    const owing = total(totalFor([account({ accountId: "chk", currentCents: 32000 }), card("visa", 1)]));
    expect(netWorthComposition(owing).owe).toMatchObject({ heading: "You owe $0.01", cents: 1 });
  });

  // Mutation: the own side's form is chosen the other way round.
  it("T37: with no owe side the own side is its parts only; beside an owe side it keeps its heading and bar", () => {
    const alone = [account({ accountId: "chk", currentCents: 32000 })];
    const screen = screenOf([ok(1)], alone, insights());
    if (screen.netWorth.kind !== "total") throw new Error("expected a total");
    expect(screen.netWorth.owe).toBeNull();
    expect(screen.netWorth.own).toEqual({ kind: "parts", parts: [{ label: "Cash", amount: "$320.00" }] });
    expect(strings(screen.netWorth).filter((s) => s.indexOf("You own $320.00") === 0)).toEqual(["You own $320.00."]);

    const owing = [account({ accountId: "chk", currentCents: 52000 }), card("visa", 20000)];
    const both = screenOf([ok(1)], owing, insights());
    if (both.netWorth.kind !== "total") throw new Error("expected a total");
    expect(both.netWorth.owe).not.toBeNull();
    if (both.netWorth.own.kind !== "side") throw new Error("expected the own side with its heading and bar");
    expect(both.netWorth.own.side).toMatchObject({ heading: "You own $520.00", barPercent: 100 });
    expect(both.netWorth.own.side.parts).toEqual([{ label: "Cash", amount: "$520.00" }]);
  });

  // Mutation: the branch for owing nothing is removed.
  it("T35: owing nothing reads as what the user owns, alone", () => {
    for (const accounts of [
      [account({ accountId: "chk", currentCents: 32000 })],
      [account({ accountId: "chk", currentCents: 32000 }), card("visa", 0)],
    ]) {
      const r = total(totalFor(accounts));
      expect(netWorthTotalSentence(r)).toBe("You own $320.00.");
      const screen = screenOf([ok(1)], accounts, insights());
      if (screen.netWorth.kind !== "total") throw new Error("expected a total");
      expect(screen.netWorth.sentence).toBe("You own $320.00.");
    }
  });

  // Mutation: the branch is taken whenever the amount owed is zero or more.
  it("T36: owing something keeps the sentence as it was, a net of zero or below included", () => {
    const some = total(totalFor([account({ accountId: "chk", currentCents: 52000 }), card("visa", 20000)]));
    expect(netWorthTotalSentence(some)).toBe("You own $320.00 more than you owe.");
    const below = total(totalFor([account({ accountId: "chk", currentCents: 10000 }), card("visa", 15000)]));
    expect(netWorthTotalSentence(below)).toBe("You owe $50.00 more than you own.");
    const even = total(totalFor([account({ accountId: "chk", currentCents: 10000 }), card("visa", 10000)]));
    expect(netWorthTotalSentence(even)).toBe("You own $0.00 more than you owe.");
    for (const r of [some, below, even]) expect(netWorthTotalSentence(r)).toBe(netWorthSentence(r.netCents));
  });

  // Mutations: the owing-nothing branch narrowed back to a net above zero; an
  // own side with no part handed to the screen as an empty list.
  it("owing nothing with nothing owned reads as owning $0.00, with no empty list under it", () => {
    const empty = total(totalFor([account({ accountId: "chk", currentCents: 0 })]));
    expect(empty.oweCents).toBe(0);
    expect(empty.netCents).toBe(0);
    expect(netWorthTotalSentence(empty)).toBe("You own $0.00.");
    const withCash = screenOf([ok(1)], [account({ accountId: "chk", currentCents: 0 })], insights());
    if (withCash.netWorth.kind !== "total") throw new Error("expected a total");
    expect(withCash.netWorth.sentence).toBe("You own $0.00.");
    expect(withCash.netWorth.own).toEqual({ kind: "parts", parts: [{ label: "Cash", amount: "$0.00" }] });

    // Only a card at $0.00 is counted: nothing owned and nothing owed, and no
    // part to list on the own side.
    const cardOnly = screenOf([ok(1)], [card("visa", 0)], insights());
    if (cardOnly.netWorth.kind !== "total") throw new Error("expected a total");
    expect(cardOnly.netWorth.sentence).toBe("You own $0.00.");
    expect(cardOnly.netWorth.owe).toBeNull();
    expect(cardOnly.netWorth.own).toEqual({ kind: "none" });
  });

  // Mutation: the below-zero check on loans, investments and brokerage is removed.
  it("T24: a loan, investment or brokerage account below zero means no total, and names the account", () => {
    for (const kind of [
      { type: "loan", subtype: "auto" },
      { type: "investment", subtype: "ira" },
      { type: "brokerage", subtype: "brokerage" },
    ]) {
      const accounts = [account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "Odd", ...kind, currentCents: -1 })];
      const r = totalFor(accounts);
      expect(r.kind, kind.type).toBe("missing");
      expect("netCents" in r).toBe(false);
      if (r.kind === "missing") expect(r.belowZero).toEqual(["Odd"]);
      expect(screenOf([ok(1)], accounts, insights()).netWorth).toEqual({
        kind: "lines",
        lines: ["Odd has a balance below zero, so we can't add up your accounts yet."],
        notCounted: [],
      });
      // Zero is a balance, not below it.
      expect(totalFor([account({ accountId: "Odd", ...kind, currentCents: 0 })]).kind, kind.type).toBe("total");
    }
    // Gathered with the other reasons, so every one is named at once.
    const both = screenOf(
      [ok(1)],
      [account({ accountId: "Savings", subtype: "savings", currentCents: null }), account({ accountId: "Car", type: "loan", subtype: "auto", currentCents: -500 })],
      insights()
    );
    expect(both.netWorth).toMatchObject({
      kind: "lines",
      lines: ["No balance reported for Savings.", "Car has a balance below zero, so we can't add up your accounts yet."],
    });
    // A checking account below zero is still overdrawn, with a total.
    expect(total(totalFor([account({ accountId: "chk", currentCents: -5000 })])).overdrawnCents).toBe(5000);
  });

  // Mutation: a null currency is given the not-in-US-dollars reason.
  it("T28: an account with no currency is left out and named as currency unknown", () => {
    const r = total(totalFor([account({ accountId: "chk", currentCents: 100000 }), account({ accountId: "Abroad", currency: null, currentCents: 900000 })]));
    expect(r.cashCents).toBe(100000);
    expect(r.notCounted).toEqual([{ name: "Abroad", reason: "currency_unknown" }]);
    expect(r.notCounted.map(notCountedLine)).toEqual(["Not counted: Abroad (currency unknown)"]);
    const both = total(totalFor([account({ accountId: "chk", currentCents: 1000 }), account({ accountId: "A", currency: null }), account({ accountId: "B", currency: "CAD" })]));
    expect(both.notCounted.map(notCountedLine)).toEqual([
      "Not counted: A (currency unknown)",
      "Not counted: B (not in US dollars)",
    ]);
  });
});

// ---- indicators ----------------------------------------------------------------

describe("planIndicators and the spending chart", () => {
  // Mutation: two of the three missing reasons are handled alike.
  it("T7: a data problem hides its block and raises the top line; not enough history says so; not applicable hides alone", () => {
    const cases: Array<{ reason: "data_problem" | "not_enough_history" | "not_applicable"; lines: string[]; problem: boolean; chart: string }> = [
      { reason: "data_problem", lines: [], problem: true, chart: "data_problem" },
      { reason: "not_enough_history", lines: [NOT_ENOUGH_HISTORY], problem: false, chart: "not_enough_history" },
      { reason: "not_applicable", lines: [], problem: false, chart: "hidden" },
    ];
    for (const c of cases) {
      const flow = insights();
      flow.monthlyFlow.average = { value: null, missing: c.reason };
      expect(planIndicators(flow).flow, `average ${c.reason}`).toEqual(c.lines);
      expect(planIndicators(flow).dataProblem, `average ${c.reason}`).toBe(c.problem);

      const fund = insights();
      fund.emergencyFund = { value: null, missing: c.reason };
      expect(planIndicators(fund).cushion, `fund ${c.reason}`).toEqual(c.lines);
      expect(planIndicators(fund).dataProblem, `fund ${c.reason}`).toBe(c.problem);

      const months = insights();
      months.emergencyFund = { value: { currentCents: 300000, monthsCoveredTimes100: null, monthsMissing: c.reason }, missing: null };
      expect(planIndicators(months).cushion, `monthsMissing ${c.reason}`).toEqual(c.lines);
      expect(planIndicators(months).dataProblem, `monthsMissing ${c.reason}`).toBe(c.problem);

      const chart = insights();
      chart.monthlyFlow.months = { value: null, missing: c.reason };
      expect(planSpendingChart(chart).kind, `months ${c.reason}`).toBe(c.chart);
      // The monthly rows are drawn on the spend tab, not on this screen.
      expect(planIndicators(chart).dataProblem, `months ${c.reason}`).toBe(false);
    }
    const top = insights();
    top.monthlyFlow.average = { value: null, missing: "data_problem" };
    expect(screenOf([ok(1)], [account({ accountId: "chk", currentCents: 1000 })], top).topNote).toBe(PLAN_DATA_PROBLEM_NOTE);
  });

  // Mutation: no insights are treated as nothing to show.
  it("T8: no insights at all are a data problem everywhere", () => {
    expect(planIndicators(null)).toEqual({ dataProblem: true, flow: [], cushion: [] });
    expect(planSpendingChart(null).kind).toBe("data_problem");
    expect(screenOf([ok(1)], [account({ accountId: "chk", currentCents: 1000 })], null).topNote).toBe(PLAN_DATA_PROBLEM_NOTE);
  });

  // Mutation: the sign of the savings rate is not looked at.
  it("T9: a negative savings rate says how much more went out", () => {
    const negative = insights();
    negative.monthlyFlow.average.value!.savingsRateBp = -1250;
    expect(planIndicators(negative).flow).toContain("You spent 13% more than came in.");
    const positive = insights();
    positive.monthlyFlow.average.value!.savingsRateBp = 1250;
    expect(planIndicators(positive).flow).toContain("You kept 13% of it.");

    // Decided by the whole percent shown, halves rounded away from zero.
    // Mutation: the sign is taken from the ratio before rounding.
    const at = (bp: number) => {
      const i = insights();
      i.monthlyFlow.average.value!.savingsRateBp = bp;
      return planIndicators(i).flow[1];
    };
    expect(at(-30)).toBe("You kept 0% of it.");
    expect(at(49)).toBe("You kept 0% of it.");
    expect(at(-50)).toBe("You spent 1% more than came in.");
    expect(at(50)).toBe("You kept 1% of it.");
  });

  // Mutation: the zero check on the loan-payment ratio is removed.
  it("T10: a loan-payment ratio of 0 hides its line", () => {
    const zero = insights();
    zero.monthlyFlow.average.value!.debtPaymentRatioBp = 0;
    expect(planIndicators(zero).flow.some((l) => l.indexOf("loan payments") >= 0)).toBe(false);
    const some = insights();
    some.monthlyFlow.average.value!.debtPaymentRatioBp = 1000;
    expect(planIndicators(some).flow).toContain("10% of it went to loan payments.");

    // Mutation: the line is shown whenever the ratio before rounding is not 0.
    const at = (bp: number) => {
      const i = insights();
      i.monthlyFlow.average.value!.debtPaymentRatioBp = bp;
      return planIndicators(i).flow.filter((l) => l.indexOf("loan payments") >= 0);
    };
    expect(at(49)).toEqual([]);
    expect(at(50)).toEqual(["1% of it went to loan payments."]);
  });

  // Mutation: the ratio is worked out from the amounts.
  it("T12: ratios are the engine's own, never divided out of the amounts", () => {
    const i = insights();
    const average = i.monthlyFlow.average.value!;
    average.incomeCents = 500000;
    average.surplusCents = 300000;
    average.savingsRateBp = 1250;
    expect(planIndicators(i).flow).toContain("You kept 13% of it.");
    expect(planIndicators(i).flow).not.toContain("You kept 60% of it.");
  });

  // Mutation: the slice, or the sort, is removed.
  it("T13: the chart shows the latest six full months, oldest first, each with its total", () => {
    const i = insights();
    const rows = months(["2026-03", "2026-10", "2026-01", "2026-07", "2026-05", "2026-09", "2026-02", "2026-08"]);
    i.monthlyFlow.months = { value: rows, missing: null };
    const chart = planSpendingChart(i);
    if (chart.kind !== "rows") throw new Error("expected rows");
    expect(chart.rows.map((r) => r.month)).toEqual(["2026-03", "2026-05", "2026-07", "2026-08", "2026-09", "2026-10"]);
    for (const row of chart.rows) {
      const source = rows.find((r) => r.month === row.month)!;
      const sum = source.essentialCents + source.lumpyCents + source.discretionaryCents + source.debtPaymentsCents;
      expect(row.totalCents).toBe(sum);
      expect(row.segments.reduce((n, s) => n + s.cents, 0)).toBe(sum);
      expect(row.total).toBe(formatCents(sum));
    }
  });

  // T14 (data). Mutations: planScreen handing the plan screen a chart again;
  // the chart's data problem turning this screen's note on again, from
  // planScreen or from planIndicators. The chart is drawn on the money
  // screen's spend tab, which says so itself.
  it("T14: the plan screen is given no spending chart, and its months' data problem alone shows no note", () => {
    const i = insights();
    i.monthlyFlow.months = { value: months(["2026-09", "2026-10"]), missing: null };
    expect("chart" in screenOf([ok(1)], [account({ accountId: "chk", currentCents: 1000 })], i)).toBe(false);
    const broken = insights();
    broken.monthlyFlow.months = { value: null, missing: "data_problem" };
    expect(planSpendingChart(broken).kind).toBe("data_problem");
    expect(planIndicators(broken).flow.length).toBeGreaterThan(0);
    expect(planIndicators(broken).cushion.length).toBeGreaterThan(0);
    expect(screenOf([ok(1)], [account({ accountId: "chk", currentCents: 1000 })], broken).topNote).toBeNull();
  });

  // Mutation: the singular branch is removed.
  it("T23: one full month reads in the singular", () => {
    const one = insights();
    one.monthlyFlow.average.value!.months = ["2026-10"];
    expect(planIndicators(one).flow[0]).toBe("On average, $5,000.00 a month came in over the last full month.");
    const two = insights();
    two.monthlyFlow.average.value!.months = ["2026-09", "2026-10"];
    expect(planIndicators(two).flow[0]).toBe("On average, $5,000.00 a month came in over the last 2 full months.");
  });

  // Mutation: the bar draws every segment, or a segment at or below zero.
  it("T25: a part of a month at or below zero is not drawn, and every amount is still written out", () => {
    const i = insights();
    i.monthlyFlow.months = {
      value: [
        { month: "2026-09", essentialCents: 100000, lumpyCents: 0, discretionaryCents: -2000, debtPaymentsCents: 10000 },
        { month: "2026-10", essentialCents: 0, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
      ],
      missing: null,
    };
    const chart = planSpendingChart(i);
    if (chart.kind !== "rows") throw new Error("expected rows");
    expect(chart.rows[0].bars.map((b) => b.key)).toEqual(["essentialCents", "debtPaymentsCents"]);
    expect(chart.rows[1].bars).toEqual([]);
    for (const row of chart.rows) {
      for (const bar of row.bars) {
        expect(bar.cents).toBeGreaterThan(0);
        expect(bar.percent).toBeGreaterThan(0);
      }
      expect(row.segments).toHaveLength(4);
    }
    expect(chart.rows[0].srText).toBe(
      "Sep 2026: Essentials $1,000.00, One-off costs $0.00, Flexible $20.00 back, Loan payments $100.00."
    );
    expect(chart.rows[1].srText).toBe("Oct 2026: Essentials $0.00, One-off costs $0.00, Flexible $0.00, Loan payments $0.00.");
  });

  // Mutation: the loan-payment line is shown whenever its whole percent is not 0.
  it("T26: a loan-payment ratio whose whole percent is below zero hides its line", () => {
    const at = (bp: number) => {
      const i = insights();
      i.monthlyFlow.average.value!.debtPaymentRatioBp = bp;
      return planIndicators(i).flow.filter((l) => l.indexOf("loan payments") >= 0);
    };
    expect(at(-49)).toEqual([]);
    expect(at(-50)).toEqual([]);
    expect(at(-1000)).toEqual([]);
    expect(at(100)).toEqual(["1% of it went to loan payments."]);
  });

  // Mutation: the unit is always "months", or is chosen from the value before rounding.
  it("T27: a cushion shown as 1.0 reads in the singular", () => {
    expect(cushionSentence(100)).toBe("Your savings would cover 1.0 month of essential spending.");
    expect(cushionSentence(96)).toBe("Your savings would cover 1.0 month of essential spending.");
    expect(cushionSentence(104)).toBe("Your savings would cover 1.0 month of essential spending.");
    expect(cushionSentence(110)).toBe("Your savings would cover 1.1 months of essential spending.");
    expect(cushionSentence(0)).toBe("Your savings would cover 0.0 months of essential spending.");
    expect(cushionSentence(250)).toBe("Your savings would cover 2.5 months of essential spending.");
    const one = insights();
    one.emergencyFund = { value: { currentCents: 300000, monthsCoveredTimes100: 100, monthsMissing: null }, missing: null };
    expect(planIndicators(one).cushion).toEqual(["Your savings would cover 1.0 month of essential spending."]);
  });
});

// ---- the spending chart: refunds, the axis and the chosen month ----------------------

describe("planSpendingChart with refunds larger than spending", () => {
  type Month = { month: string; essentialCents: number; lumpyCents: number; discretionaryCents: number; debtPaymentsCents: number };
  const chartOf = (value: Month[]): SpendingChart => {
    const i = insights();
    i.monthlyFlow.months = { value, missing: null };
    return planSpendingChart(i);
  };
  const rowsOf = (value: Month[]) => {
    const chart = chartOf(value);
    if (chart.kind !== "rows") throw new Error(`expected rows, got ${chart.kind}`);
    return chart;
  };
  // Every month's net sum is below zero, but each has a series above zero.
  const allNegative: Month[] = [
    { month: "2026-09", essentialCents: 20000, lumpyCents: 0, discretionaryCents: -50000, debtPaymentsCents: 0 },
    { month: "2026-10", essentialCents: 11746, lumpyCents: 5000, discretionaryCents: -55000, debtPaymentsCents: 0 },
  ];
  // A month whose series above zero sum to more than its net sum.
  const mixed: Month[] = [
    { month: "2026-09", essentialCents: 10000, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
    { month: "2026-10", essentialCents: 60000, lumpyCents: 30000, discretionaryCents: -40000, debtPaymentsCents: 10000 },
  ];

  // Mutation: the axis is the largest net sum again.
  it("T29: months whose net sums are all below zero still draw their series above zero", () => {
    const chart = rowsOf(allNegative);
    expect(chart.rows[0].bars.map((b) => b.key)).toEqual(["essentialCents"]);
    expect(chart.rows[1].bars.map((b) => b.key)).toEqual(["essentialCents", "lumpyCents"]);
    // The tallest month's drawn series fill the axis.
    expect(chart.rows[0].bars[0].percent).toBe(100);
    for (const row of chart.rows) for (const bar of row.bars) expect(bar.percent).toBeGreaterThan(0);
  });

  // Mutation: a month's heights are divided by its net sum.
  it("T30: a month's heights together never pass 100", () => {
    for (const value of [allNegative, mixed, months(["2026-08", "2026-09", "2026-10"])]) {
      const chart = rowsOf(value);
      for (const row of chart.rows) {
        const height = row.bars.reduce((n, b) => n + b.percent, 0);
        expect(height, row.month).toBeLessThanOrEqual(100 + 1e-9);
      }
    }
    const tallest = rowsOf(mixed).rows[1];
    expect(tallest.bars.reduce((n, b) => n + b.percent, 0)).toBeCloseTo(100, 9);
  });

  // Mutation: the month's total is formatCents of its net sum.
  it("T31: no amount in the chart or its detail carries a minus sign", () => {
    for (const value of [allNegative, mixed]) {
      const chart = rowsOf(value);
      const texts: string[] = [];
      for (const row of chart.rows) {
        texts.push(row.total, row.srText, row.label, row.shortLabel);
        for (const line of row.detail) texts.push(line.label, line.amount);
      }
      expect(texts.filter((t) => t.indexOf("-$") >= 0)).toEqual([]);
    }
    const negative = rowsOf(allNegative);
    expect(negative.rows.map((r) => r.total)).toEqual([SPENDING_REFUNDS_EXCEEDED, SPENDING_REFUNDS_EXCEEDED]);
    expect(negative.rows[1].detail).toEqual([
      { key: "essentialCents", label: "Essentials", amount: "$117.46" },
      { key: "lumpyCents", label: "One-off costs", amount: "$50.00" },
      { key: "discretionaryCents", label: "Flexible", amount: "$550.00 back" },
    ]);
    const positive = rowsOf(mixed);
    expect(positive.rows[1].total).toBe("$600.00");
    expect(positive.rows[0].total).toBe("$100.00");
    // A net sum of exactly zero is a sentence too, never $0.00.
    const zero = rowsOf([
      { month: "2026-09", essentialCents: 5000, lumpyCents: 0, discretionaryCents: -5000, debtPaymentsCents: 0 },
      { month: "2026-10", essentialCents: 0, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
    ]);
    expect(zero.rows.map((r) => r.total)).toEqual([SPENDING_REFUNDS_MATCHED, SPENDING_NONE]);
    expect(zero.rows[1].detail).toEqual([]);
  });

  // Mutations: a series below zero written without its amount, or with its
  // signed amount; the word after it dropped.
  it("a month's detail lines, read with \"back\" as a minus, add up to its total", () => {
    const row = rowsOf(mixed).rows[1];
    expect(row.total).toBe("$600.00");
    expect(row.detail).toEqual([
      { key: "essentialCents", label: "Essentials", amount: "$600.00" },
      { key: "lumpyCents", label: "One-off costs", amount: "$300.00" },
      { key: "discretionaryCents", label: "Flexible", amount: "$400.00 back" },
      { key: "debtPaymentsCents", label: "Loan payments", amount: "$100.00" },
    ]);
    const signed = row.detail.map((line) => {
      const m = /^\$([\d,]+)\.(\d{2})( back)?$/.exec(line.amount);
      if (m === null) throw new Error(`not an amount: ${line.amount}`);
      const cents = Number(m[1].replace(/,/g, "")) * 100 + Number(m[2]);
      return m[3] ? -cents : cents;
    });
    expect(signed.reduce((n, c) => n + c, 0)).toBe(row.totalCents);
    expect(row.srText).toBe(
      "Oct 2026: Essentials $600.00, One-off costs $300.00, Flexible $400.00 back, Loan payments $100.00."
    );
    for (const text of [row.srText, ...row.detail.map((l) => l.amount)]) expect(text).not.toContain("-$");
  });

  // Mutations: the branch for nothing to draw is removed; the two sentences
  // swapped; one sentence for both cases.
  it("T32: months with nothing above zero give one sentence in place of the chart, by why", () => {
    const refunds: Month[] = [
      { month: "2026-09", essentialCents: 0, lumpyCents: 0, discretionaryCents: -2000, debtPaymentsCents: 0 },
      { month: "2026-10", essentialCents: 0, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
    ];
    expect(chartOf(refunds)).toEqual({ kind: "no_spending", line: SPENDING_REFUNDS_EXCEEDED_IN_MONTHS });
    expect(SPENDING_REFUNDS_EXCEEDED_IN_MONTHS).toBe("Refunds were more than spending in these months.");
    const zero: Month[] = [
      { month: "2026-09", essentialCents: 0, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
      { month: "2026-10", essentialCents: 0, lumpyCents: 0, discretionaryCents: 0, debtPaymentsCents: 0 },
    ];
    expect(chartOf(zero)).toEqual({ kind: "no_spending", line: SPENDING_NONE_IN_MONTHS });
    expect(SPENDING_NONE_IN_MONTHS).toBe("No spending in these months.");
  });

  // Mutation: the month chosen first is the oldest.
  it("T33: the latest month is chosen first, and a month no longer shown falls back to it", () => {
    const chart = rowsOf(months(["2026-10", "2026-08", "2026-09"]));
    expect(chart.selected).toBe("2026-10");
    expect(selectedSpendingRow(chart.rows, chart.selected).month).toBe("2026-10");
    expect(selectedSpendingRow(chart.rows, "2026-08").month).toBe("2026-08");
    expect(selectedSpendingRow(chart.rows, "2025-01").month).toBe("2026-10");
    expect(chart.rows.map((r) => r.shortLabel)).toEqual(["Aug", "Sep", "Oct"]);
  });
});

// ---- missing figures --------------------------------------------------------------

describe("missing figures", () => {
  // Mutation: a missing state draws formatCents(0).
  it("T11: a missing figure is never drawn as $0", () => {
    const allMissing = insights();
    allMissing.monthlyFlow.months = { value: null, missing: "not_enough_history" };
    allMissing.monthlyFlow.average = { value: null, missing: "data_problem" };
    allMissing.emergencyFund = { value: null, missing: "not_applicable" };
    const screens: PlanScreen[] = [
      screenOf([ok(1), failed(2)], [account({ accountId: "chk", currentCents: 1000 })], null, null),
      screenOf([ok(1), failed(2)], [account({ accountId: "chk", currentCents: 1000 })], null),
      screenOf([ok(1)], [account({ accountId: "chk", currentCents: null })], null),
      screenOf([ok(1)], [account({ accountId: "other", type: "other", currentCents: null })], null),
      screenOf([ok(1)], [], allMissing),
      screenOf(
        [ok(1)],
        [
          account({ accountId: "x", currentCents: 1000, mask: "1", name: "Twin" }),
          account({ accountId: "y", currentCents: 1000, mask: "1", name: "Twin" }),
        ],
        allMissing
      ),
    ];
    const unavailable = planSummaryAnswer(true, { ...body([ok(1)], [], summary(), null), accounts: [{ accountId: 1 }] });
    if (unavailable.kind === "loaded") throw new Error("accounts of the wrong shape must not load as a summary");
    const brokenAccounts = planSummaryAnswer(true, body([ok(1)], [], summary(), null));
    if (brokenAccounts.kind !== "loaded") throw new Error("fixture did not load");
    screens.push(planScreen({ ...brokenAccounts, accounts: null }, TIME_ZONE));
    for (const screen of screens) {
      expect(strings(screen).filter((s) => ZERO_DOLLARS.test(s))).toEqual([]);
      expect(screen.netWorth.kind).not.toBe("total");
    }
    const lines = screens[screens.length - 1].netWorth;
    expect(lines).toEqual({ kind: "lines", lines: [NET_WORTH_UNAVAILABLE], notCounted: [] });

    // A real zero is still a value.
    const zero = insights();
    zero.monthlyFlow.months = { value: [{ month: "2026-10", essentialCents: 0, lumpyCents: 0, discretionaryCents: 5000, debtPaymentsCents: 0 }], missing: null };
    const chart = planSpendingChart(zero);
    if (chart.kind !== "rows") throw new Error("expected rows");
    expect(chart.rows[0].srText).toContain("Essentials $0.00");
  });
});

// ---- the accounts, grouped ------------------------------------------------------------

describe("planAccountGroups", () => {
  const mixed = [
    account({ accountId: "chk", name: "Checking", currentCents: 120000 }),
    account({ accountId: "sav", name: "Savings", subtype: "savings", currentCents: 300000 }),
    account({ accountId: "od", name: "Overdrawn checking", currentCents: -4500 }),
    account({ accountId: "brk", name: "Brokerage", type: "brokerage", subtype: "brokerage", currentCents: 50000 }),
    account({ accountId: "ira", name: "IRA", type: "investment", subtype: "ira", currentCents: 70000 }),
    card("visa", 25000, { name: "Visa" }),
    account({ accountId: "car", name: "Car loan", type: "loan", subtype: "auto", currentCents: 800000 }),
    account({ accountId: "eur", name: "Euro account", currency: "EUR", currentCents: 1000 }),
    account({ accountId: "odd", name: "Odd account", type: "other", currentCents: 1000 }),
  ];
  const worth = planNetWorth([ok(1)], mixed, summaryFor(mixed));

  // Mutation: planAccountGroups classifies on its own (an overdrawn account
  // sent to loans, investment and brokerage split, a non-USD account grouped).
  it("T19: groups the accounts by the same rules the total adds them up by", () => {
    if (worth.kind !== "total") throw new Error("fixture did not add up");
    const { groups, notCounted } = planAccountGroups(mixed, worth);
    expect(groups.map((g) => [g.key, g.label, g.accounts.map((r) => [r.account.accountId, r.overdrawn])])).toEqual([
      ["cash", "Cash", [["chk", false], ["sav", false], ["od", true]]],
      ["investments", "Investments", [["brk", false], ["ira", false]]],
      ["credit_cards", "Credit cards", [["visa", false]]],
      ["loans", "Loans", [["car", false]]],
    ]);
    expect(notCounted).toEqual(worth.notCounted);
    // Every account in a group is one the total counts, under that group.
    for (const g of groups) {
      for (const r of g.accounts) {
        const kind = planAccountKind(r.account);
        expect("counted" in kind && kind.counted, r.account.accountId).toBe(r.overdrawn ? "overdrawn" : g.key);
      }
    }
    const sum = (key: string) =>
      groups
        .filter((g) => g.key === key)
        .flatMap((g) => g.accounts.filter((r) => !r.overdrawn).map((r) => r.account.currentCents as number))
        .reduce((a, b) => a + b, 0);
    expect(worth.investmentsCents).toBe(sum("investments"));
    expect(worth.loansCents).toBe(sum("loans"));
    expect(worth.overdrawnCents).toBe(4500);
  });

  // Mutation: the overdrawn amount added to the cash group's total.
  it("the cash group's total is the plan's cash, with the overdrawn account listed but not added", () => {
    if (worth.kind !== "total") throw new Error("fixture did not add up");
    const cash = planAccountGroups(mixed, worth).groups.find((g) => g.key === "cash");
    expect(cash?.totalCents).toBe(worth.cashCents);
    expect(cash?.totalCents).toBe(420000);
    expect(cash?.accounts.some((r) => r.overdrawn)).toBe(true);
    // Each group's figure is the total's own.
    const totals = Object.fromEntries(planAccountGroups(mixed, worth).groups.map((g) => [g.key, g.totalCents]));
    expect(totals).toEqual({
      cash: worth.cashCents,
      investments: worth.investmentsCents,
      credit_cards: worth.creditCardsCents,
      loans: worth.loansCents,
    });
  });

  it("has no group totals when no total was added up, and no empty group", () => {
    const missing = planNetWorth([failed(1)], mixed, summaryFor(mixed));
    expect(missing.kind).toBe("missing");
    const { groups } = planAccountGroups(mixed, missing);
    expect(groups.every((g) => g.totalCents === null)).toBe(true);
    const onlyCash = [account({ accountId: "chk", currentCents: 100 })];
    expect(planAccountGroups(onlyCash, planNetWorth([ok(1)], onlyCash, summaryFor(onlyCash))).groups.map((g) => g.key)).toEqual([
      "cash",
    ]);
  });

  it("netWorthView is what the plan screen draws for the same figures", () => {
    const screen = screenOf([ok(1)], mixed, insights());
    expect(netWorthView(worth)).toEqual(screen.netWorth);
    expect(netWorthView({ kind: "unavailable" })).toEqual({
      kind: "lines",
      lines: [NET_WORTH_UNAVAILABLE],
      notCounted: [],
    });
  });
});

// ---- the answer ---------------------------------------------------------------------

describe("planSummaryAnswer", () => {
  // Mutation: the no-connection answer is read as a failure.
  it("T14: the route's no-connection answer is no connection, not a failure", () => {
    expect(planSummaryAnswer(false, { error: "No active bank connections found. Please connect a bank first." })).toEqual({ kind: "none" });
    expect(planSummaryAnswer(false, { error: "Unauthorized" })).toEqual({ kind: "failed" });
    expect(planSummaryAnswer(false, null)).toEqual({ kind: "failed" });
  });

  // Mutation: a body that does not parse loads as an empty summary.
  it("T15: a 2xx body missing a field the screens read is a failure", () => {
    expect(planSummaryAnswer(true, null)).toEqual({ kind: "failed" });
    expect(planSummaryAnswer(true, {})).toEqual({ kind: "failed" });
    expect(planSummaryAnswer(true, { success: true, connections: [], accounts: [], summary: {} })).toEqual({ kind: "failed" });
    const good = body([ok(1)], [account({ accountId: "chk", currentCents: 1000 })], summary(), insights());
    const loaded = planSummaryAnswer(true, good);
    expect(loaded.kind).toBe("loaded");
    // An account list that fits the other screens but lacks a field the plan
    // reads fails only what the user owns and owes.
    const noCurrency = JSON.parse(JSON.stringify(good));
    delete noCurrency.accounts[0].currency;
    const partial = planSummaryAnswer(true, noCurrency);
    expect(partial.kind).toBe("loaded");
    if (partial.kind === "loaded") {
      expect(partial.accounts).toBeNull();
      expect(partial.insights).not.toBeNull();
    }
  });

  // Mutation: the date taken from the browser's clock (new Date()) or read on
  // another calendar than the zone the request carried, instead of the
  // banks' last update through the money screen's line.
  it("T18: the date is the banks' last update, in the money screen's words, on the request's calendar", () => {
    const answerFor = (connections: Connection[]) => {
      const answer = planSummaryAnswer(true, body(connections, [], summary(), insights()));
      if (answer.kind !== "loaded") throw new Error("fixture did not load");
      return answer;
    };
    const late = { ...ok(1), lastSuccessfulUpdate: "2026-11-27T02:30:00Z" };
    const older = { ...ok(2), lastSuccessfulUpdate: "2026-11-24T15:00:00Z" };
    for (const [connections, zone] of [
      [[late], "America/Los_Angeles"],
      [[late], "Asia/Seoul"],
      [[late, older], "UTC"],
      [[late, { ...ok(2), lastSuccessfulUpdate: null }], "UTC"],
    ] as Array<[Connection[], string]>) {
      const screen = planScreen(answerFor(connections), zone);
      expect(screen.asOf).toBe(connectionsUpdatedLine(answerFor(connections).response.connections, zone));
    }
    expect(planScreen(answerFor([late]), "America/Los_Angeles").asOf).toBe("Updated Nov 26");
    expect(planScreen(answerFor([late]), "Asia/Seoul").asOf).toBe("Updated Nov 27");
    expect(planScreen(answerFor([late, older]), "UTC").asOf).toBe("Bank 2 updated Nov 24");
    // No bank read: no date at all, never today's.
    expect(planScreen(answerFor([failed(1)]), "UTC").asOf).toBe("");
  });
});
