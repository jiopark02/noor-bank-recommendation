/**
 * The fields the finance engine is given beside the figures: each account's
 * institution id and last digits, and the list of pending moves. And what it is
 * told of a connection that holds loans and investments only.
 *
 * The adapter and the installed engine run for real over a scripted Plaid
 * client.
 *
 * Mutations and the test each one turns red:
 *   the institution id left out of the engine's input     -> "the id of its own row",
 *                                                            "the same bank connected twice"
 *   the ids matched to the accounts of another row        -> "the id of its own row"
 *   a blank id handed on as it is                         -> "a blank id"
 *   a blank mask handed on as it is, or a mask reshaped   -> "the last digits"
 *   pendingMoves left out                                 -> "pending moves"
 *   the connection key given as the institution id        -> "the same bank connected twice"
 *   the id put on the accounts the screens are built from -> "stays out of the screens"
 *   an id, a digit or a name written to the log           -> "the log line"
 *   on a connection of loans and investments only:
 *     its history word handed on                          -> "no word on its history"
 *     its first date handed on, or set again later        -> "no word on its history",
 *                                                            "the figures of the other bank"
 *     the unsupported recurring read left as failed       -> "is empty when Plaid"
 *     every failure of the recurring read taken as empty  -> "any other failure"
 *   one loan enough to count as such a connection         -> "with a cash account or a card"
 *   an unknown account type, or no account, counted so    -> "of another type, or with no account"
 *   the same code taken as empty beside a cash account    -> "with a cash account or a card"
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeCashFlow } from "@sungwon0162/cf-engine";
import {
  bankWindow,
  collapsedAccountIds,
  readBankData,
  runCashFlowEngineWithInsights,
  summaryConnections,
  toDisplayAccount,
  toPackageInput,
  type BankRead,
  type BankReadOptions,
  type BankReadRequest,
  type EngineInputDates,
  type PlaidReadCalls,
  type StoredConnectionRow,
} from "../plaidEngineAdapter";

type Obj = Record<string, any>;

const TODAY = "2026-11-11";
const DATES: EngineInputDates = {
  nowIso: "2026-11-11T12:00:00.000Z",
  today: TODAY,
  dateBasis: "utc",
  timeZone: null,
  readWindow: bankWindow(TODAY, 397),
  period: bankWindow(TODAY, 90),
};
const FULL: BankReadRequest = { accounts: true, transactions: true, recurring: true };

type Bank = {
  accounts: Obj[];
  /** The code /accounts/get fails with. */
  accountsFail?: string;
  transactions?: Obj[];
  outflow?: Obj[];
  inflow?: Obj[];
  /** What /transactions/recurring/get throws. */
  recurringFail?: Error;
  /** The status word of /transactions/sync. */
  sync?: string;
};

function plaidError(code: string): Error {
  return Object.assign(new Error("Request failed with status code 400"), {
    isAxiosError: true,
    response: { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } },
  });
}

function account(id: string, over: Obj = {}): Obj {
  return {
    account_id: id,
    name: "Everyday",
    official_name: null,
    mask: "4321",
    type: "depository",
    subtype: "checking",
    balances: { current: 1000, available: 950, limit: null, iso_currency_code: "USD" },
    ...over,
  };
}

function fakePlaid(banks: Bank[]): PlaidReadCalls {
  const of = (request: Obj): Bank => banks[Number(request.access_token)];
  return {
    itemGet: async () => ({
      data: { item: {}, status: { transactions: { last_successful_update: "2026-11-11T10:00:00Z" } } },
    }),
    accountsGet: async (request: Obj) => {
      const bank = of(request);
      if (bank.accountsFail) throw plaidError(bank.accountsFail);
      return { data: { accounts: bank.accounts } };
    },
    transactionsGet: async (request: Obj) => {
      const transactions = of(request).transactions ?? [];
      return { data: { transactions, total_transactions: transactions.length } };
    },
    transactionsRecurringGet: async (request: Obj) => {
      const bank = of(request);
      if (bank.recurringFail) throw bank.recurringFail;
      return { data: { outflow_streams: bank.outflow ?? [], inflow_streams: bank.inflow ?? [] } };
    },
    transactionsSync: async (request: Obj) => ({
      data: { transactions_update_status: of(request).sync },
    }),
  } as unknown as PlaidReadCalls;
}

function read(
  banks: Bank[],
  rows: Array<Partial<StoredConnectionRow>> = [],
  want: BankReadRequest = FULL,
  opts?: BankReadOptions
): Promise<BankRead> {
  return readBankData(
    "user-a",
    banks.map((_, i) => ({
      access_token: String(i),
      item_id: `item-${i}`,
      institution_name: "First Bank",
      ...rows[i],
    })),
    want,
    DATES.readWindow,
    { plaid: fakePlaid(banks), decrypt: (stored) => stored },
    opts
  );
}

function logLines(start: string): string[] {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    for (const call of vi.mocked(console[method]).mock.calls) lines.push(call.map(String).join(" "));
  }
  return lines.filter((l) => l.startsWith(start));
}

beforeEach(() => {
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the institution id", () => {
  it("every account carries the id of its own row", async () => {
    const got = await read(
      [
        { accounts: [], accountsFail: "ITEM_LOGIN_REQUIRED" },
        { accounts: [account("b-1"), account("b-2", { subtype: "savings" })] },
        { accounts: [account("c-1", { type: "loan", subtype: "auto" })] },
      ],
      [{ institution_id: "ins_a" }, { institution_id: "ins_b" }, { institution_id: "ins_c" }]
    );
    expect(toPackageInput(got, DATES).accounts.map((a) => [a.accountId, a.institutionId])).toEqual([
      ["b-1", "ins_b"],
      ["b-2", "ins_b"],
      ["c-1", "ins_c"],
    ]);
  });

  it("a blank id, or a row without one, is null", async () => {
    const got = await read(
      [{ accounts: [account("a")] }, { accounts: [account("b")] }, { accounts: [account("c")] }, { accounts: [account("d")] }],
      [{ institution_id: "" }, { institution_id: "  " }, { institution_id: null }, {}]
    );
    const accounts = toPackageInput(got, DATES).accounts;
    expect(accounts).toHaveLength(4);
    for (const a of accounts) expect(a).toHaveProperty("institutionId", null);
  });

  it("stays out of the screens' accounts and connections", async () => {
    const got = await read([{ accounts: [account("a")] }], [{ institution_id: "ins_a" }]);
    expect(toPackageInput(got, DATES).accounts[0].institutionId).toBe("ins_a");
    const shown = [got.accounts, got.accounts.map(toDisplayAccount), summaryConnections(got)];
    expect(JSON.stringify(shown)).not.toMatch(/ins_a|institutionId/);
  });
});

describe("the last digits", () => {
  it("are given as the bank sent them, and a blank or missing mask is null", async () => {
    const masks = ["4321", "0007", " 12", "", "  ", null, undefined];
    const got = await read([{ accounts: masks.map((mask, i) => account(`a${i}`, { mask })) }]);
    expect(toPackageInput(got, DATES).accounts.map((a) => a.mask)).toEqual([
      "4321",
      "0007",
      " 12",
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("pending moves", () => {
  it("are an empty list, which the engine takes as no list at all", async () => {
    const input = toPackageInput(await read([{ accounts: [account("a")] }]), DATES);
    expect(input.pendingMoves).toEqual([]);
    const { pendingMoves: _left, ...without } = input;
    const answer = (given: typeof input): Obj => {
      const { inputHash: _hash, ...rest } = analyzeCashFlow(given, {}) as unknown as Obj;
      return rest;
    };
    expect(answer(input)).toEqual(answer(without));
  });
});

describe("the same bank connected twice", () => {
  const rows = [{ institution_id: "ins_a" }, { institution_id: "ins_a" }];
  // Both copies must carry a value: one that is null or missing fails the
  // test, and is taken neither as agreeing nor as differing.
  const matching = (input: ReturnType<typeof toPackageInput>, field: string) => {
    const values = input.accounts.map((a) => a[field]);
    expect(values, field).toEqual([expect.any(String), expect.any(String)]);
    return values[0] === values[1];
  };

  it("gives both copies the same id, digits and duplicate key, and the engine counts one", async () => {
    const got = await read([{ accounts: [account("a")] }, { accounts: [account("b")] }], rows);
    const input = toPackageInput(got, DATES);
    for (const field of ["institutionId", "mask", "duplicateKey"]) {
      expect(matching(input, field), field).toBe(true);
    }
    expect(input.accounts[0].connectionKey).not.toBe(input.accounts[1].connectionKey);
    expect(collapsedAccountIds(analyzeCashFlow(input, {}))?.size).toBe(1);
  });

  // The installed engine pairs copies by the duplicate key alone, which holds
  // the account's name. This records what it does with a renamed copy; it is
  // expected to change with an engine that pairs by the id and the digits.
  it("with one copy renamed: the id and the digits still agree, and the engine counts both", async () => {
    const got = await read(
      [{ accounts: [account("a")] }, { accounts: [account("b", { name: "Bills" })] }],
      rows
    );
    const input = toPackageInput(got, DATES);
    expect(matching(input, "institutionId")).toBe(true);
    expect(matching(input, "mask")).toBe(true);
    expect(matching(input, "duplicateKey")).toBe(false);
    expect(collapsedAccountIds(analyzeCashFlow(input, {}))?.size).toBe(0);
  });
});

describe("the log line", () => {
  it("counts the blanks of each connection and holds no value", async () => {
    await read(
      [
        { accounts: [account("acct-a"), account("acct-b", { mask: null }), account("acct-c", { mask: "" })] },
        { accounts: [account("acct-d")] },
        { accounts: [], accountsFail: "ITEM_LOGIN_REQUIRED" },
      ],
      [{ institution_id: "ins_a" }, { institution_id: " " }, { institution_id: "ins_c" }]
    );
    expect(logLines("[bank-fields]")).toEqual([
      "[bank-fields] idx=0 accounts=3 institution_id_blank=0 mask_blank=2",
      "[bank-fields] idx=1 accounts=1 institution_id_blank=1 mask_blank=0",
      "[bank-fields] idx=2 accounts=0 institution_id_blank=0 mask_blank=0",
    ]);
    expect(logLines("").join("\n")).not.toMatch(/ins_|4321|Everyday|First Bank|acct-/);
  });

  it("is not written for a read that gives the engine nothing", async () => {
    await read(
      [{ accounts: [account("a")] }],
      [],
      { accounts: true, transactions: false, recurring: false },
      { itemStatus: false, logOrigin: "chat" }
    );
    expect(logLines("[bank-read]")).toHaveLength(1);
    expect(logLines("[bank-fields]")).toEqual([]);
  });
});

// ---- a connection of loans and investments only ---------------------------------

const NOT_SUPPORTED = "PRODUCTS_NOT_SUPPORTED";
const loan = (id: string, over: Obj = {}) =>
  account(id, { name: "Car loan", type: "loan", subtype: "auto", ...over });

function txn(id: string, accountId: string, amount: number, date: string, pfc: [string, string]): Obj {
  return {
    transaction_id: id,
    account_id: accountId,
    amount,
    iso_currency_code: "USD",
    date,
    pending: false,
    name: id,
    category: [],
    personal_finance_category: { primary: pfc[0], detailed: pfc[1], version: "v2" },
  };
}

function stream(id: string, accountId: string, amount: number, over: Obj): Obj {
  const money = { amount, iso_currency_code: "USD" };
  return {
    stream_id: id,
    account_id: accountId,
    description: id,
    last_date: "2026-10-20",
    predicted_next_date: "2026-11-20",
    frequency: "MONTHLY",
    transaction_ids: [],
    average_amount: money,
    last_amount: money,
    is_active: true,
    status: "MATURE",
    category: [],
    ...over,
  };
}

const daysBefore = (d: number) => new Date(Date.UTC(2026, 10, 11) - d * 86400000).toISOString().slice(0, 10);

/** Thirteen months of pay and groceries: the engine has every figure to give. */
function checkingBank(): Bank {
  const transactions: Obj[] = [];
  for (let d = 0; d <= 396; d += 6) {
    transactions.push(txn(`food-${d}`, "chk", 60 + d, daysBefore(d), ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]));
  }
  for (let d = 0; d <= 396; d += 14) {
    transactions.push(txn(`pay-${d}`, "chk", -1500, daysBefore(d), ["INCOME", "INCOME_SALARY"]));
  }
  return {
    accounts: [account("chk", { balances: { current: 6000, available: 5900, limit: null, iso_currency_code: "USD" } })],
    transactions,
    outflow: [
      stream("tv", "chk", 15.49, {
        personal_finance_category: { primary: "ENTERTAINMENT", detailed: "ENTERTAINMENT_TV_AND_MOVIES" },
      }),
    ],
    inflow: [
      stream("salary", "chk", -1500, {
        frequency: "BIWEEKLY",
        transaction_ids: ["pay-14", "pay-28"],
        personal_finance_category: { primary: "INCOME", detailed: "INCOME_SALARY" },
      }),
    ],
    sync: "HISTORICAL_UPDATE_COMPLETE",
  };
}

/** A bank whose data would hold the figures back, or shorten them, if it counted. */
function holdingBack(accounts: Obj[], over: Partial<Bank> = {}): Bank {
  return {
    accounts,
    transactions: accounts.length === 0 ? [] : [txn("one", accounts[0].account_id, 25, "2026-09-20", ["LOAN_PAYMENTS", "LOAN_PAYMENTS_CAR_PAYMENT"])],
    recurringFail: plaidError(NOT_SUPPORTED),
    sync: "INITIAL_UPDATE_COMPLETE",
    ...over,
  };
}

describe("a connection of loans and investments only", () => {
  const LOANS_ONLY: Array<[string, Obj[]]> = [
    ["a loan", [loan("l")]],
    ["an investment", [loan("i", { type: "investment", subtype: "ira" })]],
    ["a brokerage", [loan("b", { type: "brokerage", subtype: "brokerage" })]],
    ["one of each", [loan("l"), loan("i", { type: "investment" }), loan("b", { type: "brokerage" })]],
  ];

  it.each(LOANS_ONLY)("%s: the engine is given no word on its history and no first date", async (_name, accounts) => {
    for (const sync of ["INITIAL_UPDATE_COMPLETE", "HISTORICAL_UPDATE_COMPLETE"]) {
      const got = await read([holdingBack(accounts, { sync })]);
      const given = toPackageInput(got, DATES).connections[0];
      expect(got.transactions).toHaveLength(1);
      expect(given.state).toBe("ok");
      expect(given).not.toHaveProperty("historicalUpdateComplete");
      expect(given.earliestTransactionDate).toBeNull();
    }
  });

  it.each(LOANS_ONLY)("%s: the recurring read is empty when Plaid does not support it there", async (_name, accounts) => {
    const got = await read([holdingBack(accounts)]);
    expect(got.engineConnections[0].recurringRead).toBe("empty");
    // The log keeps what was answered.
    const line = logLines("[bank-read]")[0];
    expect(line).toContain(`status=ok code=${NOT_SUPPORTED} `);
    expect(line).toContain(" recurring=failed ");
    expect(line).toContain(" history=false");
    expect(line).toContain(" history_days=53 ");
  });

  it("any other failure of the recurring read stays failed", async () => {
    const failures = [
      plaidError("PRODUCT_NOT_ENABLED"),
      plaidError("NO_ACCOUNTS"),
      plaidError("ADDITIONAL_CONSENT_REQUIRED"),
      plaidError("INTERNAL_SERVER_ERROR"),
      new Error("no code"),
    ];
    for (const recurringFail of failures) {
      const got = await read([holdingBack([loan("l")], { recurringFail })]);
      expect(got.engineConnections[0].recurringRead).toBe("failed");
    }
  });

  it("with streams, they are given as they are", async () => {
    const got = await read([
      holdingBack([loan("l")], { recurringFail: undefined, outflow: [stream("s", "l", 20, {})] }),
    ]);
    expect(got.engineConnections[0].recurringRead).toBe("ok");
    expect(got.streams).toHaveLength(1);
  });

  const AS_ANSWERED = {
    state: "ok",
    recurringRead: "failed",
    historicalUpdateComplete: false,
  };

  it("a connection with a cash account or a card beside the loan is told as it answered", async () => {
    for (const other of [account("c"), account("s", { subtype: "savings" }), account("k", { type: "credit", subtype: "credit card" })]) {
      for (const accounts of [[loan("l"), other], [other, loan("l")], [other]]) {
        const got = await read([holdingBack(accounts)]);
        expect(got.engineConnections[0]).toMatchObject({ ...AS_ANSWERED, earliestTransactionDate: "2026-09-20" });
      }
    }
  });

  it("a connection with an account of another type, or with no account, is told as it answered", async () => {
    for (const type of ["other", "payroll", null]) {
      for (const accounts of [[account("x", { type })], [loan("l"), account("x", { type })]]) {
        const got = await read([holdingBack(accounts)]);
        expect(got.engineConnections[0]).toMatchObject({ ...AS_ANSWERED, earliestTransactionDate: "2026-09-20" });
      }
    }
    expect((await read([holdingBack([])])).engineConnections[0]).toMatchObject({
      ...AS_ANSWERED,
      earliestTransactionDate: null,
    });
  });

  it("the figures of the other bank come out as they do without it", async () => {
    const figures = (got: BankRead) => {
      const { summary, insights } = runCashFlowEngineWithInsights(got, DATES, {});
      return {
        safeToSpend: summary.safeToSpend.amountCents,
        shown: summary.coverage.safeToSpendShowable,
        recurring: summary.recurring.totalMonthlyCents,
        average: insights?.monthlyFlow.average,
        months: insights?.monthlyFlow.months,
        deposits: insights?.recurringDeposits,
      };
    };
    const alone = figures(await read([checkingBank()]));
    expect(alone.shown).toBe(true);
    expect(alone.safeToSpend).toEqual(expect.any(Number));
    expect(alone.recurring).toBe(1549);
    expect(alone.average?.value).not.toBeNull();
    expect(alone.deposits?.value).toHaveLength(1);

    const without = holdingBack([loan("l")], { transactions: [] });
    expect(figures(await read([checkingBank(), without]))).toEqual(alone);

    // With a transaction on the loan, dated well after the other bank's first.
    const withOne = await read([checkingBank(), holdingBack([loan("l")])]);
    expect(withOne.transactions.filter((t) => t.accountId === "l").map((t) => t.date)).toEqual(["2026-09-20"]);
    expect(figures(withOne)).toEqual(alone);

    // A bank with the same answers and a cash account still holds them back.
    const held = figures(await read([checkingBank(), { ...without, accounts: [account("c")] }]));
    expect(held.shown).toBe(false);
    expect(held.average?.value).toBeNull();
  });

  it("a loan bank that could not be read still holds the figures back", async () => {
    const got = await read([checkingBank(), { accounts: [], accountsFail: "ITEM_LOGIN_REQUIRED" }]);
    expect(got.engineConnections[1]).toMatchObject({ state: "login_required", recurringRead: null });
    expect(runCashFlowEngineWithInsights(got, DATES, {}).summary.coverage.safeToSpendShowable).toBe(false);
  });
});
