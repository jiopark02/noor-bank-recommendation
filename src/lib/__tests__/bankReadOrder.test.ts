/**
 * What the finance engine is given when a bank updates while it is being read.
 *
 * The three callers that run the engine are executed: the finance summary
 * route, the deposit account route and the chat's figures read. The bank
 * adapter and the engine package are real; the token check, the database, the
 * Plaid client and the token decryption are faked. Only the clock is fake, and
 * the Plaid client moves it.
 *
 * Mutations and the test each one turns red:
 *   a caller giving the engine the clock from before the bank read
 *                                       -> "a bank that updates during the read", that caller
 *   a caller taking today from the clock after the bank read
 *                                       -> "midnight during the read", that caller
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
import { resolveToday } from "../plaidEngineAdapter";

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
