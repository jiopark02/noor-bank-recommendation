import { describe, it, expect, vi, beforeEach } from "vitest";
import { analyzeCashFlow } from "@sungwon0162/cf-engine";
// The engine's own category table. The package does not export it, so it is
// read from the installed files by path, here only.
import { PFC_V2 } from "../../../node_modules/@sungwon0162/cf-engine/dist/pfc.js";
import { parseSummaryInsights, SUMMARY_INSIGHTS_FIELDS, fitsFields } from "../bankSummaryView";
import {
  ENGINE_REASON_FOLD,
  UNNAMED_STREAM_LABEL,
  bankWindow,
  enginePfcPairs,
  foldEngineReason,
  insightsOf,
  mapStream,
  readBankData,
  runCashFlowEngineWithInsights,
  toPackageInput,
  type BankRead,
  type EngineInputDates,
  type PlaidReadCalls,
  type RouteInsights,
} from "../plaidEngineAdapter";

/**
 * The summary's insights: the parser the screens will read them through.
 *
 * Mutations that turn this block red:
 *   - the parser returns the body's insights without checking them against
 *     their field list                                  -> "a wrong shape"
 *   - the parser passes on fields the list does not name -> "only the listed fields"
 *   - the parser accepts a value and a missing reason that are both null,
 *     or both set                                       -> "exactly one of the two"
 */

type Insights = Record<string, any>;

function validInsights(): Insights {
  return {
    monthlyFlow: {
      months: {
        value: [
          {
            month: "2026-10",
            essentialCents: 120000,
            lumpyCents: 0,
            discretionaryCents: 45000,
            debtPaymentsCents: 30000,
          },
        ],
        missing: null,
      },
      average: { value: null, missing: "not_enough_history" },
      regularIncome: { value: { monthlyCents: 500000 }, missing: null },
      irregularIncome: { value: null, missing: "data_problem" },
    },
    emergencyFund: {
      value: { currentCents: 250000, monthsCoveredTimes100: null, monthsMissing: "not_enough_history" },
      missing: null,
    },
    cardInterest: {
      value: [
        {
          accountId: "card-1",
          interestCents: 1234,
          months: ["2026-08", "2026-09", "2026-10"],
          missing: null,
        },
      ],
      missing: null,
    },
    recurringDeposits: {
      value: [{ name: null, frequency: "BIWEEKLY", amountCents: 150000 }],
      missing: null,
    },
    leftOut: {
      value: {
        transfers: { count: 2, cents: 80000 },
        cardPayments: { count: 1, cents: 30000 },
        refundsCents: 1500,
      },
      missing: null,
    },
  };
}

function body(insights: unknown): Record<string, unknown> {
  return { success: true, connections: [], accounts: [], summary: null, insights };
}

describe("parseSummaryInsights", () => {
  it("returns well-formed insights as they are", () => {
    expect(parseSummaryInsights(body(validInsights()))).toEqual(validInsights());
  });

  it("is null when the body carries no insights, or is not an object", () => {
    expect(parseSummaryInsights(body(null))).toBeNull();
    expect(parseSummaryInsights({ success: true })).toBeNull();
    expect(parseSummaryInsights(null)).toBeNull();
    expect(parseSummaryInsights("insights")).toBeNull();
    expect(parseSummaryInsights([validInsights()])).toBeNull();
  });

  it("is null for a wrong shape anywhere in the insights", () => {
    const broken: Array<[string, (i: Insights) => void]> = [
      ["insights not an object", (i) => Object.assign(i, { monthlyFlow: "x" })],
      ["a section missing", (i) => delete i.leftOut],
      ["a section's missing field absent", (i) => delete i.monthlyFlow.average.missing],
      ["an amount as a string", (i) => (i.monthlyFlow.regularIncome.value.monthlyCents = "500000")],
      ["an amount that is not finite", (i) => (i.leftOut.value.refundsCents = Infinity)],
      ["a month row without a field", (i) => delete i.monthlyFlow.months.value[0].lumpyCents],
      ["rows not a list", (i) => (i.monthlyFlow.months.value = { 0: i.monthlyFlow.months.value[0] })],
      ["an engine reason code as missing", (i) => (i.monthlyFlow.average.missing = "insufficient_history")],
      ["an unknown missing reason", (i) => (i.monthlyFlow.irregularIncome.missing = "brand_new")],
      ["an unknown frequency", (i) => (i.recurringDeposits.value[0].frequency = "DAILY")],
      ["a deposit name that is a number", (i) => (i.recurringDeposits.value[0].name = 7)],
      ["a card's months not a list", (i) => (i.cardInterest.value[0].months = "2026-10")],
      ["a transfer count missing", (i) => delete i.leftOut.value.transfers.count],
    ];
    for (const [name, change] of broken) {
      const insights = validInsights();
      change(insights);
      expect(parseSummaryInsights(body(insights)), name).toBeNull();
    }
  });

  it("is null when a value and its missing reason are both null, or both set", () => {
    const broken: Array<[string, (i: Insights) => void]> = [
      ["a section with both null", (i) => (i.monthlyFlow.average.missing = null)],
      ["a section with both set", (i) => (i.leftOut.missing = "data_problem")],
      ["a list section with both set", (i) => (i.recurringDeposits.missing = "not_applicable")],
      [
        "the months covered and their missing reason both null",
        (i) => (i.emergencyFund.value.monthsMissing = null),
      ],
      [
        "the months covered and their missing reason both set",
        (i) => (i.emergencyFund.value.monthsCoveredTimes100 = 150),
      ],
      ["a card's interest and its missing reason both set", (i) => (i.cardInterest.value[0].missing = "not_enough_history")],
      ["a card's interest and its missing reason both null", (i) => (i.cardInterest.value[0].interestCents = null)],
    ];
    for (const [name, change] of broken) {
      const insights = validInsights();
      change(insights);
      expect(parseSummaryInsights(body(insights)), name).toBeNull();
    }
  });

  it("returns only the listed fields", () => {
    const insights = validInsights();
    insights.extra = { anything: 1 };
    insights.monthlyFlow.average.reason = "insufficient_history";
    insights.recurringDeposits.value[0].streamId = "stream-1";
    insights.recurringDeposits.value[0].accountId = "chk-1";
    insights.leftOut.value.excluded = { pending: { count: 1, cents: 1 } };
    const parsed = parseSummaryInsights(body(insights));
    expect(parsed).toEqual(validInsights());
    expect(JSON.stringify(parsed)).not.toMatch(/extra|reason|streamId|chk-1|excluded/);
  });
});

/*
 * The insights the adapter builds from one engine answer, executed with the
 * real package over a fake Plaid client.
 *
 * Mutations that turn this block red:
 *   - a section given a value of 0 where the engine had none   -> "two days of history"
 *   - an unnamed deposit sent under the adapter's default label,
 *     or that label written apart from the constant            -> "no name"
 *   - a row of the reason table changed, or a reason looked up
 *     through an inherited key                                 -> "folds"
 *   - a reason the table does not hold folded without its log
 *     line, or logged in any other shape than its code         -> "folds", "a reason the table does not hold"
 *   - no savings account sent as not applicable while a bank
 *     was not read                                             -> "no savings account"
 *   - a section sent with the value of the banks read, or any
 *     reason but a data problem, while a bank was not read     -> "a savings balance", "a card on a bank",
 *                                                                 "every section is a data problem"
 *   - a deposit's amount sent with its sign, or in a currency
 *     other than US dollars                                    -> "amount"
 *   - the deposits filtered by a rule other than the engine's,
 *     or the category table drifting from the package's        -> "the engine's rule"
 *   - the months a balance covers given a reason the engine did
 *     not give for them                                        -> "months covered"
 *   - no card sent as an empty list, or as not applicable while
 *     a bank was not read                                      -> "no card"
 *   - a card whose interest is not known yet sent as no card   -> "too little history"
 */

const TODAY = "2026-11-11";
const YESTERDAY = "2026-11-10";
const DATES: EngineInputDates = {
  nowIso: "2026-11-11T12:00:00.000Z",
  today: TODAY,
  dateBasis: "user_time_zone",
  timeZone: "UTC",
  readWindow: bankWindow(TODAY, 397),
  period: bankWindow(TODAY, 90),
};
const FRESH = "2026-11-11T10:00:00Z";

type Obj = Record<string, any>;
type Bank = { accounts: Obj[]; transactions?: Obj[]; inflow?: Obj[]; outflow?: Obj[] };

function account(id: string, over: Obj = {}, balances: Obj = {}): Obj {
  return {
    account_id: id,
    name: "Checking",
    official_name: null,
    mask: "1111",
    type: "depository",
    subtype: "checking",
    balances: {
      current: 1000,
      available: 950,
      limit: null,
      iso_currency_code: "USD",
      unofficial_currency_code: null,
      last_updated_datetime: null,
      ...balances,
    },
    ...over,
  };
}

function txn(id: string, accountId: string, amount: number, date: string, pfc: [string, string]): Obj {
  return {
    transaction_id: id,
    account_id: accountId,
    amount,
    iso_currency_code: "USD",
    date,
    pending: false,
    name: id,
    merchant_name: null,
    logo_url: null,
    category: [],
    personal_finance_category: { primary: pfc[0], detailed: pfc[1], version: "v2" },
  };
}

/** Two days of history on one account: a paycheck and a grocery run. */
function twoDays(accountId: string): Obj[] {
  return [
    txn(`pay-${accountId}`, accountId, -2500, TODAY, ["INCOME", "INCOME_SALARY"]),
    txn(`food-${accountId}`, accountId, 40, YESTERDAY, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]),
  ];
}

function deposit(id: string, accountId: string, amount: number, over: Obj = {}): Obj {
  return {
    stream_id: id,
    account_id: accountId,
    description: `Payroll ${id}`,
    merchant_name: `Employer ${id}`,
    last_date: "2026-10-28",
    predicted_next_date: "2026-11-28",
    frequency: "MONTHLY",
    transaction_ids: [],
    average_amount: { amount, iso_currency_code: "USD", unofficial_currency_code: null },
    last_amount: { amount, iso_currency_code: "USD", unofficial_currency_code: null },
    is_active: true,
    status: "MATURE",
    personal_finance_category: { primary: "INCOME", detailed: "INCOME_SALARY" },
    ...over,
  };
}

function fakePlaid(banks: Bank[]): PlaidReadCalls {
  const of = (token: string) => banks[Number(token.slice("TOKEN_".length))];
  return {
    itemGet: async () =>
      ({
        data: { item: {}, status: { transactions: { last_successful_update: FRESH } }, request_id: "r" },
      }) as never,
    accountsGet: async (req) =>
      ({ data: { accounts: of(req.access_token).accounts, item: {}, request_id: "r" } }) as never,
    transactionsGet: async (req) => {
      const list = of(req.access_token).transactions ?? [];
      return {
        data: { accounts: [], transactions: list, total_transactions: list.length, item: {}, request_id: "r" },
      } as never;
    },
    transactionsRecurringGet: async (req) =>
      ({
        data: {
          outflow_streams: of(req.access_token).outflow ?? [],
          inflow_streams: of(req.access_token).inflow ?? [],
          updated_datetime: FRESH,
          request_id: "r",
        },
      }) as never,
  };
}

async function readOf(banks: Bank[]): Promise<BankRead> {
  return readBankData(
    "user-1",
    banks.map((_, i) => ({ access_token: `CIPHER_${i}`, item_id: `item-${i}`, institution_name: "Bank" })),
    { accounts: true, transactions: true, recurring: true },
    DATES.readWindow,
    { plaid: fakePlaid(banks), decrypt: (s) => s.replace("CIPHER_", "TOKEN_") }
  );
}

/**
 * As readOf, but the accounts call of bank `failAt` fails, so nothing of that
 * bank is read: the read the adapter builds for a bank it could not read.
 */
async function readWithFailure(banks: Bank[], failAt: number): Promise<BankRead> {
  const plaid = fakePlaid(banks);
  const accountsGet = plaid.accountsGet;
  plaid.accountsGet = async (req, ...rest) => {
    if (req.access_token === `TOKEN_${failAt}`) throw new Error("accounts read failed");
    return accountsGet(req, ...rest);
  };
  return readBankData(
    "user-1",
    banks.map((_, i) => ({ access_token: `CIPHER_${i}`, item_id: `item-${i}`, institution_name: "Bank" })),
    { accounts: true, transactions: true, recurring: true },
    DATES.readWindow,
    { plaid, decrypt: (s) => s.replace("CIPHER_", "TOKEN_") }
  );
}

/** A second bank with one checking account of its own, and no history. */
function otherBank(): Bank {
  return { accounts: [account("chk-2", { mask: "2222" })] };
}

function sections(i: RouteInsights): Array<{ value: unknown; missing: unknown }> {
  return [
    i.monthlyFlow.months,
    i.monthlyFlow.average,
    i.monthlyFlow.regularIncome,
    i.monthlyFlow.irregularIncome,
    i.emergencyFund,
    i.cardInterest,
    i.recurringDeposits,
    i.leftOut,
  ];
}

const EMPTY_READ: BankRead = {
  connections: [],
  engineConnections: [],
  accounts: [],
  transactions: [],
  streams: [],
  incomeStreams: [],
};

describe("insights built from the engine's answer", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("with two days of history the monthly rows are not enough history, and every section has exactly one of value and missing", async () => {
    const read = await readOf([{ accounts: [account("chk")], transactions: twoDays("chk") }]);
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights).not.toBeNull();
    expect(insights!.monthlyFlow.months).toEqual({ value: null, missing: "not_enough_history" });
    expect(insights!.monthlyFlow.average).toEqual({ value: null, missing: "not_enough_history" });
    expect(insights!.monthlyFlow.irregularIncome).toEqual({ value: null, missing: "not_enough_history" });
    for (const s of sections(insights!)) {
      expect((s.value === null) !== (s.missing === null), JSON.stringify(s)).toBe(true);
    }
    const fund = insights!.emergencyFund.value;
    if (fund !== null) {
      expect((fund.monthsCoveredTimes100 === null) !== (fund.monthsMissing === null)).toBe(true);
    }
    for (const card of insights!.cardInterest.value ?? []) {
      expect((card.interestCents === null) !== (card.missing === null)).toBe(true);
    }
    expect(fitsFields(SUMMARY_INSIGHTS_FIELDS, insights)).toBe(true);
  });

  it("a deposit with no name is sent with a null name, never the label for an unnamed charge", async () => {
    const read = await readOf([
      {
        accounts: [account("chk")],
        transactions: twoDays("chk"),
        inflow: [deposit("s1", "chk", -2500, { merchant_name: null, description: null })],
      },
    ]);
    // The adapter gave the stream its default label, which is the constant
    // the insights compare against.
    expect(read.incomeStreams.map((s) => s.label)).toEqual([UNNAMED_STREAM_LABEL]);
    expect(
      mapStream(deposit("s2", "chk", -1, { merchant_name: "", description: "" }) as never, new Map()).label
    ).toBe(UNNAMED_STREAM_LABEL);
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights!.recurringDeposits).toEqual({
      value: [{ name: null, frequency: "MONTHLY", amountCents: 250000 }],
      missing: null,
    });
    expect(JSON.stringify(insights)).not.toContain(UNNAMED_STREAM_LABEL);
  });

  it("a named deposit keeps the name Plaid gave it, and no stream or account id", async () => {
    const read = await readOf([
      { accounts: [account("chk")], transactions: twoDays("chk"), inflow: [deposit("s1", "chk", -2500)] },
    ]);
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights!.recurringDeposits.value).toEqual([
      { name: "Employer s1", frequency: "MONTHLY", amountCents: 250000 },
    ]);
    expect(Object.keys(insights!.recurringDeposits.value![0]).sort()).toEqual([
      "amountCents",
      "frequency",
      "name",
    ]);
    expect(JSON.stringify(insights!.recurringDeposits)).not.toMatch(/streamId|accountId|chk/);
  });

  it("no recurring deposit is not applicable; a recurring read that failed is a data problem", async () => {
    const none = await readOf([{ accounts: [account("chk")], transactions: twoDays("chk") }]);
    expect(runCashFlowEngineWithInsights(none, DATES).insights!.recurringDeposits).toEqual({
      value: null,
      missing: "not_applicable",
    });
    const failed: BankRead = {
      ...none,
      engineConnections: none.engineConnections.map((c) => ({ ...c, recurringRead: "failed" as const })),
      incomeStreams: [],
      streams: [],
    };
    expect(runCashFlowEngineWithInsights(failed, DATES).insights!.recurringDeposits).toEqual({
      value: null,
      missing: "data_problem",
    });
  });

  it("no card is not applicable when every bank was read, and a data problem when one was not", async () => {
    const read = await readOf([{ accounts: [account("chk")], transactions: twoDays("chk") }]);
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Obj;
    expect(answer.adviceInputs.cardInterest).toEqual([]);
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights!.cardInterest).toEqual({ value: null, missing: "not_applicable" });
    // The screens' parser takes the section in that shape.
    expect(parseSummaryInsights(body(JSON.parse(JSON.stringify(insights))))!.cardInterest).toEqual({
      value: null,
      missing: "not_applicable",
    });

    // A bank that was not read may hold a card.
    const partly: BankRead = {
      ...read,
      connections: [...read.connections, { itemId: "item-9", institutionName: "Bank", status: "failed" }],
    };
    expect(runCashFlowEngineWithInsights(partly, DATES).insights!.cardInterest).toEqual({
      value: null,
      missing: "data_problem",
    });
  });

  it("a card with too little history is listed with its interest not known yet, not as no card", async () => {
    const read = await readOf([
      {
        accounts: [
          account("chk"),
          account("card", { name: "Card", mask: "9999", type: "credit", subtype: "credit card" }, { available: null, limit: 2000 }),
        ],
        transactions: twoDays("chk"),
      },
    ]);
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Obj;
    expect(answer.adviceInputs.cardInterest[0].reason).toBe("card_interest_history_short");
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights!.cardInterest.missing).toBeNull();
    expect(insights!.cardInterest.value).toEqual([
      {
        accountId: "card",
        interestCents: null,
        missing: "not_enough_history",
        months: answer.adviceInputs.cardInterest[0].months,
      },
    ]);
  });

  it("a deposit's amount is positive, the average before the last, and null outside US dollars", async () => {
    const usd = (amount: number | null) => ({ amount, iso_currency_code: "USD", unofficial_currency_code: null });
    const cad = (amount: number) => ({ amount, iso_currency_code: "CAD", unofficial_currency_code: null });
    const read = await readOf([
      {
        accounts: [account("chk")],
        transactions: twoDays("chk"),
        inflow: [
          deposit("a", "chk", -2500, { average_amount: usd(-2500), last_amount: usd(-2400) }),
          deposit("b", "chk", -75, { average_amount: null, last_amount: usd(-75) }),
          deposit("c", "chk", -100, { average_amount: cad(-100), last_amount: cad(-100) }),
          deposit("d", "chk", -100, { average_amount: usd(null), last_amount: usd(null) }),
        ],
      },
    ]);
    const { insights } = runCashFlowEngineWithInsights(read, DATES);
    expect(insights!.recurringDeposits.value!.map((d) => d.amountCents)).toEqual([250000, 7500, null, null]);
  });

  // The engine counts a deposit toward its regular income only when it is
  // mature, active and of a known frequency, and leaves it out for a known
  // category under another primary than INCOME, or a known account that is
  // not depository. The engine says whether it counted the one deposit given
  // through its regular income; the insights must list exactly those.
  it("lists exactly the deposits the engine's rule counts as income", async () => {
    const SALARY = { primary: "INCOME", detailed: "INCOME_SALARY" };
    const banks = (pfc: Obj | null, accountId: string, over: Obj = {}): Bank[] => [
      {
        accounts: [
          account("chk"),
          account("card", { name: "Card", mask: "9999", type: "credit", subtype: "credit card" }, { available: null, limit: 2000 }),
          account("inv", { name: "Invest", mask: "3333", type: "investment", subtype: "brokerage" }),
        ],
        transactions: twoDays("chk"),
        inflow: [deposit("s1", accountId, -2500, { personal_finance_category: pfc, ...over })],
      },
    ];
    const cases: Array<[string, Bank[], boolean]> = [
      ["salary on checking", banks({ primary: "INCOME", detailed: "INCOME_SALARY" }, "chk"), true],
      ["a detailed category the table does not hold", banks({ primary: "INCOME", detailed: "INCOME_WAGES" }, "chk"), true],
      ["a transfer in", banks({ primary: "TRANSFER_IN", detailed: "TRANSFER_IN_DEPOSIT" }, "chk"), false],
      ["an unknown detailed category under another primary", banks({ primary: "TRANSFER_IN", detailed: "TRANSFER_IN_BRAND_NEW" }, "chk"), true],
      ["a detailed category named like an inherited key", banks({ primary: "TRANSFER_IN", detailed: "constructor" }, "chk"), true],
      ["the primary says income, the table says transfer", banks({ primary: "INCOME", detailed: "TRANSFER_IN_DEPOSIT" }, "chk"), false],
      ["no category", banks(null, "chk"), true],
      ["only the detailed category", banks({ primary: null, detailed: "TRANSFER_IN_DEPOSIT" }, "chk"), true],
      ["on a card", banks({ primary: "INCOME", detailed: "INCOME_SALARY" }, "card"), false],
      ["on an investment account", banks({ primary: "INCOME", detailed: "INCOME_SALARY" }, "inv"), false],
      ["on an account the engine was not given", banks({ primary: "INCOME", detailed: "INCOME_SALARY" }, "ghost"), true],
      [
        "on the copy of an account the engine left out",
        [
          { accounts: [account("chk-a")], transactions: twoDays("chk-a") },
          { accounts: [account("chk-b")], inflow: [deposit("s1", "chk-b", -2500)] },
        ],
        false,
      ],
      ["an early detection", banks(SALARY, "chk", { status: "EARLY_DETECTION" }), false],
      ["a status of unknown", banks(SALARY, "chk", { status: "UNKNOWN" }), false],
      ["a status Plaid does not list", banks(SALARY, "chk", { status: "BRAND_NEW" }), false],
      ["tombstoned", banks(SALARY, "chk", { status: "TOMBSTONED" }), false],
      ["an active one of unknown frequency", banks(SALARY, "chk", { frequency: "UNKNOWN" }), false],
      ["a frequency Plaid does not list", banks(SALARY, "chk", { frequency: "DAILY" }), false],
      ["not active", banks(SALARY, "chk", { is_active: false }), false],
      ["mature, active and biweekly", banks(SALARY, "chk", { frequency: "BIWEEKLY" }), true],
    ];
    for (const [name, script, counted] of cases) {
      const read = await readOf(script);
      const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Obj;
      const engineCounted = answer.incomeMonthlyRegular.status === "available";
      const listed = (runCashFlowEngineWithInsights(read, DATES).insights!.recurringDeposits.value ?? []).length === 1;
      expect(engineCounted, `${name}: engine`).toBe(counted);
      expect(listed, `${name}: insights`).toBe(engineCounted);
    }
  });

  it("the category table is the installed engine's, entry for entry", () => {
    expect(enginePfcPairs()).toEqual(PFC_V2);
  });

  it("folds each engine reason as the table says, and anything else into data_problem with one fixed log line", () => {
    const warn = console.warn as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };
    const expected: Record<string, string> = {
      insufficient_history: "not_enough_history",
      card_interest_history_short: "not_enough_history",
      history_incomplete: "data_problem",
      income_streams_unavailable: "data_problem",
      income_amount_unknown: "data_problem",
      null_balance: "data_problem",
      non_usd_account: "data_problem",
      no_regular_income_stream: "not_applicable",
      no_income: "not_applicable",
      no_essential_spending: "not_applicable",
      no_savings_account: "not_applicable",
    };
    warn.mockClear();
    for (const reason of Object.keys(expected)) {
      expect(foldEngineReason(reason), reason).toBe(expected[reason]);
    }
    for (const reason of Object.keys(ENGINE_REASON_FOLD)) {
      if (Object.prototype.hasOwnProperty.call(expected, reason)) continue;
      expect(foldEngineReason(reason), reason).toBe("data_problem");
    }
    // A reason the table holds is not logged.
    expect(warn.mock.calls).toEqual([]);
    const odd: Array<[unknown, string]> = [
      ["brand_new_reason", "brand_new_reason"],
      ["constructor", "constructor"],
      ["__proto__", "__proto__"],
      ["x".repeat(64), "x".repeat(64)],
      ["x".repeat(65), "other"],
      ["toString", "other"],
      ["Brand_New", "other"],
      ["brand new", "other"],
      ["brand-new", "other"],
      ["reason_150000", "other"],
      ["", "other"],
      [42, "other"],
      [null, "other"],
      [undefined, "other"],
      [{}, "other"],
    ];
    for (const [reason, code] of odd) {
      warn.mockClear();
      expect(foldEngineReason(reason), String(reason)).toBe("data_problem");
      expect(warn.mock.calls, String(reason)).toEqual([[`[finance-engine] reason=${code} unfolded`]]);
    }
  });

  it("a section the engine gives a reason the table does not hold is a data problem, logged once by its code", () => {
    const warn = console.warn as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };
    warn.mockClear();
    const insights = insightsOf(
      {
        dataIssues: [],
        monthlyFinances: { status: "unavailable", reason: "brand_new_reason", dataIssues: [] },
      },
      EMPTY_READ
    )!;
    expect(insights.monthlyFlow.average).toEqual({ value: null, missing: "data_problem" });
    const reasonLines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.indexOf("reason=") >= 0);
    expect(reasonLines).toEqual(["[finance-engine] reason=brand_new_reason unfolded"]);
    // The section is read, not unreadable: no section line names it.
    expect(warn.mock.calls.map((c) => String(c[0]))).not.toContain(
      "[finance-engine] insight=monthlyFlow.average unreadable"
    );
  });

  it("no savings account is not applicable when every bank was read, and a data problem when one was not", async () => {
    const read = await readOf([{ accounts: [account("chk")], transactions: twoDays("chk") }]);
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Obj;
    expect(answer.emergencyFund.dataIssues.map((d: Obj) => d.reason)).toContain("no_savings_account");
    expect(runCashFlowEngineWithInsights(read, DATES).insights!.emergencyFund).toEqual({
      value: null,
      missing: "not_applicable",
    });

    // A bank that was not read may hold a savings account. The read is the
    // one the adapter builds when that bank's accounts call fails.
    const partly = await readWithFailure([{ accounts: [account("chk")], transactions: twoDays("chk") }, otherBank()], 1);
    expect(partly.connections.map((c) => c.status)).toEqual(["ok", "failed"]);
    const partlyAnswer = analyzeCashFlow(toPackageInput(partly, DATES), {}) as unknown as Obj;
    expect(partlyAnswer.emergencyFund.dataIssues.map((d: Obj) => d.reason)).toContain("no_savings_account");
    expect(runCashFlowEngineWithInsights(partly, DATES).insights!.emergencyFund).toEqual({
      value: null,
      missing: "data_problem",
    });

    // The same when the engine gives the reason as the indicator's own.
    const unavailable = {
      dataIssues: [],
      emergencyFund: { status: "unavailable", reason: "no_savings_account", dataIssues: [] },
    };
    expect(insightsOf(unavailable, EMPTY_READ)!.emergencyFund).toEqual({ value: null, missing: "not_applicable" });
    expect(
      insightsOf(unavailable, {
        ...EMPTY_READ,
        connections: [{ itemId: "item-9", institutionName: "Bank", status: "login_required" }],
      })!.emergencyFund
    ).toEqual({ value: null, missing: "data_problem" });
  });

  it("a savings balance on a bank that was read is a data problem while another bank was not read, and a value when every bank was read", async () => {
    const withSavings: Bank = {
      accounts: [
        account("chk"),
        account("sav", { name: "Savings", mask: "3333", subtype: "savings" }, { current: 3000, available: 3000 }),
      ],
      transactions: twoDays("chk"),
    };
    const whole = await readOf([withSavings, otherBank()]);
    expect(whole.connections.map((c) => c.status)).toEqual(["ok", "ok"]);
    const fund = runCashFlowEngineWithInsights(whole, DATES).insights!.emergencyFund;
    expect(fund.missing).toBeNull();
    expect(fund.value!.currentCents).toBe(300000);

    const partly = await readWithFailure([withSavings, otherBank()], 1);
    expect(partly.connections.map((c) => c.status)).toEqual(["ok", "failed"]);
    // The engine has a balance here, of the bank that was read only.
    const answer = analyzeCashFlow(toPackageInput(partly, DATES), {}) as unknown as Obj;
    expect(answer.emergencyFund.status).toBe("available");
    expect(answer.emergencyFund.value.currentCents).toBe(300000);
    expect(runCashFlowEngineWithInsights(partly, DATES).insights!.emergencyFund).toEqual({
      value: null,
      missing: "data_problem",
    });
  });

  it("a card on a bank that was read is a data problem while another bank was not read, and listed when every bank was read", async () => {
    const withCard: Bank = {
      accounts: [
        account("chk"),
        account("card", { name: "Card", mask: "9999", type: "credit", subtype: "credit card" }, { available: null, limit: 2000 }),
      ],
      transactions: twoDays("chk"),
    };
    const whole = await readOf([withCard, otherBank()]);
    expect(whole.connections.map((c) => c.status)).toEqual(["ok", "ok"]);
    const cards = runCashFlowEngineWithInsights(whole, DATES).insights!.cardInterest;
    expect(cards.missing).toBeNull();
    expect(cards.value!.map((c) => c.accountId)).toEqual(["card"]);

    const partly = await readWithFailure([withCard, otherBank()], 1);
    expect(partly.connections.map((c) => c.status)).toEqual(["ok", "failed"]);
    // The engine lists the card of the bank that was read.
    const answer = analyzeCashFlow(toPackageInput(partly, DATES), {}) as unknown as Obj;
    expect(answer.adviceInputs.cardInterest.map((c: Obj) => c.accountId)).toEqual(["card"]);
    expect(runCashFlowEngineWithInsights(partly, DATES).insights!.cardInterest).toEqual({
      value: null,
      missing: "data_problem",
    });
  });

  it("while a bank was not read every section is a data problem, though the banks read give some a value", async () => {
    const first: Bank = {
      accounts: [account("chk")],
      transactions: twoDays("chk"),
      inflow: [deposit("s1", "chk", -2500)],
    };
    const whole = runCashFlowEngineWithInsights(await readOf([first, otherBank()]), DATES).insights!;
    // With every bank read, the banks give these sections a value.
    expect(whole.leftOut.missing).toBeNull();
    expect(whole.recurringDeposits.missing).toBeNull();

    const partly = await readWithFailure([first, otherBank()], 1);
    const { summary, insights } = runCashFlowEngineWithInsights(partly, DATES);
    for (const s of sections(insights!)) {
      expect(s, JSON.stringify(s)).toEqual({ value: null, missing: "data_problem" });
    }
    expect(fitsFields(SUMMARY_INSIGHTS_FIELDS, insights)).toBe(true);
    // The summary holds its cash total back on the same read.
    expect(summary.cashBalanceCents).toBeNull();
  });

  it("the months a savings balance covers take their reason from the engine's reasons for them only", () => {
    const fundWith = (issues: Obj[]) =>
      insightsOf(
        {
          dataIssues: [],
          emergencyFund: {
            status: "available",
            value: { currentCents: 5000, monthsTimes100: null, targetPercent: null },
            assumptions: [],
            dataIssues: issues,
          },
        },
        EMPTY_READ
      )!.emergencyFund;
    const months = (missing: string) => ({
      value: { currentCents: 5000, monthsCoveredTimes100: null, monthsMissing: missing },
      missing: null,
    });
    expect(fundWith([{ reason: "insufficient_history" }, { reason: "no_target" }])).toEqual(months("not_enough_history"));
    expect(fundWith([{ reason: "no_essential_spending" }, { reason: "no_target" }])).toEqual(months("not_applicable"));
    expect(fundWith([{ reason: "history_incomplete" }])).toEqual(months("data_problem"));
    // The target is not part of the insights; its reason says nothing about the months.
    expect(fundWith([{ reason: "no_target" }])).toEqual(months("data_problem"));
    // No savings account: not a balance of 0.
    expect(fundWith([{ reason: "no_savings_account" }, { reason: "no_target" }])).toEqual({
      value: null,
      missing: "not_applicable",
    });
  });
});
