/**
 * The order a bank is read in, and what the finance engine is given when the
 * bank updates while it is being read.
 *
 * The first half executes the three callers that run the engine: the finance
 * summary route, the deposit account route and the chat's figures read. The
 * bank adapter and the engine package are real; the token check, the database,
 * the Plaid client and the token decryption are faked. The second half calls
 * the adapter itself with a scripted Plaid client. Only the clock is fake, and
 * the Plaid client moves it.
 *
 * Mutations and the test each one turns red:
 *   a caller giving the engine the clock from before the bank read
 *                                       -> "a bank that updates during the read", that caller
 *   a caller taking today from the clock after the bank read
 *                                       -> "midnight during the read", that caller
 *   created_at not selected or not handed on by the chat's read
 *                                       -> "each caller hands on when the connection was stored"
 *   the accounts read before the transactions     -> "after the last transactions page"
 *   the recurring call not waited for             -> "after the recurring streams"
 *   every comparison answered as the same         -> "one update during the read"
 *   a list or count made outside the single read  -> "nothing of an earlier read is left"
 *   the last read's data returned on giving up    -> "three reads that all differ"
 *   the maximum raised                            -> "never a fourth read"
 *   two missing updates compared as equal         -> "no update time in any answer"
 *   a missing update giving up at once            -> "no update time before, then one"
 *   a missing update after taken from the one before -> "no update time after"
 *   a failed Item read taken as the same          -> "a failed Item read"
 *   a missing update judged before the transactions -> "a bank still preparing"
 *   a Plaid error read again                      -> "a login that expired"
 *   a stream that cannot be mapped failing the bank -> "recurring streams that cannot be read"
 *   a cut-off window taken as a change            -> "a window cut off"
 *   the comparison made for an accounts-only read -> "accounts only"
 *   anotherReadFits always true                   -> "too little time"
 *   the signal not checked before a call          -> "a caller that left"
 *   the number of reads logged as a constant      -> "the log line"
 *   syncing on any missing update                 -> "mixed with a value or a failure"
 *   an unknown age logged as a young one          -> "the age word"
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

type Obj = Record<string, any>;

const USER = "user-a";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  /** What /item/get reports as the last update. */
  lastUpdate: "",
  /** How far the first /item/get of a test moves the clock. */
  advanceMs: 0,
  transactionEnds: [] as string[],
  /** Every cash-flow input an engine entry point was called with. */
  engineInputs: [] as Array<Record<string, any>>,
}));

vi.mock("@sungwon0162/cf-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sungwon0162/cf-engine")>();
  return {
    ...real,
    analyzeCashFlow: (input: Obj, profile: Obj) => {
      state.engineInputs.push(input);
      return real.analyzeCashFlow(input as never, profile as never);
    },
    evaluateAccounts: (input: Obj) => {
      state.engineInputs.push(input.cf);
      return real.evaluateAccounts(input as never);
    },
  };
});

vi.mock("../apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: true, user: { id: USER } }),
}));

// A table that applies its filters and gives back only the selected columns.
function tableBuilder(table: string): unknown {
  let rows = (state.tables[table] ?? []).slice();
  let columns: string[] | null = null;
  const builder: Obj = {
    select(list: string) {
      columns = list === "*" ? null : list.split(",").map((c) => c.trim());
      return builder;
    },
    eq(column: string, value: unknown) {
      rows = rows.filter((r) => r[column] === value);
      return builder;
    },
    gt: () => builder,
    order: () => builder,
    limit: () => builder,
    abortSignal: () => builder,
    then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
      const data = rows.map((r) => {
        if (columns === null) return { ...r };
        const out: Obj = {};
        for (const c of columns) out[c] = r[c];
        return out;
      });
      return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

vi.mock("../supabase", () => ({
  createServerClient: () => ({ from: withAcceptedConsent(tableBuilder) }),
  createAdminClient: () => {
    throw new Error("the admin client must not be used");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("../plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
  decryptPlaidAccessToken: (stored: string) => `TOKEN|${stored}`,
}));

function txn(id: string, amount: number, date: string, pfc: [string, string]): Obj {
  return {
    transaction_id: id,
    account_id: "chk-1",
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

/** Pay, rent and groceries every month from the start of the read window on. */
function history(): Obj[] {
  const out: Obj[] = [];
  for (let back = 0; back <= 13; back++) {
    const ym = new Date(Date.UTC(2026, 10 - back, 1)).toISOString().slice(0, 7);
    if (back < 13) {
      out.push(txn(`pay-${ym}`, -4200, `${ym}-01`, ["INCOME", "INCOME_SALARY"]));
      out.push(txn(`rent-${ym}`, 1500, `${ym}-02`, ["RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT"]));
    }
    out.push(txn(`food-${ym}`, 431.07, `${ym}-${back < 13 ? "05" : "11"}`, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]));
  }
  return out;
}

function stream(id: string, amount: number, last: string, next: string, pfc: [string, string]): Obj {
  const money = { amount, iso_currency_code: "USD", unofficial_currency_code: null };
  return {
    stream_id: id,
    account_id: "chk-1",
    description: id,
    merchant_name: id,
    last_date: last,
    predicted_next_date: next,
    frequency: "MONTHLY",
    transaction_ids: [],
    average_amount: money,
    last_amount: money,
    is_active: true,
    status: "MATURE",
    personal_finance_category: { primary: pfc[0], detailed: pfc[1] },
  };
}

vi.mock("../plaid", () => ({
  isPlaidConfigured: () => true,
  plaidClient: {
    async itemGet() {
      if (state.advanceMs > 0) {
        vi.setSystemTime(Date.now() + state.advanceMs);
        state.advanceMs = 0;
      }
      return {
        data: { item: {}, status: { transactions: { last_successful_update: state.lastUpdate } } },
      };
    },
    async accountsGet() {
      return {
        data: {
          accounts: [
            {
              account_id: "chk-1",
              name: "Checking",
              official_name: null,
              mask: "1111",
              type: "depository",
              subtype: "checking",
              balances: { current: 5000, available: 4800, limit: null, iso_currency_code: "USD" },
            },
          ],
        },
      };
    },
    async transactionsGet(request: Obj) {
      state.transactionEnds.push(request.end_date);
      const transactions = history();
      return { data: { transactions, total_transactions: transactions.length } };
    },
    async transactionsRecurringGet() {
      return {
        data: {
          outflow_streams: [
            stream("rent", 1500, "2026-11-02", "2026-12-02", [
              "RENT_AND_UTILITIES",
              "RENT_AND_UTILITIES_RENT",
            ]),
          ],
          inflow_streams: [
            {
              ...stream("pay", -4200, "2026-11-01", "2026-12-01", ["INCOME", "INCOME_SALARY"]),
              // The engine works out the buffer from the paydays a stream names.
              transaction_ids: ["pay-2026-11", "pay-2026-10", "pay-2026-09"],
            },
          ],
        },
      };
    },
  },
}));

import { POST as depositAccountsPost } from "../../app/api/finance/deposit-accounts/route";
import { POST as summaryPost } from "../../app/api/finance/summary/route";
import { getOwnAggregatesForChat } from "../plaidChatState";
import {
  BANK_READ_BUDGET_MS,
  MAX_TRANSACTION_PAGES,
  PLAID_CALL_TIMEOUT_MS,
  anotherReadFits,
  bankWindow,
  connectionAge,
  readBankData,
  resolveToday,
  toPackageInput,
  type BankRead,
  type BankReadOptions,
  type BankReadRequest,
  type PlaidReadCalls,
} from "../plaidEngineAdapter";

async function post(
  handler: (request: NextRequest) => Promise<Response>,
  path: string
): Promise<Obj> {
  const res = await handler(
    new Request(`https://noor.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: "{}",
    }) as unknown as NextRequest
  );
  expect(res.status).toBe(200);
  return res.json();
}

/** Each caller of the engine, run as its own entry point runs it. */
const CALLERS: Array<[string, () => Promise<void>]> = [
  [
    "the finance summary",
    async () => {
      const body = await post(summaryPost, "/api/finance/summary");
      expect(body.summary.safeToSpend).toMatchObject({ status: "computed", reason: null });
    },
  ],
  [
    "the deposit accounts",
    async () => {
      const body = await post(depositAccountsPost, "/api/finance/deposit-accounts");
      expect(body.status).toBe("evaluated");
    },
  ],
  [
    "the chat's figures",
    async () => {
      const now = new Date();
      const read = await getOwnAggregatesForChat(USER, {
        now,
        userToday: resolveToday(undefined, now),
      });
      expect(read.outcome).toBe("ok");
      expect(read.state.safeToSpend.value).not.toBeNull();
    },
  ],
];

beforeEach(() => {
  state.tables = {
    users: [{ id: USER, residence_state: "CA" }],
    plaid_connections: [
      {
        user_id: USER,
        access_token: "stored-1",
        item_id: "item-1",
        institution_name: "Bank 1",
        status: "active",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
  };
  state.transactionEnds = [];
  state.engineInputs = [];
  vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "on");
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The engine's own verdict on the input a caller gave it. */
async function safeToSpendOf(input: Obj): Promise<Obj> {
  const real = await vi.importActual<typeof import("@sungwon0162/cf-engine")>(
    "@sungwon0162/cf-engine"
  );
  return real.analyzeCashFlow(input as never, {} as never).safeToSpend as Obj;
}

describe("a bank that updates during the read", () => {
  for (const [name, run] of CALLERS) {
    it(`${name}: the engine's now is after the update, so no figure is held back as stale`, async () => {
      vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      state.lastUpdate = "2026-11-11T12:00:02Z";
      state.advanceMs = 5000;
      await run();
      expect(state.engineInputs).toHaveLength(1);
      expect(state.engineInputs[0].now).toBe("2026-11-11T12:00:05.000Z");
      expect(await safeToSpendOf(state.engineInputs[0])).toMatchObject({
        status: "computed",
        reason: null,
      });
    });
  }
});

describe("midnight during the read", () => {
  for (const [name, run] of CALLERS) {
    it(`${name}: today stays the date the request started on`, async () => {
      vi.setSystemTime(new Date("2026-11-11T23:59:58.000Z"));
      state.lastUpdate = "2026-11-11T20:00:00Z";
      state.advanceMs = 5000;
      await run();
      expect(state.engineInputs).toHaveLength(1);
      const input = state.engineInputs[0];
      expect(input.now).toBe("2026-11-12T00:00:03.000Z");
      expect(input.today).toBe("2026-11-11");
      expect(input.readWindow.end).toBe("2026-11-11");
      expect(input.period.end).toBe("2026-11-11");
      expect(state.transactionEnds).toEqual(["2026-11-11"]);
    });
  }
});

function bankReadLines(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "warn", "error"] as const) {
    for (const call of vi.mocked(console[method]).mock.calls) lines.push(call.map(String).join(" "));
  }
  return lines.filter((l) => l.startsWith("[bank-read] "));
}

describe("each caller hands on when the connection was stored", () => {
  const RUNS: Array<[string, () => Promise<unknown>]> = [
    ["the finance summary", () => post(summaryPost, "/api/finance/summary")],
    ["the deposit accounts", () => post(depositAccountsPost, "/api/finance/deposit-accounts")],
    [
      "the chat's figures",
      () => {
        const now = new Date();
        return getOwnAggregatesForChat(USER, { now, userToday: resolveToday(undefined, now) });
      },
    ],
  ];
  for (const [name, run] of RUNS) {
    it(name, async () => {
      vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      state.lastUpdate = "";
      state.tables.plaid_connections[0].created_at = "2026-11-11T09:00:00+00:00";
      await run();
      expect(bankReadLines()).toHaveLength(1);
      expect(bankReadLines()[0]).toContain(" always_null=under_24h");
    });
  }
});

// ---- the adapter's own read ---------------------------------------------------

const WINDOW = bankWindow("2026-11-11", 397);
const FULL: BankReadRequest = { accounts: true, transactions: true, recurring: true };
const U1 = "2026-11-11T03:00:00Z";
const U2 = "2026-11-11T11:59:58Z";
const U3 = "2026-11-11T11:59:59Z";
const U4 = "2026-11-11T12:00:01Z";

function plaidError(code: string): Error {
  return Object.assign(new Error("Request failed with status code 400"), {
    isAxiosError: true,
    response: { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } },
  });
}

/** What one read finds; a bank script holds one per read, and the last repeats. */
type Found = {
  pages?: Array<{ list: unknown[]; total: number }>;
  accounts?: Obj[] | Error;
  outflow?: unknown[];
  transactionsError?: Error;
};

function plainAccount(id: string): Obj {
  return {
    account_id: id,
    name: id,
    official_name: null,
    mask: "1111",
    type: "depository",
    subtype: "checking",
    balances: { current: 100, available: 90, limit: null, iso_currency_code: "USD" },
  };
}

const COFFEE: [string, string] = ["FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE"];

/**
 * A Plaid client for one bank. `items` answers /item/get call by call (the
 * last repeats). Every call records its start and its end, with a turn of the
 * event loop between them, so a call started before another ended shows.
 */
function bank(
  items: Array<string | null | Error>,
  finds: Found[] = [{}],
  onCall: (call: string) => void = () => {}
): { plaid: PlaidReadCalls; events: string[]; started: (call: string) => number } {
  const events: string[] = [];
  let itemCalls = 0;
  let read = -1;
  let page = 0;
  const found = (): Found => finds[Math.min(Math.max(read, 0), finds.length - 1)];
  async function during(call: string, answer: () => Obj): Promise<any> {
    events.push(`${call} start`);
    onCall(call);
    await new Promise((resolve) => setImmediate(resolve));
    events.push(`${call} end`);
    return { data: answer() };
  }
  const plaid = {
    itemGet: () => {
      const answer = items[Math.min(itemCalls, items.length - 1)];
      itemCalls += 1;
      return during("item", () => {
        if (answer instanceof Error) throw answer;
        return { item: {}, status: { transactions: { last_successful_update: answer } } };
      });
    },
    transactionsGet: (request: Obj) => {
      if (request.options.offset === 0) {
        read += 1;
        page = 0;
      }
      return during("transactions", () => {
        const f = found();
        if (f.transactionsError) throw f.transactionsError;
        const pages = f.pages ?? [{ list: [txn("t1", 5, "2026-11-01", COFFEE)], total: 1 }];
        const p = pages[Math.min(page, pages.length - 1)];
        page += 1;
        return { transactions: p.list, total_transactions: p.total };
      });
    },
    transactionsRecurringGet: () =>
      during("recurring", () => ({
        outflow_streams: found().outflow ?? [
          stream("rent", 1500, "2026-11-02", "2026-12-02", COFFEE),
        ],
        inflow_streams: [],
      })),
    accountsGet: () =>
      during("accounts", () => {
        const accounts = found().accounts ?? [plainAccount("chk-1")];
        if (accounts instanceof Error) throw accounts;
        return { accounts };
      }),
  } as unknown as PlaidReadCalls;
  return {
    plaid,
    events,
    started: (call) => events.filter((e) => e === `${call} start`).length,
  };
}

function readOne(
  plaid: PlaidReadCalls,
  over: { want?: BankReadRequest; opts?: BankReadOptions; createdAt?: string | null } = {}
): Promise<BankRead> {
  return readBankData(
    USER,
    [
      {
        access_token: "one",
        item_id: "item-SECRET",
        institution_name: "Bank SECRET",
        created_at: over.createdAt,
      },
    ],
    over.want ?? FULL,
    WINDOW,
    { plaid, decrypt: (stored) => stored },
    over.opts
  );
}

function expectNoData(read: BankRead, state: string): void {
  expect(read.connections.map((c) => c.status)).toEqual([state]);
  expect(read.engineConnections).toEqual([
    {
      connectionKey: "c0",
      state,
      lastSuccessfulUpdate: null,
      recurringRead: null,
      transactionsTruncated: false,
      earliestTransactionDate: null,
      invalidTransactions: { duplicate: 0, invalid: 0 },
    },
  ]);
  expect(read.accounts).toEqual([]);
  expect(read.transactions).toEqual([]);
  expect(read.streams).toEqual([]);
  expect(read.incomeStreams).toEqual([]);
}

describe("the order of one connection's calls", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z")));

  const twoPages: Found = {
    pages: [
      { list: [txn("t1", 5, "2026-11-01", COFFEE)], total: 2 },
      { list: [txn("t2", 5, "2026-11-02", COFFEE)], total: 2 },
    ],
  };

  it("the balances are asked for after the last transactions page has arrived", async () => {
    const b = bank([U1], [twoPages]);
    await readOne(b.plaid);
    expect(b.started("transactions")).toBe(2);
    expect(b.started("accounts")).toBe(1);
    expect(b.events.indexOf("accounts start")).toBeGreaterThan(
      b.events.lastIndexOf("transactions end")
    );
  });

  it("the balances are asked for after the recurring streams have arrived", async () => {
    const b = bank([U1], [twoPages]);
    await readOne(b.plaid);
    expect(b.events.indexOf("recurring end")).toBeGreaterThan(-1);
    expect(b.events.indexOf("accounts start")).toBeGreaterThan(b.events.indexOf("recurring end"));
  });

  it("the Item is read before everything and after everything, one call at a time", async () => {
    const b = bank([U1], [twoPages]);
    await readOne(b.plaid);
    const order = ["item", "transactions", "transactions", "recurring", "accounts", "item"];
    expect(b.events).toEqual(order.flatMap((c) => [`${c} start`, `${c} end`]));
  });
});

describe("a bank that updates while it is read", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z")));

  it("one update during the read: read again, and the second read is the answer", async () => {
    const b = bank(
      [U1, U2, U2, U2],
      [
        { pages: [{ list: [txn("old", 5, "2026-11-01", COFFEE)], total: 1 }] },
        { pages: [{ list: [txn("new", 7, "2026-11-10", COFFEE)], total: 1 }] },
      ]
    );
    const read = await readOne(b.plaid);
    expect(read.connections[0].status).toBe("ok");
    expect(read.engineConnections[0].lastSuccessfulUpdate).toBe(U2);
    expect(read.transactions.map((t) => t.transactionId)).toEqual(["new"]);
    expect(b.started("transactions")).toBe(2);
  });

  it("nothing of an earlier read is left in the answer or the counts", async () => {
    const old: Found = {
      pages: [
        { list: [txn("old-1", 5, "2025-12-01", COFFEE), null], total: 3 },
        { list: [txn("old-2", 5, "2025-12-02", COFFEE)], total: 3 },
      ],
      accounts: [plainAccount("old-a"), plainAccount("old-b")],
      outflow: [
        stream("old-s1", 10, "2026-11-02", "2026-12-02", COFFEE),
        stream("old-s2", 20, "2026-11-02", "2026-12-02", COFFEE),
      ],
    };
    const fresh: Found = {
      pages: [{ list: [txn("new-1", 7, "2026-11-10", COFFEE)], total: 1 }],
      accounts: [plainAccount("chk-1")],
      outflow: [stream("new-s", 30, "2026-11-02", "2026-12-02", COFFEE)],
    };
    const again = await readOne(bank([U1, U2, U2, U2], [old, fresh]).plaid);
    const line = bankReadLines()[0];
    vi.mocked(console.log).mockClear();
    const once = await readOne(bank([U2], [fresh]).plaid);
    expect(again).toEqual(once);
    expect(again.accounts.map((a) => a.accountId)).toEqual(["chk-1"]);
    expect(again.streams.map((s) => s.streamId)).toEqual(["new-s"]);
    expect(again.engineConnections[0].invalidTransactions).toEqual({ duplicate: 0, invalid: 0 });
    // Apart from the count of reads, the log line is that of a single read.
    const beforeReads = (l: string) => l.slice(0, l.indexOf(" reads="));
    expect(beforeReads(line)).toBe(beforeReads(bankReadLines()[0]));
  });

  it("three reads that all differ: failed with no data, and the other bank is read", async () => {
    const changing = bank([U1, U2, U2, U3, U3, U4]);
    const steady = bank([U1], [{ accounts: [plainAccount("other")] }]);
    const pick = (token: string) => (token === "one" ? changing.plaid : steady.plaid);
    const plaid: PlaidReadCalls = {
      itemGet: (r) => pick(r.access_token).itemGet(r),
      accountsGet: (r) => pick(r.access_token).accountsGet(r),
      transactionsGet: (r) => pick(r.access_token).transactionsGet(r),
      transactionsRecurringGet: (r) => pick(r.access_token).transactionsRecurringGet(r),
    };
    const rows = ["one", "two"].map((t) => ({
      access_token: t,
      item_id: `item-${t}`,
      institution_name: t,
    }));
    const read = await readBankData(USER, rows, FULL, WINDOW, { plaid, decrypt: (s) => s });
    expect(read.connections.map((c) => c.status)).toEqual(["failed", "ok"]);
    const input = toPackageInput(read, {
      nowIso: "2026-11-11T12:00:00Z",
      today: "2026-11-11",
      dateBasis: "utc",
      timeZone: null,
      readWindow: WINDOW,
      period: WINDOW,
    });
    expect(input.connections.map((c) => c.state)).toEqual(["failed", "ok"]);
    expect(input.connections[0].lastSuccessfulUpdate).toBeNull();
    expect(input.accounts.map((a) => a.connectionKey)).toEqual(["c1"]);
    expect(input.transactions).toHaveLength(1);
    expect(input.recurring.streams).toHaveLength(1);
  });

  it("a bank given up hands on nothing, and there is never a fourth read", async () => {
    const b = bank([U1, U2, U2, U3, U3, U4, U4, U4]);
    expectNoData(await readOne(b.plaid), "failed");
    expect(b.started("item")).toBe(6);
    for (const call of ["transactions", "recurring", "accounts"]) {
      expect(b.started(call), call).toBe(3);
    }
  });
});

describe("a bank whose last update is not known", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z")));

  it("no update time in any answer: syncing, with no data", async () => {
    const b = bank([null]);
    expectNoData(await readOne(b.plaid), "syncing");
    expect(b.started("accounts")).toBe(3);
  });

  it("no update time before, then one: the next read is the answer", async () => {
    const b = bank([null, U1, U1, U1]);
    const read = await readOne(b.plaid);
    expect(read.connections[0].status).toBe("ok");
    expect(read.accounts).toHaveLength(1);
    expect(b.started("accounts")).toBe(2);
  });

  it("no update time after: read again", async () => {
    const b = bank([U1, null, U1, U1]);
    expect((await readOne(b.plaid)).connections[0].status).toBe("ok");
    expect(b.started("accounts")).toBe(2);
  });

  it("a failed Item read, before or after, is not the same: read again, then failed", async () => {
    const down = plaidError("INTERNAL_SERVER_ERROR");
    for (const items of [
      [down, U1, U1, U1],
      [U1, down, U1, U1],
    ]) {
      const b = bank(items);
      expect((await readOne(b.plaid)).connections[0].status).toBe("ok");
      expect(b.started("accounts")).toBe(2);
    }
    expectNoData(await readOne(bank([down]).plaid), "failed");
  });

  it("missing update times mixed with a value or a failure: failed, not syncing", async () => {
    const down = plaidError("INTERNAL_SERVER_ERROR");
    expectNoData(await readOne(bank([null, null, null, null, null, U1]).plaid), "failed");
    expectNoData(await readOne(bank([U1, null, null, null, null, null]).plaid), "failed");
    expectNoData(await readOne(bank([null, null, down, null, null, null]).plaid), "failed");
  });

  it("a bank still preparing its transactions is syncing at once, as Plaid says", async () => {
    const b = bank([null], [{ transactionsError: plaidError("PRODUCT_NOT_READY") }]);
    expectNoData(await readOne(b.plaid), "syncing");
    expect(b.started("transactions")).toBe(1);
    expect(bankReadLines()[0]).toContain("status=syncing code=PRODUCT_NOT_READY ");
    expect(bankReadLines()[0]).toContain(" reads=1 ");
  });

  it("a login that expired is reported at once, not read again", async () => {
    const b = bank([null], [{ accounts: plaidError("ITEM_LOGIN_REQUIRED") }]);
    expectNoData(await readOne(b.plaid), "login_required");
    expect(b.started("accounts")).toBe(1);
  });
});

describe("what does not make a read again", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z")));

  it("recurring streams that cannot be read fail alone", async () => {
    const b = bank([U1], [{ outflow: [null] }]);
    const read = await readOne(b.plaid);
    expect(read.connections[0].status).toBe("ok");
    expect(read.engineConnections[0].recurringRead).toBe("failed");
    expect(read.accounts).toHaveLength(1);
    expect(read.transactions).toHaveLength(1);
    expect(b.started("recurring")).toBe(1);
  });

  it("a window cut off at the page limit is kept, and read once", async () => {
    const pages = Array.from({ length: MAX_TRANSACTION_PAGES }, (_, i) => ({
      list: [txn(`t${i}`, 5, "2026-11-01", COFFEE)],
      total: 99_999,
    }));
    const b = bank([U1], [{ pages }]);
    const read = await readOne(b.plaid);
    expect(read.engineConnections[0]).toMatchObject({ state: "ok", transactionsTruncated: true });
    expect(read.transactions).toHaveLength(MAX_TRANSACTION_PAGES);
    expect(b.started("accounts")).toBe(1);
  });

  it("accounts only, with no Item read: one call, and the log line it always had", async () => {
    const b = bank([U1, U2]);
    const read = await readOne(b.plaid, {
      want: { accounts: true, transactions: false, recurring: false },
      opts: { itemStatus: false, logOrigin: "chat" },
      createdAt: "2026-01-01T00:00:00Z",
    });
    expect(read.accounts).toHaveLength(1);
    expect(b.events).toEqual(["accounts start", "accounts end"]);
    expect(bankReadLines()).toEqual([
      "[bank-read] idx=0 status=ok code=none pages=0 truncated=false pfc_v2=0 " +
        "pfc_other_version=0 recurring=skipped streams=0 " +
        "stream_ccy=usd:0,other_iso:0,unofficial:0,none:0 item=skipped last_update=absent " +
        "inflow_streams=0 stream_pfc=0 history_days=none " +
        "card_pay_out=depository:0,credit:0,other:0,none:0 " +
        "card_pay_in=depository:0,credit:0,other:0,none:0 origin=chat",
    ]);
  });

  it("too little time for one more read: given up after the first", async () => {
    // A read of one page may be followed by one of two pages: six calls.
    const room = BANK_READ_BUDGET_MS - 6 * PLAID_CALL_TIMEOUT_MS;
    expect(anotherReadFits(room - 1, 1)).toBe(true);
    expect(anotherReadFits(room, 1)).toBe(false);
    expect(anotherReadFits(0, MAX_TRANSACTION_PAGES - 1)).toBe(false);
    expect(anotherReadFits(0, MAX_TRANSACTION_PAGES)).toBe(false);

    const b = bank([U1, U2], [{}], (call) => {
      if (call === "accounts") vi.setSystemTime(Date.now() + room);
    });
    expectNoData(await readOne(b.plaid), "failed");
    expect(b.started("accounts")).toBe(1);
    expect(bankReadLines()[0]).toContain(" reads=1 upd_changed=1 ");
    expect(bankReadLines()[0]).toContain(" gave_up=time ");
  });

  it("a caller that left: no call starts after the signal, wherever it comes", async () => {
    const calls = ["item", "transactions", "recurring", "accounts", "item"];
    for (let stopAt = 0; stopAt < calls.length; stopAt++) {
      const controller = new AbortController();
      let seen = 0;
      const b = bank([U1, U2], [{}], () => {
        if (seen === stopAt) controller.abort();
        seen += 1;
      });
      const read = await readOne(b.plaid, { opts: { signal: controller.signal } });
      expect(
        b.events.filter((e) => e.endsWith(" start")),
        `call ${stopAt}`
      ).toEqual(calls.slice(0, stopAt + 1).map((c) => `${c} start`));
      expect(read.connections[0].status, `call ${stopAt}`).toBe("failed");
      expect(
        [read.accounts, read.transactions, read.streams, read.incomeStreams],
        `call ${stopAt}`
      ).toEqual([[], [], [], []]);
    }
    // One already gone when the read starts: nothing is called.
    const gone = new AbortController();
    gone.abort();
    const b = bank([U1]);
    await readOne(b.plaid, { opts: { signal: gone.signal } });
    expect(b.events).toEqual([]);
  });
});

describe("the log line", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z")));

  it("counts the reads and what each found", async () => {
    const down = plaidError("INTERNAL_SERVER_ERROR");
    await readOne(bank([U1]).plaid);
    await readOne(bank([U1, U2, U2, U3, U3, U4]).plaid);
    await readOne(bank([down, null, U1, U2, U2, U2]).plaid);
    const lines = bankReadLines();
    const readLine =
      "[bank-read] idx=0 status=ok code=none pages=1 truncated=false pfc_v2=1 " +
      "pfc_other_version=0 recurring=ok streams=1 " +
      "stream_ccy=usd:1,other_iso:0,unofficial:0,none:0 item=ok last_update=present " +
      "inflow_streams=0 stream_pfc=1 history_days=11 " +
      "card_pay_out=depository:0,credit:0,other:0,none:0 " +
      "card_pay_in=depository:0,credit:0,other:0,none:0 ";
    // The two console.log lines come first, then the warning.
    expect(lines).toEqual([
      readLine + "reads=1 upd_changed=0 upd_missing=0 item_failed=0 gave_up=no always_null=no",
      readLine + "reads=3 upd_changed=1 upd_missing=1 item_failed=1 gave_up=no always_null=no",
      "[bank-read] idx=0 status=failed code=none pages=1 truncated=false pfc_v2=0 " +
        "pfc_other_version=0 recurring=skipped streams=0 " +
        "stream_ccy=usd:0,other_iso:0,unofficial:0,none:0 item=ok last_update=present " +
        "inflow_streams=0 stream_pfc=0 history_days=none " +
        "card_pay_out=depository:0,credit:0,other:0,none:0 " +
        "card_pay_in=depository:0,credit:0,other:0,none:0 " +
        "reads=3 upd_changed=3 upd_missing=0 item_failed=0 gave_up=attempts always_null=no",
    ]);
    for (const line of lines) expect(line).not.toMatch(/SECRET|2026-|T\d\d:/);
  });

  it("the age word tells a young connection, an old one and one of unknown age apart", async () => {
    const words: string[] = [];
    for (const createdAt of [
      "2026-11-10T12:00:01+00:00",
      "2026-11-10T12:00:00+00:00",
      null,
      undefined,
      "not a date",
    ]) {
      vi.mocked(console.warn).mockClear();
      expectNoData(await readOne(bank([null]).plaid, { createdAt }), "syncing");
      const line = bankReadLines()[0];
      expect(line).toContain("status=syncing code=none ");
      expect(line).toContain(" upd_missing=3 ");
      expect(line).not.toMatch(/SECRET|2026-|T\d\d:/);
      words.push(line.slice(line.indexOf("always_null=")));
    }
    expect(words).toEqual([
      "always_null=under_24h",
      "always_null=over_24h",
      "always_null=age_unknown",
      "always_null=age_unknown",
      "always_null=age_unknown",
    ]);
    // Two clocks disagreeing about a new row.
    expect(connectionAge("2026-11-11T12:00:05Z", Date.now())).toBe("under_24h");
  });
});
