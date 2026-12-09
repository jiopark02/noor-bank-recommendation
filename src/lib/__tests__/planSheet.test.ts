import { describe, it, expect } from "vitest";
import {
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  formatCents,
  formatCalendarDay,
  type ScreenInsights,
  type ScreenNextAction,
  type ScreenSummary,
} from "../bankSummaryView";
import { planNetWorth, type PlanAccount } from "../planView";
import type { SharedOwner } from "../sharedAccountsClient";
import * as sheetModule from "../../app/plan/planSheet";
import {
  COLUMN_COMBINED,
  COMBINED_MINE_MISSING,
  COMBINED_SHARED_NOT_READ,
  COUNTED_ONCE_NOTE,
  GAUGE_DATA_PROBLEM,
  KEPT_BACK_TOTAL_LABEL,
  NOTHING_OWED,
  OWN_DATA_ONLY,
  SCOPE_GROUP_LABEL,
  SCOPE_MINE_LABEL,
  SCOPE_WITH_SHARED_LABEL,
  SHARED_LOAD_FAILED,
  SHARED_NOT_READ,
  SHARED_SCOPE_NOTE,
  SHORTFALL_NOT_BROKEN_DOWN,
  combinedNetWorth,
  nextCycle,
  nowMine,
  nowWithShared,
  planGauges,
  planSheet,
  planSheetAnswer,
  scopeChoice,
  sharedNetWorth,
  type LoadedPlanAnswer,
  type WorthColumn,
} from "../../app/plan/planSheet";

/**
 * The plan sheet's decisions, executed. Each test names the mutation that
 * turns it red.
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

const CASH = 1_000_000;
const SPENDABLE = 200_000;
const PENDING = 1_000;
const AMOUNT = 73_500;
const KEEP = SPENDABLE - PENDING - AMOUNT;

function summary(
  over: {
    cards?: Array<{ accountId: string; balanceCents: number | null }>;
    amountCents?: number;
    showable?: boolean;
    status?: "computed" | "unavailable";
    reason?: string | null;
    rule?: "next_income_date" | "end_of_calendar_month";
  } = {}
): ScreenSummary {
  const computed = (over.status ?? "computed") === "computed";
  return {
    coverage: { safeToSpendShowable: over.showable ?? true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: over.status ?? "computed",
      reason: over.reason ?? null,
      amountCents: computed ? (over.amountCents ?? AMOUNT) : null,
      keepCents: computed ? KEEP : null,
      horizon: computed ? { from: "2026-11-18", to: "2026-11-30", days: 13, rule: over.rule ?? "end_of_calendar_month" } : null,
      totals: computed
        ? {
            spendableCashCents: SPENDABLE,
            upcomingRecurringCents: 20_001,
            reservedCreditCents: 10_003,
            bufferCents: 3_005,
            essentialCents: 12_007,
            discretionaryCents: 4_009,
            lastYearReserveCents: 0,
            plannedExpensesCents: 0,
            pendingMovesCents: PENDING,
            cushionFloorCents: 75_011,
            nextCycleDeficitCents: 0,
            detectedTransfersCents: 0,
          }
        : null,
      inputs: null,
    },
    recurring: { totalMonthlyCents: 20_001, items: [] },
    creditUtilization: {
      accounts: (over.cards ?? []).map((c) => ({ accountId: c.accountId, balanceCents: c.balanceCents, ratioBasisPoints: null })),
    },
    cashBalanceCents: null,
  } as ScreenSummary;
}

function insights(): ScreenInsights {
  return {
    monthlyFlow: {
      months: { value: [], missing: null },
      average: {
        value: {
          incomeCents: 500000,
          spendingCents: 400000,
          surplusCents: 100000,
          savingsRateBp: 2049,
          housingRatioBp: 3000,
          debtPaymentRatioBp: 1150,
          fixedCostRatioBp: null,
          months: ["2026-08", "2026-09", "2026-10"],
        },
        missing: null,
      },
      regularIncome: { value: null, missing: "not_applicable" },
      irregularIncome: { value: null, missing: "not_applicable" },
    },
    emergencyFund: { value: { currentCents: 300000, monthsCoveredTimes100: 250, monthsMissing: null }, missing: null },
    cardInterest: { value: null, missing: "not_applicable" },
    recurringDeposits: { value: null, missing: "not_applicable" },
    leftOut: { value: null, missing: "not_applicable" },
  };
}

const CHECKING = account({ accountId: "chk", name: "Everyday", mask: "1111", currentCents: CASH });

function answerOf(
  accounts: PlanAccount[] = [CHECKING],
  s: ScreenSummary | null = summary(),
  next: ScreenNextAction | null = { reason: "nothing_to_do", pick: null },
  connections: Connection[] = [ok(1)]
): LoadedPlanAnswer {
  const body = JSON.parse(
    JSON.stringify({
      success: true,
      connections,
      accounts: accounts.map((a) => ({ ...a, availableCents: null, limitCents: null })),
      summary: s === null ? null : { ...s, nextAction: next },
      insights: insights(),
    })
  );
  const answer = planSheetAnswer(true, body);
  if (answer.kind !== "loaded") throw new Error("fixture did not load");
  return answer;
}

function sharedAccount(over: Partial<SharedOwner["connections"][number]["accounts"][number]> = {}) {
  return {
    name: "Joint savings",
    mask: "9999",
    type: "depository",
    subtype: "savings",
    currentCents: 50_000,
    availableCents: null,
    currency: "USD",
    ...over,
  };
}

function owner(
  connections: Array<{ institutionName?: string | null; readable?: boolean; accounts?: ReturnType<typeof sharedAccount>[] }>
): SharedOwner {
  return {
    firstName: "Sam",
    connections: connections.map((c) => ({
      institutionName: c.institutionName === undefined ? "Bank 2" : c.institutionName,
      readable: c.readable ?? true,
      accounts: c.readable === false ? [] : (c.accounts ?? [sharedAccount()]),
    })),
  };
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

const DOLLARS = /\$\d/;

function figures(column: WorthColumn) {
  if (column.kind !== "figures") throw new Error(`expected figures, got ${JSON.stringify(column)}`);
  return column;
}

// ---- a shared bank that was not read --------------------------------------

describe("a shared bank that was not read", () => {
  // Mutation: the combined figure adds what was read when a shared bank was
  // not, or the user's own column is withheld with it.
  it("S1: the combined cell draws a sentence and no amount; the user's own column is drawn as before", () => {
    const owners = [owner([{ accounts: [sharedAccount()] }, { institutionName: "Bank 3", readable: false }])];
    const view = nowWithShared(answerOf(), owners);
    const [yours, shared, combined] = view.columns;
    expect(combined).toEqual({ kind: "lines", title: COLUMN_COMBINED, lines: [COMBINED_SHARED_NOT_READ], notes: [] });
    expect(strings(combined).join(" ")).not.toMatch(DOLLARS);
    expect(shared.kind).toBe("lines");
    expect(shared.kind === "lines" && shared.lines).toContain(SHARED_NOT_READ);
    expect(strings(shared).join(" ")).not.toMatch(DOLLARS);
    expect(figures(yours).net.amount).toBe(formatCents(CASH));
    expect(figures(yours).owned.amount).toBe(formatCents(CASH));
  });

  // Mutation: the not-read check moved after another reason, so the combined
  // cell names the user's own side instead.
  it("S2: a shared bank not read is the reason given even when the user's own total is missing too", () => {
    const owners = [owner([{ readable: false }])];
    const mine = planNetWorth([ok(1)], null, summary());
    expect(combinedNetWorth(mine, null, owners)).toEqual({ kind: "shared_not_read" });
    expect(combinedNetWorth(mine, null, [owner([{}])])).toEqual({ kind: "mine_missing" });
    const view = nowWithShared({ ...answerOf(), accounts: null }, [owner([{}])]);
    expect(view.columns[2]).toMatchObject({ kind: "lines", lines: [COMBINED_MINE_MISSING] });
  });
});

// ---- the same account on both sides -------------------------------------------------------

describe("an account in both lists", () => {
  const same = sharedAccount({ name: "Everyday", mask: "1111", subtype: "checking", currentCents: CASH });
  const other = sharedAccount({ currentCents: 50_000 });

  // Mutation: the shared copy of an account the user holds is added again.
  it("S3: is counted once in the combined figure, with the user's own amount, and says so", () => {
    const owners = [owner([{ institutionName: "Bank 1", accounts: [same, other] }])];
    const view = nowWithShared(answerOf(), owners);
    const combined = figures(view.columns[2]);
    expect(combined.net.amount).toBe(formatCents(CASH + 50_000));
    expect(combined.notes).toEqual([COUNTED_ONCE_NOTE]);
    // The shared column still lists what was shared.
    expect(figures(view.columns[1]).net.amount).toBe(formatCents(CASH + 50_000));
  });

  // Mutation: the match made on fewer parts than all five.
  it("S4: an account differing in any one part is not matched, so both are counted", () => {
    const variants = [
      { institutionName: "Bank 9", acc: same },
      { institutionName: "Bank 1", acc: { ...same, mask: "2222" } },
      { institutionName: "Bank 1", acc: { ...same, name: "Other" } },
      { institutionName: "Bank 1", acc: { ...same, subtype: "savings" } },
      { institutionName: "Bank 1", acc: { ...same, type: "investment" } },
    ];
    for (const v of variants) {
      const view = nowWithShared(answerOf(), [owner([{ institutionName: v.institutionName, accounts: [v.acc] }])]);
      const combined = figures(view.columns[2]);
      expect(combined.net.amount, JSON.stringify(v)).toBe(formatCents(CASH + CASH));
      expect(combined.notes).toEqual([]);
    }
  });

  // Mutation: an account with a part missing matched anyway.
  it("S5: an account with no last digits is not matched", () => {
    const mine = account({ accountId: "chk", name: "Everyday", mask: null, currentCents: CASH });
    const view = nowWithShared(answerOf([mine]), [owner([{ institutionName: "Bank 1", accounts: [{ ...same, mask: null }] }])]);
    expect(figures(view.columns[2]).net.amount).toBe(formatCents(CASH + CASH));
  });
});

// ---- the shared side follows the net-worth rules -----------------------------------------------

describe("sharedNetWorth", () => {
  // Mutation: a rule of planNetWorth dropped or changed on the shared side.
  it("S6: gives planNetWorth's answer for the same accounts", () => {
    const sets: Array<ReturnType<typeof sharedAccount>[]> = [
      [sharedAccount(), sharedAccount({ name: "Brokerage", type: "investment", subtype: "brokerage", mask: "3", currentCents: 90_000 })],
      [sharedAccount(), sharedAccount({ name: "Card", type: "credit", subtype: "credit card", mask: "4", currentCents: 12_000 })],
      [sharedAccount({ currentCents: -2_500 }), sharedAccount({ name: "Loan", type: "loan", subtype: "student", mask: "5", currentCents: 400_000 })],
      [sharedAccount({ currency: "EUR" }), sharedAccount({ name: "Other", currency: null, mask: "6" })],
      [sharedAccount({ currentCents: null })],
      [sharedAccount({ name: "Loan", type: "loan", subtype: "student", currentCents: -1 })],
      [sharedAccount(), sharedAccount()],
      [sharedAccount({ type: "other" })],
    ];
    for (const set of sets) {
      const accounts: PlanAccount[] = set.map((a, i) => ({
        accountId: `a${i}`,
        type: a.type,
        name: a.name,
        currentCents: a.currentCents,
        currency: a.currency,
        institutionName: "Bank 2",
        subtype: a.subtype,
        mask: a.mask,
      }));
      const cards = accounts
        .filter((a) => a.type === "credit" && a.currency === "USD")
        .map((a) => ({ accountId: a.accountId, balanceCents: a.currentCents }));
      const own = planNetWorth([ok(2)], accounts, summary({ cards }));
      expect(sharedNetWorth([owner([{ accounts: set }])]), JSON.stringify(set)).toEqual(own);
    }
  });

  // Mutation: a credit balance (money owed to the user) subtracted from what is owed.
  it("S7: a card with a credit balance counts as zero owed, as the engine's own figure does", () => {
    const worth = sharedNetWorth([owner([{ accounts: [sharedAccount({ type: "credit", subtype: "credit card", currentCents: -500 })] }])]);
    expect(worth).toMatchObject({ kind: "total", creditCardsCents: 0, oweCents: 0 });
  });
});

// ---- the right column draws the summary's amounts -----------------------------------

describe("the right column", () => {
  // Mutation: any amount in the column computed here (a sum, a difference)
  // instead of one the summary sent, formatted once.
  it("S8: every amount is one the summary sent, formatted once", () => {
    const s = summary();
    const cycle = nextCycle(answerOf().response, { reason: "nothing_to_do", pick: null });
    if (cycle === null || cycle.kind !== "figure") throw new Error("expected figure");
    const t = s.safeToSpend.totals!;
    const sent = [
      AMOUNT,
      KEEP,
      ...Object.values(t),
    ].map(formatCents);
    const amounts: string[] = [];
    if (cycle.goingOut.kind === "lines") {
      cycle.goingOut.lines.forEach((l) => amounts.push(l.amount));
      amounts.push(cycle.goingOut.total.amount);
    }
    if (cycle.leftOver.kind === "lines") {
      cycle.leftOver.lines.forEach((l) => amounts.push(l.amount));
      amounts.push(cycle.leftOver.result.amount);
    }
    expect(amounts.length).toBeGreaterThan(5);
    for (const a of amounts) expect(sent, a).toContain(a);
    if (cycle.goingOut.kind !== "lines" || cycle.leftOver.kind !== "lines") throw new Error("expected lines");
    expect(cycle.goingOut.total).toMatchObject({ label: KEPT_BACK_TOTAL_LABEL, cents: KEEP, amount: formatCents(KEEP) });
    expect(cycle.leftOver.result).toMatchObject({ cents: AMOUNT, amount: formatCents(AMOUNT) });
    expect(cycle.leftOver.lines.map((l) => l.cents)).toEqual([SPENDABLE, PENDING, KEEP]);
    // The cells' sentences carry no amount: nothing coming in is projected.
    expect(cycle.comingIn).not.toMatch(DOLLARS);
    expect(cycle.title).toBe(`Through ${formatCalendarDay("2026-11-30")}`);
  });

  // Mutation: "until" and "through" swapped.
  it("S9: the title follows the horizon rule", () => {
    const cycle = nextCycle(answerOf([CHECKING], summary({ rule: "next_income_date" })).response, null);
    expect(cycle?.title).toBe(`Until ${formatCalendarDay("2026-11-30")}`);
  });

  // Mutation: the breakdown drawn beside an engine-picked shortfall.
  it("S10: an engine-picked shortfall draws the short line and the move, not the breakdown", () => {
    const pick: ScreenNextAction = { reason: "best", pick: { kind: "cover_bills", amountCents: 12_345 } };
    const cycle = nextCycle(answerOf().response, pick);
    expect(cycle).toMatchObject({
      kind: "figure",
      goingOut: { kind: "line", line: SHORTFALL_NOT_BROKEN_DOWN },
      leftOver: { kind: "line", line: `${formatCents(12_345)} short by ${formatCalendarDay("2026-11-30")}` },
      next: { line: `Add ${formatCents(12_345)} to checking.` },
    });
  });

  // Mutation: a held-back figure drawn as $0, or its frame dropped.
  it("S11: a held-back figure gives the frame and the reason, with no amount", () => {
    const held = summary({ status: "unavailable", reason: "history_incomplete" });
    const cycle = nextCycle(answerOf([CHECKING], held).response, { reason: "best", pick: { kind: "pay_card", amountCents: 500 } });
    expect(cycle).toEqual({
      kind: "held",
      title: "Until your next cycle",
      line: HIDDEN_SAFE_TO_SPEND_ANSWER.history_incomplete,
      next: { line: "A next step shows up once this figure can be worked out.", link: null },
    });
    expect(strings(cycle).join(" ")).not.toMatch(DOLLARS);
    const notShown = nextCycle(answerOf([CHECKING], summary({ showable: false })).response, null);
    expect(notShown?.kind).toBe("held");
  });

  // Mutation: a missing summary drawn as a column of zeros.
  it("S12: no summary gives no column figures", () => {
    expect(planSheet(answerOf([CHECKING], null), "UTC").nextCycle).toBeNull();
  });
});

// ---- empty cells ----------------------------------------------------------------------------

describe("cells with no data", () => {
  // Mutation: a missing ratio or cushion drawn as 0%.
  it("S13: the bottom row says why, never 0", () => {
    for (const g of planGauges(null)) expect(g).toMatchObject({ kind: "line", line: GAUGE_DATA_PROBLEM });
    const gauges = planGauges(insights());
    expect(gauges.map((g) => (g.kind === "figure" ? g.figure : g.line))).toEqual(["20%", "2.5 months", "12%"]);
  });

  // Mutation: an owe side of $0.00 drawn with a bar, or the debts cell dropped.
  it("S14: nothing owed is a sentence in the debts cell", () => {
    const mine = nowMine(planNetWorth([ok(1)], [CHECKING], summary()));
    expect(mine).toMatchObject({ kind: "total", debts: null });
    expect(NOTHING_OWED).not.toMatch(DOLLARS);
  });
});

// ---- the scope choice ----------------------------------------------------------------

describe("the scope choice", () => {
  // Mutation: the choice drawn with nothing shared, or while loading.
  it("S15: no choice while loading or with nothing shared; a sentence when the load failed", () => {
    expect(scopeChoice({ kind: "loading" })).toEqual({ kind: "none" });
    expect(scopeChoice({ kind: "loaded", owners: [] })).toEqual({ kind: "none" });
    expect(scopeChoice({ kind: "loaded", owners: null })).toEqual({ kind: "failed", line: SHARED_LOAD_FAILED });
    expect(scopeChoice({ kind: "loaded", owners: [owner([{}])] })).toEqual({
      kind: "choice",
      label: SCOPE_GROUP_LABEL,
      options: [
        { scope: "mine", label: SCOPE_MINE_LABEL },
        { scope: "with_shared", label: SCOPE_WITH_SHARED_LABEL },
      ],
    });
  });

  // Mutation: the second scope named as a whole household's, or a word
  // claiming an amount is certain or safe.
  it("S16: the second scope's words say what it holds and claim nothing more", () => {
    const view = nowWithShared(answerOf(), [owner([{}])]);
    const scopeWords = [
      SCOPE_GROUP_LABEL,
      SCOPE_MINE_LABEL,
      SCOPE_WITH_SHARED_LABEL,
      SHARED_SCOPE_NOTE,
      OWN_DATA_ONLY,
      ...view.columns.map((c) => c.title),
      ...strings(view).filter((s) => !DOLLARS.test(s)),
    ];
    for (const w of scopeWords) {
      expect(w).not.toMatch(/household|family|everyone|all (of )?your money|safe|perfect|never|guarantee/i);
    }
    expect(SHARED_SCOPE_NOTE).toMatch(/only the accounts shared with you/);
  });

  // Mutation: a sentence of the sheet claims certainty or safety, says the
  // app moves money, or carries an emoji.
  it("S17: no sentence of the sheet claims certainty or safety, or says the app moves money", () => {
    const words = Object.values(sheetModule).filter((v): v is string => typeof v === "string");
    expect(words.length).toBeGreaterThan(20);
    for (const w of words) {
      expect(w).not.toMatch(/\bsafe\b|perfect|never|guarantee/i);
      expect(w).not.toMatch(/\bwe('ll| will)? (move|transfer|pay)\b|\bnoor (moves|transfers|pays)\b/i);
      expect(w).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
