/**
 * The fields the finance engine is given beside the figures: each account's
 * institution id and last digits, and the list of pending moves.
 *
 * The adapter and the installed engine run for real over a scripted Plaid
 * client.
 *
 * Mutations and the test each one turns red:
 *   the institution id left out of the engine's input     -> "the id of its own row"
 *   the ids matched to the accounts of another row        -> "the id of its own row"
 *   a blank id handed on as it is                         -> "a blank id"
 *   a blank mask handed on as it is, or a mask reshaped   -> "the last digits"
 *   pendingMoves left out                                 -> "pending moves"
 *   the connection key given as the institution id        -> "the same bank connected twice"
 *   the id put on the accounts the screens are built from -> "stays out of the screens"
 *   an id, a digit or a name written to the log           -> "the log line"
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeCashFlow } from "@sungwon0162/cf-engine";
import {
  bankWindow,
  collapsedAccountIds,
  readBankData,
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
    transactionsGet: async () => ({ data: { transactions: [], total_transactions: 0 } }),
    transactionsRecurringGet: async () => ({ data: { outflow_streams: [], inflow_streams: [] } }),
    transactionsSync: async () => ({ data: {} }),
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
  const matching = (input: ReturnType<typeof toPackageInput>, field: string) =>
    input.accounts[0][field] !== null && input.accounts[0][field] === input.accounts[1][field];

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
