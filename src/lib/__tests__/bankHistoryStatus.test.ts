/**
 * Whether a bank has sent all of its past transactions: how the adapter asks,
 * what the finance engine is told, and what the screens and the chat say while
 * a bank is still sending them.
 *
 * The first half calls the adapter with a scripted Plaid client. The second
 * half runs the installed engine, and the finance summary route and the chat's
 * figures read over a faked token check, database and Plaid client.
 *
 * Mutations and the test each one turns red:
 *   "initial update complete" read as complete      -> "the status word"
 *   a failure of the call thrown on                 -> "a failed call"
 *   the call made after the first Item read         -> "the order of the calls"
 *   the call made again with every read             -> "asked once"
 *   a connection not read waiting for the answer    -> "a connection that was not read"
 *   the wait for the answer without a limit         -> "an answer that comes too late"
 *   no time left taken as no answer                 -> "an answer already there"
 *   the signal not checked before the call          -> "a caller that left"
 *   the call made for an accounts-only read         -> "accounts only"
 *   the field left out of the engine's input        -> "the engine's input"
 *   false handed on as not known                    -> "the engine's input"
 *   a transaction of the answer used or logged      -> "nothing of the answer"
 *   historyStillImporting always false              -> "the sentences"
 *   historyStillImporting true on any false         -> "exactly the engine's own test"
 *   the engine's left-out copies counted            -> "exactly the engine's own test"
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

type Obj = Record<string, any>;

const USER = "user-a";
const NOW = "2026-11-11T12:00:00.000Z";
const TODAY = "2026-11-11";

const state = vi.hoisted(() => ({
  /** The status word /transactions/sync answers for the routes' bank; null throws. */
  word: null as string | null,
  /** Months of history the routes' bank has sent. */
  months: 13,
  /** The routes' bank reports more transactions than it sends. */
  cutOff: false,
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
  };
});

vi.mock("../apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: true, user: { id: USER } }),
}));

function tableBuilder(table: string): unknown {
  const rows =
    table === "plaid_connections"
      ? [
          {
            user_id: USER,
            access_token: "stored",
            item_id: "item-1",
            institution_name: "First Bank",
            status: "active",
            created_at: "2026-01-01T00:00:00Z",
          },
        ]
      : [];
  const builder: Obj = {
    select: () => builder,
    eq: () => builder,
    gt: () => builder,
    order: () => builder,
    limit: () => builder,
    abortSignal: () => builder,
    then: (onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected),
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
  decryptPlaidAccessToken: (stored: string) => stored,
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

/** Pay, rent and groceries for this month and the `months` before it. */
function history(months: number): Obj[] {
  const out: Obj[] = [];
  for (let back = 0; back <= months; back++) {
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
    transaction_ids: ["2026-11", "2026-10", "2026-09"].map((m) => `${id}-${m}`),
    average_amount: money,
    last_amount: money,
    is_active: true,
    status: "MATURE",
    personal_finance_category: { primary: pfc[0], detailed: pfc[1] },
  };
}

function plaidAccount(id: string, subtype: string): Obj {
  return {
    account_id: id,
    name: subtype,
    official_name: null,
    mask: "1111",
    type: "depository",
    subtype,
    balances: { current: 5000, available: 4800, limit: null, iso_currency_code: "USD" },
  };
}

/** What /transactions/sync sends besides its status word. */
const SYNC_EXTRAS = {
  added: [
    {
      transaction_id: "SYNCED-id",
      account_id: "chk-1",
      amount: 987.65,
      iso_currency_code: "USD",
      date: "2026-11-10",
      pending: false,
      name: "SYNCED-name",
    },
  ],
  modified: [],
  removed: [],
  accounts: [{ account_id: "SYNCED-account", name: "SYNCED-account" }],
  next_cursor: "SYNCED-cursor",
  has_more: true,
};

vi.mock("../plaid", () => ({
  isPlaidConfigured: () => true,
  plaidClient: {
    itemGet: async () => ({
      data: {
        item: {},
        status: { transactions: { last_successful_update: "2026-11-11T03:00:00Z" } },
      },
    }),
    accountsGet: async () => ({
      data: { accounts: [plaidAccount("chk-1", "checking"), plaidAccount("sav-1", "savings")] },
    }),
    transactionsGet: async ({ options }: Obj) => {
      const transactions = options.offset === 0 ? history(state.months) : [];
      const total = history(state.months).length + (state.cutOff ? 1 : 0);
      return { data: { transactions, total_transactions: total } };
    },
    transactionsRecurringGet: async () => ({
      data: {
        outflow_streams: [
          stream("rent", 1500, "2026-11-02", "2026-12-02", ["RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT"]),
        ],
        inflow_streams: [
          stream("pay", -4200, "2026-11-01", "2026-12-01", ["INCOME", "INCOME_SALARY"]),
        ],
      },
    }),
    transactionsSync: async () => {
      if (state.word === null) throw new Error("sync failed");
      return { data: { ...SYNC_EXTRAS, transactions_update_status: state.word } };
    },
  },
}));

import { POST as summaryPost } from "../../app/api/finance/summary/route";
import { dashboardMoney } from "../../app/dashboard/dashboardView";
import { cashFlowTab, spendChart, spendTab } from "../../app/money/moneyView";
import { planSheet, planSheetAnswer } from "../../app/plan/planSheet";
import {
  decideBankView,
  parseFinanceSummaryResponse,
  parseSummaryInsights,
  parseSummaryNextAction,
} from "../bankSummaryView";
import { parsePlanAccounts } from "../planView";
import { buildOwnAggregatesBlock } from "../plaidChatContext";
import { getOwnAggregatesForChat } from "../plaidChatState";
import {
  PLAID_CALL_TIMEOUT_MS,
  bankWindow,
  collapsedAccountIds,
  historyStillImporting,
  readBankData,
  resolveToday,
  toPackageInput,
  type BankRead,
  type BankReadOptions,
  type BankReadRequest,
  type PlaidReadCalls,
} from "../plaidEngineAdapter";

const WINDOW = bankWindow(TODAY, 397);
const FULL: BankReadRequest = { accounts: true, transactions: true, recurring: true };
const DATES = {
  nowIso: NOW,
  today: TODAY,
  dateBasis: "utc" as const,
  timeZone: null,
  readWindow: WINDOW,
  period: bankWindow(TODAY, 30),
};

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function plaidError(code: string): Error {
  return Object.assign(new Error("Request failed with status code 400"), {
    isAxiosError: true,
    response: { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } },
  });
}

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  state.word = null;
  state.months = 13;
  state.cutOff = false;
  state.engineInputs = [];
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(async () => {
  await turn();
  await turn();
  process.off("unhandledRejection", onUnhandled);
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

function logLines(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    for (const call of vi.mocked(console[method]).mock.calls) lines.push(call.map(String).join(" "));
  }
  return lines;
}

// ---- the adapter's own read ---------------------------------------------------

type Script = {
  sync: (request: Obj, options: Obj) => Promise<Obj>;
  /** Answers to /item/get, call by call; the last repeats. */
  items?: string[];
  transactions?: Error;
  accounts?: Error;
  onCall?: (call: string) => void;
};

const says = (word: unknown) => async (): Promise<Obj> => ({
  ...SYNC_EXTRAS,
  transactions_update_status: word,
});
const never = (): Promise<Obj> => new Promise<Obj>(() => undefined);

/** A bank whose calls record their start and end, a turn of the event loop apart. */
function bank(script: Script) {
  const events: string[] = [];
  const items = script.items ?? ["2026-11-11T03:00:00Z"];
  let itemCalls = 0;
  async function during(call: string, answer: () => Obj | Promise<Obj>): Promise<any> {
    events.push(`${call} start`);
    script.onCall?.(call);
    await turn();
    const data = await answer();
    events.push(`${call} end`);
    return { data };
  }
  const plaid = {
    transactionsSync: (request: Obj, options: Obj) =>
      during("sync", () => script.sync(request, options)),
    itemGet: () => {
      const last = items[Math.min(itemCalls, items.length - 1)];
      itemCalls += 1;
      return during("item", () => ({
        item: {},
        status: { transactions: { last_successful_update: last } },
      }));
    },
    transactionsGet: () =>
      during("transactions", () => {
        if (script.transactions) throw script.transactions;
        return { transactions: [txn("t1", 5, "2026-11-01", ["FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE"])], total_transactions: 1 };
      }),
    transactionsRecurringGet: () =>
      during("recurring", () => ({ outflow_streams: [], inflow_streams: [] })),
    accountsGet: () =>
      during("accounts", () => {
        if (script.accounts) throw script.accounts;
        return { accounts: [plaidAccount("chk-1", "checking")] };
      }),
  } as unknown as PlaidReadCalls;
  return {
    plaid,
    events,
    started: (call: string) => events.filter((e) => e === `${call} start`).length,
  };
}

function readOne(
  plaid: PlaidReadCalls,
  want: BankReadRequest = FULL,
  opts?: BankReadOptions
): Promise<BankRead> {
  return readBankData(
    USER,
    [{ access_token: "one", item_id: "item-1", institution_name: "First Bank" }],
    want,
    WINDOW,
    { plaid, decrypt: (stored) => stored },
    opts
  );
}

/** The read, or "waiting" when it has not ended after a second. */
async function promptly(read: Promise<BankRead>): Promise<BankRead | "waiting"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"waiting">((resolve) => {
    timer = setTimeout(() => resolve("waiting"), 1000);
  });
  const first = await Promise.race([read, late]);
  clearTimeout(timer);
  return first;
}

const THREE_UPDATES = [
  "2026-11-11T03:00:01Z",
  "2026-11-11T03:00:02Z",
  "2026-11-11T03:00:03Z",
  "2026-11-11T03:00:04Z",
  "2026-11-11T03:00:05Z",
  "2026-11-11T03:00:06Z",
];

describe("asking whether the bank has sent its past transactions", () => {
  it("the status word: complete, still coming, or not known", async () => {
    const got: unknown[] = [];
    for (const word of [
      "HISTORICAL_UPDATE_COMPLETE",
      "INITIAL_UPDATE_COMPLETE",
      "NOT_READY",
      "TRANSACTIONS_UPDATE_STATUS_UNKNOWN",
      "SOMETHING_NEW",
      undefined,
      null,
      true,
    ]) {
      const read = await readOne(bank({ sync: says(word) }).plaid);
      expect(read.connections[0].status).toBe("ok");
      got.push(read.engineConnections[0].historicalUpdateComplete);
    }
    expect(got).toEqual([true, false, false, undefined, undefined, undefined, undefined, undefined]);
  });

  it("asks for one transaction, with no cursor, under the limit of every call", async () => {
    const asked: Obj[] = [];
    const sync = async (request: Obj, options: Obj) => {
      asked.push({ request, options });
      return { transactions_update_status: "NOT_READY" };
    };
    await readOne(bank({ sync }).plaid);
    expect(asked).toEqual([
      { request: { access_token: "one", count: 1 }, options: { timeout: PLAID_CALL_TIMEOUT_MS } },
    ]);
  });

  it("the order of the calls of one connection read once", async () => {
    const b = bank({ sync: says("HISTORICAL_UPDATE_COMPLETE") });
    await readOne(b.plaid);
    expect(b.events).toEqual([
      "sync start",
      "item start",
      "sync end",
      "item end",
      "transactions start",
      "transactions end",
      "recurring start",
      "recurring end",
      "accounts start",
      "accounts end",
      "item start",
      "item end",
    ]);
  });

  it("asked once, however often the connection is read; a first false stays", async () => {
    let calls = 0;
    const sync = async () => {
      calls += 1;
      return { transactions_update_status: calls === 1 ? "NOT_READY" : "HISTORICAL_UPDATE_COMPLETE" };
    };
    const b = bank({ sync, items: ["2026-11-11T03:00:01Z", "2026-11-11T03:00:02Z"] });
    const read = await readOne(b.plaid);
    expect(b.started("accounts")).toBe(2);
    expect(b.started("sync")).toBe(1);
    expect(read.engineConnections[0]).toMatchObject({ state: "ok", historicalUpdateComplete: false });
  });

  it("a failed call changes nothing but the field", async () => {
    const plain = await readOne(bank({ sync: says("SOMETHING_NEW") }).plaid);
    expect(plain.connections).toEqual([
      { itemId: "item-1", institutionName: "First Bank", status: "ok" },
    ]);
    expect(plain.accounts).toHaveLength(1);
    expect(plain.transactions).toHaveLength(1);
    for (const code of ["ITEM_LOGIN_REQUIRED", "PRODUCT_NOT_READY", "TRANSACTIONS_SYNC_LIMIT"]) {
      const b = bank({ sync: () => Promise.reject(plaidError(code)) });
      expect(await readOne(b.plaid), code).toEqual(plain);
    }
    const throws = bank({ sync: says(null) }).plaid;
    throws.transactionsSync = () => {
      throw new Error("thrown before the call");
    };
    expect(await readOne(throws)).toEqual(plain);
    const noData = bank({ sync: says(null) }).plaid;
    noData.transactionsSync = (async () => undefined) as never;
    expect(await readOne(noData)).toEqual(plain);
  });

  it("an answer that comes too late is dropped, and the read does not wait past the limit", async () => {
    for (const settle of ["answers", "fails"] as const) {
      let end: () => void = () => undefined;
      const b = bank({
        sync: () =>
          new Promise<Obj>((resolve, reject) => {
            end = () =>
              settle === "answers"
                ? resolve({ transactions_update_status: "HISTORICAL_UPDATE_COMPLETE" })
                : reject(plaidError("INTERNAL_SERVER_ERROR"));
          }),
        // By the time the accounts are asked for, one call's limit has passed.
        onCall: (call) => {
          if (call === "accounts") vi.setSystemTime(Date.now() + PLAID_CALL_TIMEOUT_MS);
        },
      });
      const read = await promptly(readOne(b.plaid));
      if (read === "waiting") throw new Error("the read waited for the answer");
      const before = JSON.stringify(read);
      expect(read.connections[0].status).toBe("ok");
      expect(read.accounts).toHaveLength(1);
      expect(read.transactions).toHaveLength(1);
      expect(read.engineConnections[0]).not.toHaveProperty("historicalUpdateComplete");
      end();
      await turn();
      expect(JSON.stringify(read)).toBe(before);
    }
  });

  it("an answer already there is taken when the limit has passed, and one on its way is waited for", async () => {
    const early = bank({
      sync: says("HISTORICAL_UPDATE_COMPLETE"),
      onCall: (call) => {
        if (call === "accounts") vi.setSystemTime(Date.now() + 3 * PLAID_CALL_TIMEOUT_MS);
      },
    });
    expect((await readOne(early.plaid)).engineConnections[0].historicalUpdateComplete).toBe(true);

    const slow = bank({
      sync: async () => {
        for (let i = 0; i < 20; i++) await turn();
        return { transactions_update_status: "NOT_READY" };
      },
    });
    const read = await readOne(slow.plaid);
    expect(slow.events[slow.events.length - 1]).toBe("sync end");
    expect(read.engineConnections[0].historicalUpdateComplete).toBe(false);
  });

  it("a connection that was not read answers without waiting", async () => {
    const cases: Array<[string, Partial<Script>, string]> = [
      ["a login that expired", { accounts: plaidError("ITEM_LOGIN_REQUIRED") }, "login_required"],
      ["still preparing", { transactions: plaidError("PRODUCT_NOT_READY") }, "syncing"],
      ["out of reach", { transactions: plaidError("INSTITUTION_DOWN") }, "failed"],
      ["given up", { items: THREE_UPDATES }, "failed"],
    ];
    for (const [name, script, status] of cases) {
      const read = await promptly(readOne(bank({ sync: never, ...script }).plaid));
      if (read === "waiting") throw new Error(`${name}: waited`);
      expect(read.connections[0].status, name).toBe(status);
      expect(read.engineConnections[0], name).not.toHaveProperty("historicalUpdateComplete");
    }
    // One that fails after the connection did leaves no rejection behind
    // (checked after every test).
    const b = bank({
      sync: async () => {
        for (let i = 0; i < 20; i++) await turn();
        throw plaidError("INTERNAL_SERVER_ERROR");
      },
      transactions: plaidError("INSTITUTION_DOWN"),
    });
    expect((await readOne(b.plaid)).connections[0].status).toBe("failed");
    for (let i = 0; i < 30; i++) await turn();
    expect(b.started("sync")).toBe(1);
  });

  it("a caller that left before the read: nothing is called", async () => {
    const gone = new AbortController();
    gone.abort();
    const b = bank({ sync: says("NOT_READY") });
    const read = await readOne(b.plaid, FULL, { signal: gone.signal });
    expect(b.events).toEqual([]);
    expect(read.connections[0].status).toBe("failed");
  });

  it("the signal goes with the call", async () => {
    const controller = new AbortController();
    let seen: unknown = null;
    const sync = async (_request: Obj, options: Obj) => {
      seen = options.signal;
      return { transactions_update_status: "NOT_READY" };
    };
    await readOne(bank({ sync }).plaid, FULL, { signal: controller.signal });
    expect(seen).toBe(controller.signal);
  });

  it("accounts only, with or without the Item read: never asked, and nothing about it in the log", async () => {
    const want = { accounts: true, transactions: false, recurring: false };
    for (const opts of [{ itemStatus: false, logOrigin: "chat" as const }, {}]) {
      const b = bank({ sync: says("NOT_READY") });
      const read = await readOne(b.plaid, want, opts);
      expect(read.accounts).toHaveLength(1);
      expect(b.started("sync")).toBe(0);
    }
    for (const line of logLines()) expect(line).not.toContain("history=");
  });

  it("the log line ends with the answer when there is one", async () => {
    for (const word of ["HISTORICAL_UPDATE_COMPLETE", "NOT_READY", "SOMETHING_NEW"]) {
      await readOne(bank({ sync: says(word) }).plaid);
    }
    const start =
      "[bank-read] idx=0 status=ok code=none pages=1 truncated=false pfc_v2=1 " +
      "pfc_other_version=0 recurring=ok streams=0 " +
      "stream_ccy=usd:0,other_iso:0,unofficial:0,none:0 item=ok last_update=present " +
      "inflow_streams=0 stream_pfc=0 history_days=11 " +
      "card_pay_out=depository:0,credit:0,other:0,none:0 " +
      "card_pay_in=depository:0,credit:0,other:0,none:0 " +
      "reads=1 upd_changed=0 upd_missing=0 item_failed=0 gave_up=no always_null=no";
    expect(logLines().filter((l) => l.startsWith("[bank-read]"))).toEqual([
      `${start} history=true`,
      `${start} history=false`,
      start,
    ]);
  });
});

// ---- the engine ----------------------------------------------------------------

async function realEngine() {
  return vi.importActual<typeof import("@sungwon0162/cf-engine")>("@sungwon0162/cf-engine");
}

describe("the engine's input", () => {
  it("carries true and false, and has no field when it is not known", async () => {
    const real = await realEngine();
    const got: unknown[] = [];
    for (const word of ["HISTORICAL_UPDATE_COMPLETE", "INITIAL_UPDATE_COMPLETE", "SOMETHING_NEW"]) {
      const input = toPackageInput(await readOne(bank({ sync: says(word) }).plaid), DATES);
      const months = real.analyzeCashFlow(input, {}).spendingMonthly as Obj;
      got.push([
        "historicalUpdateComplete" in input.connections[0],
        (input.connections[0] as Obj).historicalUpdateComplete,
        months.status === "unavailable" ? months.reason : months.status,
      ]);
    }
    expect(got).toEqual([
      [true, true, "insufficient_history"],
      [true, false, "history_incomplete"],
      [false, undefined, "insufficient_history"],
    ]);
  });
});

describe("history still coming, against the installed engine", () => {
  type Conn = {
    complete?: boolean;
    state?: "ok" | "failed";
    cutOff?: boolean;
    invalid?: number;
    received?: boolean;
    type?: "depository" | "credit" | "investment";
    /** Its account is a copy of the first connection's, which the engine keeps. */
    copy?: boolean;
  };

  function readOf(conns: Conn[]): BankRead {
    return {
      connections: conns.map((c, i) => ({
        itemId: `item-${i}`,
        institutionName: `Bank ${i}`,
        status: c.state ?? "ok",
      })),
      engineConnections: conns.map((c, i) => ({
        connectionKey: `c${i}`,
        state: c.state ?? "ok",
        lastSuccessfulUpdate: i === 0 ? "2026-11-11T04:00:00Z" : "2026-11-11T03:00:00Z",
        recurringRead: "empty" as const,
        transactionsTruncated: c.cutOff ?? false,
        earliestTransactionDate: c.received === false ? null : WINDOW.start,
        ...(c.complete === undefined ? {} : { historicalUpdateComplete: c.complete }),
        invalidTransactions: { duplicate: 0, invalid: c.invalid ?? 0 },
      })),
      accounts: conns.map((c, i) => ({
        accountId: `a${i}`,
        itemId: `item-${i}`,
        institutionName: `Bank ${i}`,
        name: `Account ${i}`,
        officialName: null,
        mask: "1111",
        type: c.type ?? "depository",
        subtype: "checking",
        currentCents: 1000,
        availableCents: 1000,
        limitCents: null,
        currency: "USD",
        balanceAsOf: null,
        fetchedAt: NOW,
        duplicateKey: c.copy || i === 0 ? "same" : `own-${i}`,
        connectionKey: `c${i}`,
      })),
      transactions: [],
      streams: [],
      incomeStreams: [],
    };
  }

  it("exactly the engine's own test for a complete history, less the false itself", async () => {
    const real = await realEngine();
    const incomplete = (read: BankRead) => {
      const answer = real.analyzeCashFlow(toPackageInput(read, DATES), {}) as Obj;
      const months = answer.spendingMonthly;
      const collapsed = collapsedAccountIds(answer);
      if (collapsed === null) throw new Error("the left-out accounts could not be read");
      return {
        yes: months.status === "unavailable" && months.reason === "history_incomplete",
        collapsed,
      };
    };
    const firsts: Conn[] = [{ complete: false }, { complete: true }, {}];
    const seconds: Conn[] = [];
    for (const complete of [true, false, undefined]) {
      for (const received of [true, false]) {
        for (const type of ["depository", "credit", "investment"] as const) {
          for (const fault of [{}, { state: "failed" as const }, { cutOff: true }, { invalid: 1 }]) {
            for (const copy of type === "depository" ? [false, true] : [false]) {
              seconds.push({ complete, received, type, copy, ...fault });
            }
          }
        }
      }
    }
    let importing = 0;
    let copies = 0;
    for (const first of firsts) {
      for (const second of seconds) {
        const conns = [first, second];
        const got = incomplete(readOf(conns));
        // The history is only still coming when it is incomplete as it is, and
        // complete once every false is taken away.
        const without = readOf(conns.map((c) => ({ ...c, complete: c.complete === false ? true : c.complete })));
        const expected = got.yes && !incomplete(without).yes;
        const name = JSON.stringify(conns);
        expect(historyStillImporting(readOf(conns), got.collapsed), name).toBe(expected);
        expect(historyStillImporting(readOf(conns), null), name).toBe(false);
        if (expected) importing += 1;
        if (got.collapsed.size > 0) copies += 1;
      }
    }
    // Both answers, and accounts left out as copies, are among the cases.
    expect(importing).toBeGreaterThan(0);
    expect(importing).toBeLessThan(firsts.length * seconds.length);
    expect(copies).toBeGreaterThan(0);
  });
});

// ---- the screens and the chat ----------------------------------------------------

async function summaryBody(): Promise<{ text: string; body: Obj }> {
  const res = await summaryPost(
    new Request("https://noor.test/api/finance/summary", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ includeTransactions: true }),
    }) as unknown as NextRequest
  );
  expect(res.status).toBe(200);
  const text = await res.text();
  return { text, body: JSON.parse(text) };
}

async function chatBlock(): Promise<string> {
  const now = new Date();
  const read = await getOwnAggregatesForChat(USER, { now, userToday: resolveToday(undefined, now) });
  expect(read.outcome).toBe("ok");
  return buildOwnAggregatesBlock(read.state);
}

/** What the screens and the chat say where the history decides it. */
async function said() {
  const { body } = await summaryBody();
  const response = parseFinanceSummaryResponse(body);
  const insights = parseSummaryInsights(body);
  const answer = planSheetAnswer(true, body);
  if (response === null || insights === null || answer.kind !== "loaded") {
    throw new Error("the body was refused");
  }
  const now = new Date();
  const view = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response });
  const money = dashboardMoney({
    view,
    response,
    planAccounts: parsePlanAccounts(body),
    nextAction: parseSummaryNextAction(body),
    timeZone: null,
    now,
  });
  if (money.kind !== "ready") throw new Error(`unexpected ${money.kind}`);
  const flow = cashFlowTab(view, insights);
  const spend = spendTab(view, response, null);
  if (flow.kind !== "ready" || spend.kind !== "ready") throw new Error("a tab was not ready");
  const sheet = planSheet(answer, null, now);
  return {
    status: response.connections[0].status,
    dashboard: money.status.line,
    cashFlow: flow.value.lines,
    spendChart: spendChart(insights).kind,
    spendNote: spend.value.periodNote,
    planTop: sheet.topNote,
    planGauges: sheet.gauges.map((g) => `${g.title}: ${g.kind === "figure" ? g.figure : g.line}`),
    chat: (await chatBlock()).split("\n").filter((l) => /^(Monthly|Safe to spend)/.test(l)),
  };
}

const COMPLETE = {
  status: "ok",
  dashboard: "$1,075.69 free to spend until Dec 1",
  cashFlow: [
    "Over the last 12 months, $4,200.00 came in each month and $1,931.07 went out.",
    "$2,268.93 was left over each month.",
    "$4,200.00 a month came from regular deposits.",
    "Other income was usually between $4,200.00 and $4,200.00 a month.",
    "Moves between your own accounts and card payments aren't counted as spending, and refunds are already taken off.",
  ],
  spendChart: "rows",
  spendNote: null,
  planTop: null,
  planGauges: [
    "Savings rate: 54%",
    "Cushion: 2.6 months",
    "Loan payments: No loan payments show up in these months.",
  ],
  chat: [
    "Monthly averages over 12 months (2025-11 to 2026-10): income $4,200.00, spending $1,931.07, left over $2,268.93",
    "Monthly spending by group:",
    "Safe to spend: $1,075.69 until 2026-12-01",
  ],
};

const COMING = {
  status: "ok",
  dashboard: "The transaction history isn't complete yet, so there is no spending number.",
  cashFlow: ["Not enough history yet."],
  spendChart: "not_enough_history",
  spendNote: "May not include every transaction from this period.",
  planTop: null,
  planGauges: [
    "Savings rate: Not enough history yet.",
    "Cushion: Not enough history yet.",
    "Loan payments: Not enough history yet.",
  ],
  chat: [
    "Monthly averages: not available this turn (not enough history yet)",
    "Monthly spending by group: not available this turn (not enough history yet)",
    "Safe to spend: not available this turn",
  ],
};

const PROBLEM = {
  status: "ok",
  dashboard: "The transaction history isn't complete yet, so there is no spending number.",
  cashFlow: ["Some of your bank data couldn't be used, so parts of this page are missing."],
  spendChart: "data_problem",
  spendNote: "May not include every transaction from this period.",
  planTop: "Some of your bank data couldn't be used, so parts of this page are missing.",
  planGauges: [
    "Savings rate: We couldn't work this out from your bank data.",
    "Cushion: We couldn't work this out from your bank data.",
    "Loan payments: We couldn't work this out from your bank data.",
  ],
  chat: [
    "Monthly averages: not available this turn",
    "Monthly spending by group: not available this turn",
    "Safe to spend: not available this turn",
  ],
};

describe("the sentences", () => {
  it("past transactions all sent", async () => {
    state.word = "HISTORICAL_UPDATE_COMPLETE";
    expect(await said()).toEqual(COMPLETE);
  });

  it("not known: the same as all sent", async () => {
    state.word = null;
    expect(await said()).toEqual(COMPLETE);
  });

  it("still coming: not enough history yet, and never a problem with the data", async () => {
    state.word = "INITIAL_UPDATE_COMPLETE";
    expect(await said()).toEqual(COMING);
  });

  it("still coming with a month received: the same", async () => {
    state.word = "INITIAL_UPDATE_COMPLETE";
    state.months = 1;
    expect(await said()).toEqual(COMING);
  });

  it("still coming and cut off as well: a problem with the data, as before", async () => {
    state.word = "INITIAL_UPDATE_COMPLETE";
    state.cutOff = true;
    expect(await said()).toEqual(PROBLEM);
  });
});

describe("nothing of the answer but its status word", () => {
  it("reaches the engine, the body, the chat or the log", async () => {
    state.word = "HISTORICAL_UPDATE_COMPLETE";
    const { text } = await summaryBody();
    const block = await chatBlock();
    expect(state.engineInputs).toHaveLength(2);
    const seen = [text, block, JSON.stringify(state.engineInputs), logLines().join("\n")];
    for (const part of seen) {
      expect(part.length).toBeGreaterThan(0);
      expect(part).not.toMatch(/SYNCED|987\.?65|HISTORICAL_UPDATE/);
    }
    // The screens are not told the word's meaning either.
    expect(text).not.toContain("historicalUpdateComplete");
  });
});
