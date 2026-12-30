import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/finance/summary, executed.
 *
 * The real authenticateWithCause() runs; only the token verification under it, the
 * connection read, the Plaid client and the token crypto are faked.
 *
 * Mutations that turn this file red:
 *   - the auth check removed, or moved after the configuration check -> unauthenticated
 *   - a connection row (or its token) spread into the response      -> no token in body
 *   - a failed connection read answered as "no connections"         -> failed read
 *   - one row failing to decrypt answered 500 for every bank        -> "a row that will not decrypt"
 *   - every row failing to decrypt answered as banks failing        -> "every row failing to decrypt"
 *   - the empty-case wording changed                                -> no active connection
 *   - completeness not taken from the connection statuses           -> partial failure
 *   - a connection's last update sent before the engine contract,
 *     or for a bank that was not read                               -> "sends each bank's last update …",
 *                                                                      "a bank needing re-login …"
 *   - the instant written in the user's zone sent to the browser,
 *     or not given to the engine in that zone                       -> "sends each bank's last update …"
 *   - a bank's last update taken from its neighbour (the pairing
 *     shifted by one, or another connection's value used)           -> "pairs each bank with its own …"
 *   - a summary computed when no bank was read                      -> nothing read
 *   - the body's timeZone ignored, or today taken twice             -> user's today
 *   - the time zone value written to the log                        -> user's today / fallback
 *   - the list sent for any truthy includeTransactions, or always   -> "only when … exactly true"
 *   - the list read a second time                                   -> "the same Plaid calls …"
 *   - the engine's answer sent as is (input hash and other fields
 *     reaching the browser)                                         -> "returns accounts …"
 *   - an engine refusal answered through the generic error path, or
 *     its message (with the input value in it) logged               -> "the engine refuses …"
 *   - an engine answer missing a screen field sent as a summary     -> "the engine refuses …"
 *   - the app following the engine when every bank's recurring read
 *     was empty (recurring passed on as $0, or safe-to-spend shown
 *     because the engine said it could be)                          -> "the app's own decision"
 *   - an unreadable next step answered as a failed summary          -> "a next step that cannot be read"
 *   - a candidate sent whole, or any part of it beyond its kind
 *     and amount                                                    -> "only its kind and amount"
 *   - the next step, or its amount, written to the log              -> "is not written to the log"
 *   - the next step read from a candidate's place in the list,
 *     not from the picked id                                        -> "the candidate the picked id names"
 *   - a bank's institution id put into the response                 -> "a bank's institution id …"
 */

const PLAINTEXT = "access-sandbox-PLAINTEXT-TOKEN-7f3a";
const CIPHERTEXT = "v1:CIPHERTEXT-TOKEN-91bc";
const EMPTY_CASE = "No active bank connections found. Please connect a bank first.";

const state = {
  userId: "user-1" as string | null,
  plaidConfigured: true,
  connections: [] as Array<Record<string, unknown>> | null,
  failItems: {} as Record<string, string>,
  /** Per item id, what /item/get reports as the last update; absent means the default. */
  lastUpdate: {} as Record<string, unknown>,
  connectionReads: 0,
  connectionReadUserIds: [] as string[],
  plaidCalls: 0,
  decryptUserIds: [] as string[],
  transactionWindows: [] as Array<{ start: string; end: string }>,
  /** Every input the engine package was called with, in order. */
  engineInputs: [] as Array<Record<string, any>>,
  /** When set, the engine refuses the input with this EngineInputError message. */
  engineRefuses: null as string | null,
  /** When set, the engine answers this instead of computing. */
  engineAnswer: undefined as unknown,
  /** The profile of every engine call, in order, beside engineInputs. */
  engineProfiles: [] as Array<Record<string, unknown>>,
  /** The rows of user_engine_settings; the read applies its filters. */
  settingsRows: [] as Array<Record<string, unknown>>,
  /** When set, the settings read answers with this error. */
  settingsError: null as null | { code?: string; message: string },
  /** When true, no service-role client can be made for the settings read. */
  settingsClientFails: false,
  /** Every table the server client was asked for, and every filter given. */
  serverTables: [] as string[],
  settingsFilters: [] as Array<[string, unknown]>,
};

// The real engine runs; the wrapper records its input, and can make it refuse
// or answer something else.
vi.mock("@sungwon0162/cf-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sungwon0162/cf-engine")>();
  return {
    ...real,
    analyzeCashFlow: (input: Record<string, any>, profile: Record<string, unknown>) => {
      state.engineInputs.push(input);
      state.engineProfiles.push(profile);
      if (state.engineRefuses !== null) throw new real.EngineInputError(state.engineRefuses);
      if (state.engineAnswer !== undefined) return state.engineAnswer;
      return real.analyzeCashFlow(input as never, profile as never);
    },
  };
});

function plaidError(code: string): Error {
  const e = new Error("Request failed with status code 400") as Error & Record<string, unknown>;
  e.isAxiosError = true;
  e.response = { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } };
  return e;
}

vi.mock("@/lib/apiAuth", () => ({
  getAuthenticatedUserIdFromRequest: async () => state.userId,
  resolveRequestAuth: async () =>
    state.userId
      ? { ok: true, user: { id: state.userId } }
      : { ok: false, cause: "token_rejected" },
}));

// The server client answers one table, the stored engine settings, and
// applies the filters it is given, so a read without the user filter returns
// another person's row too. Any other table is a failed test.
vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    if (state.settingsClientFails) throw new Error("service-role key is not configured");
    return {
      from(table: string) {
        state.serverTables.push(table);
        if (table !== "user_engine_settings") {
          throw new Error(`server client must not read ${table} in this test`);
        }
        let rows = state.settingsRows.slice();
        let columns: string[] = [];
        const builder = {
          select(list: string) {
            columns = list.split(",");
            return builder;
          },
          eq(column: string, value: unknown) {
            state.settingsFilters.push([column, value]);
            rows = rows.filter((r) => r[column] === value);
            return builder;
          },
          then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
            const answer = state.settingsError
              ? { data: null, error: state.settingsError }
              : {
                  data: rows.map((r) => {
                    const out: Record<string, unknown> = {};
                    for (const c of columns) out[c] = r[c];
                    return out;
                  }),
                  error: null,
                };
            return Promise.resolve(answer).then(onFulfilled, onRejected);
          },
        };
        return builder;
      },
    };
  },
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => false,
  isSupabaseAdminConfigured: () => false,
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  getAllPlaidConnections: async (userId: string) => {
    state.connectionReads += 1;
    state.connectionReadUserIds.push(userId);
    return state.connections;
  },
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
  decryptPlaidAccessToken: (stored: string, userId: string) => {
    state.decryptUserIds.push(userId);
    if (!stored.startsWith(CIPHERTEXT)) throw new Error("decrypt failed");
    return PLAINTEXT + stored.slice(CIPHERTEXT.length);
  },
}));

/** "-1" for the first connection's token, and so on. */
function suffixOf(token: string): string {
  return token.slice(PLAINTEXT.length);
}
function itemOf(token: string): string {
  return "item" + suffixOf(token);
}

vi.mock("@/lib/plaid", () => ({
  isPlaidConfigured: () => state.plaidConfigured,
  plaidClient: {
    async itemGet(req: { access_token: string }) {
      state.plaidCalls += 1;
      const item = itemOf(req.access_token);
      const last = item in state.lastUpdate ? state.lastUpdate[item] : "2026-11-11T03:00:00Z";
      return {
        data: { status: { transactions: { last_successful_update: last } } },
      };
    },
    async accountsGet(req: { access_token: string }) {
      state.plaidCalls += 1;
      const failure = state.failItems[itemOf(req.access_token)];
      if (failure) throw plaidError(failure);
      const suffix = suffixOf(req.access_token);
      return {
        data: {
          accounts: [
            {
              account_id: "chk" + suffix,
              name: "Checking",
              official_name: null,
              mask: "1111",
              type: "depository",
              subtype: "checking",
              balances: { current: 1000, available: 900, limit: null, iso_currency_code: "USD" },
            },
          ],
        },
      };
    },
    async transactionsGet(req: { access_token: string; start_date: string; end_date: string }) {
      state.plaidCalls += 1;
      state.transactionWindows.push({ start: req.start_date, end: req.end_date });
      const suffix = suffixOf(req.access_token);
      return {
        data: {
          total_transactions: 2,
          transactions: [
            {
              transaction_id: "pay" + suffix,
              account_id: "chk" + suffix,
              amount: -2500,
              iso_currency_code: "USD",
              date: new Date().toISOString().slice(0, 10),
              pending: false,
              name: "Payroll",
              merchant_name: null,
              logo_url: null,
              category: [],
              personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES", version: "v2" },
            },
            {
              transaction_id: "food" + suffix,
              account_id: "chk" + suffix,
              amount: 40,
              iso_currency_code: "USD",
              date: new Date().toISOString().slice(0, 10),
              pending: false,
              name: "Grocer",
              merchant_name: "Grocer",
              logo_url: null,
              category: [],
              personal_finance_category: { primary: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_GROCERIES", version: "v2" },
            },
          ],
        },
      };
    },
    async transactionsRecurringGet() {
      state.plaidCalls += 1;
      return { data: { outflow_streams: [], inflow_streams: [] } };
    },
    async transactionsSync() {
      state.plaidCalls += 1;
      return { data: { transactions_update_status: "HISTORICAL_UPDATE_COMPLETE" } };
    },
  },
}));

function conn(n: number, over: Record<string, unknown> = {}) {
  return {
    access_token: `${CIPHERTEXT}-${n}`,
    item_id: `item-${n}`,
    institution_name: `Bank ${n}`,
    status: "active",
    user_id: "user-1",
    ...over,
  };
}

async function post(
  body: Record<string, unknown> = {}
): Promise<{ status: number; text: string; json: any }> {
  const { POST } = await import("../../app/api/finance/summary/route");
  const res = await POST(
    new Request("https://noor.test/api/finance/summary", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ userId: "someone-else", ...body }),
    }) as unknown as NextRequest
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}

beforeEach(() => {
  state.userId = "user-1";
  state.plaidConfigured = true;
  state.connections = [conn(1)];
  state.failItems = {};
  state.lastUpdate = {};
  state.connectionReads = 0;
  state.connectionReadUserIds = [];
  state.plaidCalls = 0;
  state.decryptUserIds = [];
  state.transactionWindows = [];
  state.engineInputs = [];
  state.engineRefuses = null;
  state.engineAnswer = undefined;
  state.engineProfiles = [];
  state.settingsRows = [];
  state.settingsError = null;
  state.settingsClientFails = false;
  state.serverTables = [];
  state.settingsFilters = [];
  vi.useRealTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/finance/summary — access", () => {
  it("answers 401 without a verified user, and reads nothing", async () => {
    state.userId = null;
    const res = await post();
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: "Unauthorized" });
    expect(state.connectionReads).toBe(0);
    expect(state.plaidCalls).toBe(0);
  });

  it("answers 401, not the configuration state, when Plaid is unconfigured", async () => {
    state.userId = null;
    state.plaidConfigured = false;
    const res = await post();
    expect(res.status).toBe(401);
  });

  it("answers 503 to a signed-in user when Plaid is unconfigured", async () => {
    state.plaidConfigured = false;
    const res = await post();
    expect(res.status).toBe(503);
    expect(state.plaidCalls).toBe(0);
  });

  it("uses the token's user id, not one in the body, to decrypt", async () => {
    await post();
    expect(state.connectionReadUserIds).toEqual(["user-1"]);
    expect(state.decryptUserIds).toEqual(["user-1"]);
  });
});

describe("POST /api/finance/summary — connection reads", () => {
  it("a failed connection read is a 500, not the empty case", async () => {
    state.connections = null;
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.text).not.toContain(EMPTY_CASE);
  });

  it("no active connection is the 404 the screens match on", async () => {
    state.connections = [conn(1, { status: "error" })];
    const res = await post();
    expect(res.status).toBe(404);
    expect(res.json.error).toBe(EMPTY_CASE);
  });

  it("a row that will not decrypt is that bank failing; the other banks are still answered", async () => {
    state.connections = [conn(1), { ...conn(2), access_token: "not-ciphertext" }];
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.connections).toEqual([
      {
        itemId: "item-1",
        institutionName: "Bank 1",
        status: "ok",
        lastSuccessfulUpdate: "2026-11-11T03:00:00Z",
      },
      { itemId: "item-2", institutionName: "Bank 2", status: "failed", lastSuccessfulUpdate: null },
    ]);
    expect(res.json.accounts.map((a: { accountId: string }) => a.accountId)).toEqual(["chk-1"]);
    expect(res.json.summary).not.toBeNull();
    // The engine is told the second bank was not read.
    expect(state.engineInputs[0].connections.map((c: { state: string }) => c.state)).toEqual([
      "ok",
      "failed",
    ]);
    expect(res.json.summary.coverage.safeToSpendShowable).toBe(false);
    // transactionsSync, itemGet, one transactions page, recurring, accountsGet
    // and itemGet again: the first bank only.
    expect(state.plaidCalls).toBe(6);
    expect(res.text).not.toContain("not-ciphertext");
  });

  it("every row failing to decrypt is a 500 for the whole request, with nothing sent to Plaid", async () => {
    state.connections = [
      { ...conn(1), access_token: "not-ciphertext-1" },
      { ...conn(2), access_token: "not-ciphertext-2" },
    ];
    const res = await post();
    expect(res.status).toBe(500);
    expect(state.plaidCalls).toBe(0);
  });
});

describe("POST /api/finance/summary — response", () => {
  it("returns accounts, the engine summary and statuses, and never a token", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(PLAINTEXT);
    expect(res.text).not.toContain(CIPHERTEXT);
    expect(res.text).not.toContain("access_token");
    // The engine's opaque keys stay on the server.
    expect(res.text).not.toMatch(/duplicateKey|connectionKey|[0-9a-f]{64}/);
    // Only the listed fields, some of which no screen reads yet: nothing else
    // the engine returns (its input hash included) reaches the browser.
    expect(res.text).not.toMatch(/inputHash|schemaVersion|movableAmount|dataIssues/);
    // Nor the parts of the answer the lists do not name: the cash indicator
    // itself (only its total is passed on, under a name of the app's own).
    expect(res.text).not.toMatch(/advice|monthlyFinances|specVersions|provenance|cashBalance\b/);
    expect(Object.keys(res.json.summary).sort()).toEqual(
      [
        "cashBalanceCents",
        "cashFlow",
        "coverage",
        "creditUtilization",
        "nextAction",
        "recurring",
        "safeToSpend",
      ]
    );
    // Safe-to-spend was not computed, so the engine's pick has no amount.
    expect(res.json.summary.nextAction).toEqual({
      reason: "data_incomplete",
      pick: { kind: "fix_connection", amountCents: null },
    });
    // Every bank's recurring read came back empty: recurring charges are
    // unknown, so safe-to-spend is not shown.
    expect(res.json.summary.coverage).toEqual({ safeToSpendShowable: false });
    expect(res.json.connections).toEqual([
      {
        itemId: "item-1",
        institutionName: "Bank 1",
        status: "ok",
        lastSuccessfulUpdate: "2026-11-11T03:00:00Z",
      },
    ]);
    expect(res.json.accounts[0]).toMatchObject({
      accountId: "chk-1",
      type: "depository",
      currentCents: 100000,
      availableCents: 90000,
    });
    // The display window's income and spending totals are drawn on no
    // screen, so they are not sent; only the window's completeness is.
    expect(res.json.summary.cashFlow).toEqual({ period: { completeness: "complete" } });
    // An empty stream list is unknown, not $0.
    expect(res.json.summary.recurring.totalMonthlyCents).toBeNull();
  });

  it("a bank's institution id is given to the engine, and is in neither the engine's answer nor the body", async () => {
    const real = await vi.importActual<typeof import("@sungwon0162/cf-engine")>(
      "@sungwon0162/cf-engine"
    );
    state.connections = [
      conn(1, { institution_id: "ins_SENTINEL_1" }),
      conn(2, { institution_id: "ins_SENTINEL_2" }),
    ];
    const cases: Array<[Record<string, string>, string[]]> = [
      [{}, ["ins_SENTINEL_1", "ins_SENTINEL_2"]],
      // A bank that was not read has no account to carry its id.
      [{ "item-2": "ITEM_LOGIN_REQUIRED" }, ["ins_SENTINEL_1"]],
    ];
    for (const [failItems, given] of cases) {
      state.failItems = failItems;
      state.engineInputs = [];
      state.engineProfiles = [];
      const res = await post({ includeTransactions: true });
      expect(res.status).toBe(200);
      expect(res.json.summary).not.toBeNull();
      expect(res.json.insights).not.toBeNull();
      expect(res.json.connections).toHaveLength(2);
      expect(res.json.transactions).toHaveLength(2 * given.length);
      expect(
        state.engineInputs[0].accounts.map((a: { institutionId: unknown }) => a.institutionId)
      ).toEqual(given);
      // The whole answer of the installed engine to the input it was given.
      const answer = JSON.stringify(
        real.analyzeCashFlow(state.engineInputs[0] as never, state.engineProfiles[0] as never)
      );
      for (const text of [answer, res.text]) {
        expect(text).not.toMatch(/ins_SENTINEL|institution_?id/i);
      }
    }
  });

  // Red if: the app's decision for an all-empty recurring read is dropped
  // and the summary follows whatever the engine answered.
  it("the app's own decision holds when every bank's recurring read was empty, whatever the engine says", async () => {
    // The engine's real answer to this read, changed in two places only: it
    // now says recurring charges come to $0 and safe-to-spend may be shown.
    await post();
    const real = await vi.importActual<typeof import("@sungwon0162/cf-engine")>(
      "@sungwon0162/cf-engine"
    );
    const answer = JSON.parse(
      JSON.stringify(real.analyzeCashFlow(state.engineInputs[0] as never, state.engineProfiles[0] as never))
    ) as Record<string, any>;
    answer.coverage.safeToSpendShowable = true;
    answer.recurring = { ...answer.recurring, totalMonthlyCents: 0, items: [] };
    state.engineAnswer = answer;

    const res = await post();
    expect(res.status).toBe(200);
    expect(state.engineInputs[1].connections.map((c: { recurringRead: string }) => c.recurringRead)).toEqual([
      "empty",
    ]);
    expect(res.json.summary.recurring).toEqual({ totalMonthlyCents: null, items: [] });
    expect(res.json.summary.coverage).toEqual({ safeToSpendShowable: false });
  });

  it("a bank needing re-login is reported with its item id and makes the period incomplete", async () => {
    state.connections = [conn(1), conn(2)];
    state.failItems = { "item-2": "ITEM_LOGIN_REQUIRED" };
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.connections).toEqual([
      {
        itemId: "item-1",
        institutionName: "Bank 1",
        status: "ok",
        lastSuccessfulUpdate: "2026-11-11T03:00:00Z",
      },
      {
        itemId: "item-2",
        institutionName: "Bank 2",
        status: "login_required",
        lastSuccessfulUpdate: null,
      },
    ]);
    expect(res.json.summary.cashFlow.period.completeness).toBe("unknown");
    expect(res.json.accounts.map((a: { accountId: string }) => a.accountId)).toEqual(["chk-1"]);
  });

  it("sends each bank's last update as the bank wrote it, gives the engine the same instant in the user's zone, and a value the engine refuses as null to both", async () => {
    state.connections = [conn(1), conn(2), conn(3), conn(4)];
    state.lastUpdate = {
      "item-1": "2026-11-11T03:00:00Z",
      "item-2": "2026-11-10T21:30:00-05:00",
      // No seconds: the engine's instant needs them.
      "item-3": "2026-11-11T03:00Z",
      "item-4": "",
    };
    const sent = ["2026-11-11T03:00:00Z", "2026-11-10T21:30:00-05:00", null, null];
    const lastUpdates = (list: Array<{ lastSuccessfulUpdate: unknown }>) => list.map((c) => c.lastSuccessfulUpdate);

    const zoned = await post({ timeZone: "America/Los_Angeles" });
    expect(zoned.status).toBe(200);
    expect(lastUpdates(zoned.json.connections)).toEqual(sent);
    expect(lastUpdates(state.engineInputs[0].connections)).toEqual([
      "2026-11-10T19:00:00-08:00",
      "2026-11-10T18:30:00-08:00",
      null,
      null,
    ]);

    // Without a usable zone, the engine is given what the bank wrote.
    state.engineInputs = [];
    const plain = await post();
    expect(plain.status).toBe(200);
    expect(lastUpdates(plain.json.connections)).toEqual(sent);
    expect(lastUpdates(state.engineInputs[0].connections)).toEqual(sent);
  });

  it("pairs each bank with its own last update when a bank in the middle was not read", async () => {
    state.lastUpdate = {
      "item-1": "2026-11-21T03:00:00Z",
      "item-2": "2026-11-22T03:00:00Z",
      "item-3": "2026-11-23T03:00:00Z",
    };
    const middleNotRead = [
      // The bank's own read fails: its Item still reports an update.
      () => {
        state.connections = [conn(1), conn(2), conn(3)];
        state.failItems = { "item-2": "INTERNAL_SERVER_ERROR" };
      },
      // The bank's token will not decrypt: nothing is asked of Plaid for it.
      () => {
        state.connections = [conn(1), { ...conn(2), access_token: "not-ciphertext" }, conn(3)];
        state.failItems = {};
      },
    ];
    for (const arrange of middleNotRead) {
      arrange();
      const res = await post();
      expect(res.status).toBe(200);
      expect(
        res.json.connections.map((c: { itemId: string; status: string; lastSuccessfulUpdate: unknown }) => [
          c.itemId,
          c.status,
          c.lastSuccessfulUpdate,
        ])
      ).toEqual([
        ["item-1", "ok", "2026-11-21T03:00:00Z"],
        ["item-2", "failed", null],
        ["item-3", "ok", "2026-11-23T03:00:00Z"],
      ]);
    }
  });

  it("counts dates from the user's today when the request names a usable time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T05:00:00Z"));
    vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await post({ timeZone: "America/Los_Angeles" });
    expect(res.status).toBe(200);
    // One today for the read window, the cash-flow period and every date the
    // engine works out.
    expect(state.transactionWindows).toEqual([{ start: "2025-10-10", end: "2026-11-10" }]);
    expect(state.engineInputs).toHaveLength(1);
    expect(state.engineInputs[0]).toMatchObject({
      now: "2026-11-11T05:00:00.000Z",
      today: "2026-11-10",
      dateBasis: "user_time_zone",
      readWindow: { start: "2025-10-10", end: "2026-11-10" },
      period: { start: "2026-08-13", end: "2026-11-10" },
    });

    const logged = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => c.map(String).join(" "))
      .join("\n");
    expect(logged).toContain("[finance-summary] date_basis=user");
    expect(logged).not.toMatch(/Los_Angeles|America/);
    // Nor on any other log level, nor in the answer.
    for (const method of [console.info, console.warn, console.error]) {
      const calls = (method as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((c) => c.map(String).join(" ")).join("\n")).not.toMatch(/Los_Angeles|America/);
    }
    expect(res.text).not.toMatch(/Los_Angeles|America/);
  });

  it("falls back to the UTC date, and says so, for a missing or unusable time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T05:00:00Z"));
    for (const body of [{}, { timeZone: "Mars/Base" }, { timeZone: 42 }]) {
      state.transactionWindows = [];
      state.engineInputs = [];
      (console.log as unknown as { mockClear: () => void }).mockClear();
      const res = await post(body);
      expect(res.status).toBe(200);
      expect(state.transactionWindows).toEqual([{ start: "2025-10-11", end: "2026-11-11" }]);
      expect(state.engineInputs[0]).toMatchObject({
        today: "2026-11-11",
        dateBasis: "utc",
        readWindow: { start: "2025-10-11", end: "2026-11-11" },
      });
      const logged = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .map((c) => c.map(String).join(" "))
        .join("\n");
      expect(logged).toContain("[finance-summary] date_basis=utc_fallback");
      expect(logged).not.toContain("Mars");
    }
  });

  // Source probe: a second clock read or a second resolveToday could put two
  // different todays into one answer at midnight.
  it("reads the clock and decides today once", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../app/api/finance/summary/route.ts", import.meta.url)),
      "utf8"
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(source.match(/\bresolveToday\(/g) ?? []).toHaveLength(1);
    expect(source.match(/\bnew Date\(/g) ?? []).toHaveLength(1);
    expect(source.match(/\bDate\.now\(/g) ?? []).toHaveLength(0);
  });

  it("returns the display window's transactions from the same read, for the list", async () => {
    const res = await post({ includeTransactions: true });
    expect(res.status).toBe(200);
    expect(res.json.transactions.map((t: { transactionId: string }) => t.transactionId)).toEqual([
      "pay-1",
      "food-1",
    ]);
    expect(res.json.transactions[1]).toMatchObject({
      accountId: "chk-1",
      amountCents: 4000,
      name: "Grocer",
      merchantName: "Grocer",
    });
    expect(res.json.transactions[0]).not.toHaveProperty("merchantEntityId");
  });

  it("with no bank read there is no summary, only the statuses", async () => {
    state.connections = [conn(1), conn(2)];
    state.failItems = { "item-1": "ITEM_LOGIN_REQUIRED", "item-2": "ITEM_LOGIN_REQUIRED" };
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary).toBeNull();
    expect(res.json.accounts).toEqual([]);
    expect(res.json).not.toHaveProperty("transactions");
    expect(res.json.connections.map((c: { itemId: string }) => c.itemId)).toEqual([
      "item-1",
      "item-2",
    ]);

    // Asked for, the list is there and empty.
    const asked = await post({ includeTransactions: true });
    expect(asked.status).toBe(200);
    expect(asked.json.summary).toBeNull();
    expect(asked.json.transactions).toEqual([]);
  });

  it("sends the transaction list only when includeTransactions is exactly true", async () => {
    for (const body of [
      {},
      { includeTransactions: false },
      { includeTransactions: "true" },
      { includeTransactions: 1 },
      { includeTransactions: null },
    ]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(res.json, JSON.stringify(body)).not.toHaveProperty("transactions");
      // The figures are there either way.
      expect(res.json.summary.cashFlow.period.completeness, JSON.stringify(body)).toBe("complete");
    }
    const asked = await post({ includeTransactions: true });
    expect(asked.json.transactions).toHaveLength(2);
  });

  it("makes the same Plaid calls with or without the list", async () => {
    await post();
    const without = { calls: state.plaidCalls, windows: state.transactionWindows.slice() };
    state.plaidCalls = 0;
    state.transactionWindows = [];
    await post({ includeTransactions: true });
    expect(state.plaidCalls).toBe(without.calls);
    expect(state.transactionWindows).toEqual(without.windows);
  });
});

/*
 * The next step the engine picked. Each case starts from the engine's real
 * answer to the default read and changes only its advice.
 */
describe("POST /api/finance/summary — the next step", () => {
  const UNREADABLE = "[finance-engine] next_action=unreadable";
  const PICKED = { pick: "pay_card:card:acct-SECRET", reason: "best" };

  async function realAnswer(): Promise<Record<string, any>> {
    state.engineAnswer = undefined;
    state.engineInputs = [];
    state.engineProfiles = [];
    await post();
    const real = await vi.importActual<typeof import("@sungwon0162/cf-engine")>(
      "@sungwon0162/cf-engine"
    );
    return JSON.parse(
      JSON.stringify(real.analyzeCashFlow(state.engineInputs[0] as never, state.engineProfiles[0] as never))
    ) as Record<string, any>;
  }

  function candidate(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: "pay_card:card:acct-SECRET",
      kind: "pay_card",
      entity: { kind: "obligation", id: "card:acct-SECRET" },
      amountCents: 123457,
      basis: "measured_card_interest",
      valueTier: "surplus",
      comparableCents: 77,
      suppressed: null,
      provenance: { source: "measured_transactions", asOf: null },
      assumptions: ["some_assumption"],
      measuredAprBp: 2399,
      destination: "sav-SECRET",
      ...over,
    };
  }

  function clearLogs(): void {
    for (const method of [console.log, console.warn, console.error]) {
      (method as unknown as { mockClear: () => void }).mockClear();
    }
  }

  function logged(): string[] {
    const lines: string[] = [];
    for (const method of [console.log, console.warn, console.error]) {
      const calls = (method as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      for (const call of calls) lines.push(call.map(String).join(" "));
    }
    return lines;
  }

  it("sends only its kind and amount, with the engine's reason", async () => {
    const answer = await realAnswer();
    answer.advice = { ...answer.advice, ...PICKED, candidates: [candidate()] };
    state.engineAnswer = answer;
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary.nextAction).toEqual({
      reason: "best",
      pick: { kind: "pay_card", amountCents: 123457 },
    });
    expect(res.text).not.toMatch(/advice|provenance/);
    expect(res.text).not.toMatch(
      /candidates|policy|basis|valueTier|comparableCents|suppressed|assumptions|entity|measuredAprBp|destination/
    );
    // A candidate's id can carry an account id; neither it nor any other id
    // the candidate names is sent.
    expect(res.text).not.toMatch(/SECRET|pay_card:/);
  });

  // Red if: the candidate is taken by its place in the list instead of by
  // the picked id. Neither candidate is held back, so no other check stands
  // in for this one.
  it("is the candidate the picked id names, wherever it sits among the candidates", async () => {
    const first = candidate({ id: "move_to_emergency:hh", kind: "move_to_emergency", amountCents: 50001 });
    const second = candidate({ id: "pay_card:card:acct-SECRET", kind: "pay_card", amountCents: 123457 });
    expect(first.suppressed).toBeNull();
    expect(second.suppressed).toBeNull();

    const answer = await realAnswer();
    answer.advice = { ...answer.advice, pick: second.id, reason: "best", candidates: [first, second] };
    state.engineAnswer = answer;
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary.nextAction).toEqual({
      reason: "best",
      pick: { kind: "pay_card", amountCents: 123457 },
    });

    // The same two the other way round, picking the one that is now last.
    answer.advice = { ...answer.advice, pick: first.id, reason: "best", candidates: [second, first] };
    state.engineAnswer = answer;
    const swapped = await post();
    expect(swapped.json.summary.nextAction).toEqual({
      reason: "best",
      pick: { kind: "move_to_emergency", amountCents: 50001 },
    });
  });

  it("is not written to the log", async () => {
    const answer = await realAnswer();
    answer.advice = { ...answer.advice, ...PICKED, candidates: [candidate()] };
    state.engineAnswer = answer;
    clearLogs();
    const res = await post();
    expect(res.status).toBe(200);
    const text = logged().join("\n");
    expect(text).toContain("[finance-summary] date_basis=");
    expect(text).not.toMatch(/123457|pay_card|SECRET|next_action/);
  });

  it("nothing picked is sent as no pick", async () => {
    const answer = await realAnswer();
    answer.advice = { ...answer.advice, pick: null, reason: "nothing_to_do", candidates: [] };
    state.engineAnswer = answer;
    clearLogs();
    const res = await post();
    expect(res.json.summary.nextAction).toEqual({ reason: "nothing_to_do", pick: null });
    expect(logged().join("\n")).not.toContain(UNREADABLE);
  });

  // Red if: an advice that cannot be read fails the whole summary, or is
  // passed on as it came.
  it("a next step that cannot be read is sent as null, and the figures are sent as they are", async () => {
    const good = await post();
    expect(good.status).toBe(200);
    type Answer = Record<string, any>;
    const broken: Array<[string, (answer: Answer) => void]> = [
      [
        "no advice",
        (a) => {
          delete a.advice;
        },
      ],
      [
        "advice not an object",
        (a) => {
          a.advice = "best";
        },
      ],
      [
        "an unknown reason",
        (a) => {
          a.advice = { ...PICKED, reason: "brand_new_reason", candidates: [candidate()] };
        },
      ],
      [
        "the picked id names no candidate",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate({ id: "other" })] };
        },
      ],
      [
        "the picked id names two candidates",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate(), candidate()] };
        },
      ],
      [
        "an unknown kind",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate({ kind: "brand_new_kind" })] };
        },
      ],
      [
        "an amount that is not whole cents",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate({ amountCents: 10.5 })] };
        },
      ],
      [
        "an amount that is a string",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate({ amountCents: "123457" })] };
        },
      ],
      [
        "a picked candidate marked as held back",
        (a) => {
          a.advice = { ...PICKED, candidates: [candidate({ suppressed: "snoozed" })] };
        },
      ],
      [
        "nothing picked under a reason that says something was",
        (a) => {
          a.advice = { pick: null, reason: "best", candidates: [] };
        },
      ],
      [
        "candidates not a list",
        (a) => {
          a.advice = { ...PICKED, candidates: {} };
        },
      ],
    ];
    for (const [name, change] of broken) {
      const answer = await realAnswer();
      change(answer);
      state.engineAnswer = answer;
      clearLogs();
      const res = await post();
      expect(res.status, name).toBe(200);
      expect(res.json.summary.nextAction, name).toBeNull();
      expect({ ...res.json.summary, nextAction: null }, name).toEqual({
        ...good.json.summary,
        nextAction: null,
      });
      const about = logged().filter((line) => line.indexOf("next_action") >= 0);
      expect(about, name).toEqual([UNREADABLE]);
      expect(res.text, name).not.toMatch(/SECRET|123457|brand_new/);
    }
  });
});

describe("POST /api/finance/summary — the engine refuses or answers oddly", () => {
  beforeEach(() => {
    (console.error as unknown as { mockClear: () => void }).mockClear();
  });

  function errorLines(): string[] {
    return (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
      c.map((v) => (v instanceof Error ? `<Error ${v.message}>` : String(v))).join(" ")
    );
  }

  it("a refused input is a fixed 500, logged as a code with no value from the input", async () => {
    state.engineRefuses = "date 2026-99-99";
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.json).toEqual({
      error: "We couldn't compute your summary right now.",
      code: "ENGINE_INPUT_REJECTED",
    });
    const lines = errorLines();
    expect(lines).toEqual(["[finance-summary] engine_input_error code=invalid_date"]);
    expect(res.text).not.toContain("2026-99-99");
  });

  it("a refusal naming a field is logged under the engine's code, without the field name", async () => {
    state.engineRefuses = "missing balanceAsOf";
    await post();
    expect(errorLines()).toEqual(["[finance-summary] engine_input_error code=invalid_shape"]);
  });

  it("a refusal message carrying values is logged under the engine's code only", async () => {
    state.engineRefuses = "acct 12345 owes 678.90";
    const res = await post();
    expect(errorLines()).toEqual(["[finance-summary] engine_input_error code=invalid_shape"]);
    expect(errorLines().join("\n") + res.text).not.toContain("12345");
  });

  it("an answer without a field the screens read is a fixed 500, not a partial summary", async () => {
    state.engineAnswer = { dataIssues: [] };
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.json.code).toBe("ENGINE_OUTPUT_UNEXPECTED");
    expect(errorLines()).toEqual(["[finance-summary] engine_output_unexpected"]);
  });
});

/*
 * Any other error reaching the route's last catch: only the error's name is
 * logged, and the answer is still the one handlePlaidError gives.
 *
 * Mutations that turn this block red:
 *   - the error object (or its message) written to the log    -> "logs only the name"
 *   - the name logged as it is, whatever its shape            -> "a name outside the logged shape"
 */
describe("POST /api/finance/summary — any other error", () => {
  const SENTINEL = "SENTINEL-acct-4417-balance-1234.56";

  beforeEach(() => {
    (console.error as unknown as { mockClear: () => void }).mockClear();
  });

  function errorCalls(): unknown[][] {
    return (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  }

  /** A connection row whose status cannot be read: reading it throws `thrown()`. */
  function throwingRow(thrown: () => unknown): Record<string, unknown> {
    return {
      ...conn(1),
      get status(): unknown {
        throw thrown();
      },
    };
  }

  it("logs only the name, never the error object or its message, and answers as before", async () => {
    state.connections = [throwingRow(() => new RangeError("x " + SENTINEL))];
    const res = await post();
    const calls = errorCalls();
    const lines = calls.map((c) => c.map(String).join(" "));
    expect(lines).toContain("[finance-summary] unexpected error=RangeError");
    for (const call of calls) {
      for (const arg of call) {
        expect(arg instanceof Error).toBe(false);
        expect(typeof arg === "object" && arg !== null).toBe(false);
      }
    }
    expect(lines.join("\n")).not.toContain(SENTINEL);
    expect(res.text).not.toContain(SENTINEL);
    // The answer is handlePlaidError's for the same error.
    const { handlePlaidError } = await import("@/lib/plaidApiUtils");
    const expected = handlePlaidError(new RangeError("x " + SENTINEL));
    expect(res.status).toBe(expected.status);
    expect(res.json).toEqual(await expected.json());
  });

  it("a name outside the logged shape is logged as other", async () => {
    state.connections = [throwingRow(() => ({ name: "bad name 123", message: SENTINEL }))];
    await post();
    const lines = errorCalls().map((c) => c.map(String).join(" "));
    expect(lines).toContain("[finance-summary] unexpected error=other");
    expect(lines.join("\n")).not.toContain("bad name 123");
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });
});

/*
 * The safety floor the user stored: read once for the verified user, handed
 * to the engine as the user's own, and never replaced by the engine's default
 * when it could not be read.
 *
 * Mutations that turn this block red:
 *   - the route running the engine on an empty profile whatever is
 *     stored                                              -> "hands the engine the stored floor"
 *   - the read made by an id from the body, or unfiltered  -> "hands the engine the stored floor"
 *   - the date the floor was set taken in UTC whatever the
 *     request's zone                                      -> "dates it on the request's calendar"
 *   - a failed read answered by computing with the default -> "a failed read"
 *   - the error's message, or the stored amount, logged    -> "a failed read", "a row that cannot be used"
 *   - a row that cannot be used read as nothing stored     -> "a row that cannot be used"
 */
describe("POST /api/finance/summary — the stored safety floor", () => {
  beforeEach(() => {
    (console.error as unknown as { mockClear: () => void }).mockClear();
  });

  function errorLines(): string[] {
    return (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
      c.map((v) => (v instanceof Error ? `<Error ${v.message}>` : String(v))).join(" ")
    );
  }

  function stored(userId: string, cents: unknown, updatedAt: unknown = "2026-11-01T09:00:00+00:00") {
    return { user_id: userId, cushion_floor_cents: cents, updated_at: updatedAt };
  }

  it("with nothing stored, runs the engine on a profile with no cushion key", async () => {
    // Another person's row is not the user's.
    state.settingsRows = [stored("someone-else", 30000)];
    const res = await post();
    expect(res.status).toBe(200);
    expect(state.serverTables).toEqual(["user_engine_settings"]);
    expect(state.engineProfiles).toEqual([{}]);
    expect("cushionFloorCents" in state.engineProfiles[0]).toBe(false);
  });

  it("hands the engine the stored floor of the verified user, read once", async () => {
    state.settingsRows = [stored("someone-else", 99900), stored("user-1", 30000)];
    // The body names another user and a floor of its own; neither is read.
    const res = await post({
      cushionFloorCents: 1,
      profile: { cushionFloorCents: { value: 1, source: "user", asOf: null } },
    });
    expect(res.status).toBe(200);
    expect(state.serverTables).toEqual(["user_engine_settings"]);
    expect(state.settingsFilters).toEqual([["user_id", "user-1"]]);
    expect(state.engineProfiles).toEqual([
      { cushionFloorCents: { value: 30000, source: "user", asOf: "2026-11-01" } },
    ]);
    expect(state.engineInputs).toHaveLength(1);
    // Nothing of the body's floor reached the engine's input either.
    expect(JSON.stringify(state.engineInputs[0])).not.toContain("cushionFloorCents");
  });

  it("dates it on the request's calendar, and never later than today", async () => {
    vi.useFakeTimers();
    // 05:00 UTC on the 11th: still the 10th in Los Angeles.
    vi.setSystemTime(new Date("2026-11-11T05:00:00Z"));
    // Set at 02:00 UTC on the 11th: the 10th in Los Angeles, the 11th in UTC.
    state.settingsRows = [stored("user-1", 50000, "2026-11-11T02:00:00.123456+00:00")];
    expect((await post({ timeZone: "America/Los_Angeles" })).status).toBe(200);
    expect((await post()).status).toBe(200);
    // Set at 09:00 UTC on the 11th, which the request's clock has not reached:
    // the 11th in Los Angeles too, a day after that request's today.
    state.settingsRows = [stored("user-1", 50000, "2026-11-11T09:00:00+00:00")];
    expect((await post({ timeZone: "America/Los_Angeles" })).status).toBe(200);
    expect(state.engineProfiles.map((p) => (p.cushionFloorCents as { asOf: string }).asOf)).toEqual([
      "2026-11-10",
      "2026-11-11",
      "2026-11-10",
    ]);
  });

  it("dates a past setting on the request's calendar when the two calendars give different days", async () => {
    vi.useFakeTimers();
    // 05:00 UTC on the 12th: the 11th in Los Angeles.
    vi.setSystemTime(new Date("2026-11-12T05:00:00Z"));
    // Set at 02:00 UTC on the 11th: the 10th in Los Angeles, the 11th in UTC.
    // Both are before either request's today, so neither date is limited to it.
    state.settingsRows = [stored("user-1", 50000, "2026-11-11T02:00:00.123456+00:00")];
    expect((await post({ timeZone: "America/Los_Angeles" })).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(state.engineProfiles.map((p) => (p.cushionFloorCents as { asOf: string }).asOf)).toEqual([
      "2026-11-10",
      "2026-11-11",
    ]);
  });

  it("a failed read is a fixed 503 with no bank read and no engine run", async () => {
    state.settingsError = { code: "42501", message: "permission denied for table: SECRET-DETAIL" };
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "We couldn't compute your summary right now.",
      code: "ENGINE_SETTINGS_UNAVAILABLE",
    });
    expect(state.plaidCalls).toBe(0);
    expect(state.decryptUserIds).toEqual([]);
    expect(state.engineInputs).toHaveLength(0);
    expect(errorLines()).toEqual(["[finance-summary] settings_read_failed code=42501"]);
    expect(res.text).not.toContain("SECRET-DETAIL");
  });

  it("a server client that cannot be made is the same 503", async () => {
    state.settingsClientFails = true;
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.json.code).toBe("ENGINE_SETTINGS_UNAVAILABLE");
    expect(state.plaidCalls).toBe(0);
    expect(state.engineInputs).toHaveLength(0);
    expect(errorLines()).toEqual(["[finance-summary] settings_read_failed code=client_unavailable"]);
  });

  it("a row that cannot be used is the same 503, never the engine's default", async () => {
    const unusable: Array<[Record<string, unknown>, string]> = [
      [stored("user-1", -1), "bad_row"],
      [stored("user-1", 1.5), "bad_row"],
      [stored("user-1", 1000000001), "bad_row"],
      [stored("user-1", "30000"), "bad_row"],
      [stored("user-1", 30000, null), "bad_row"],
      [stored("user-1", 30000, "not a time"), "updated_at"],
    ];
    for (const [row, code] of unusable) {
      (console.error as unknown as { mockClear: () => void }).mockClear();
      state.settingsRows = [row];
      const res = await post();
      expect(res.status, JSON.stringify(row)).toBe(503);
      expect(res.json.code).toBe("ENGINE_SETTINGS_UNAVAILABLE");
      expect(errorLines()).toEqual([`[finance-summary] settings_read_failed code=${code}`]);
    }
    expect(state.plaidCalls).toBe(0);
    expect(state.engineInputs).toHaveLength(0);
  });

  it("is not read before the user is verified, nor for a user with no active bank", async () => {
    state.userId = null;
    expect((await post()).status).toBe(401);
    state.userId = "user-1";
    state.connections = [];
    const res = await post();
    expect(res.status).toBe(404);
    expect(res.json.error).toBe(EMPTY_CASE);
    expect(state.serverTables).toEqual([]);
  });

  it("is read even when no bank can be read, and its failure is still the 503", async () => {
    state.failItems = { "item-1": "ITEM_LOGIN_REQUIRED" };
    const read = await post();
    expect(read.status).toBe(200);
    expect(read.json.summary).toBeNull();
    expect(state.serverTables).toEqual(["user_engine_settings"]);
    state.settingsError = { code: "PGRST301", message: "x" };
    expect((await post()).status).toBe(503);
  });
});

/*
 * The insights, read from the same engine answer as the summary.
 *
 * Mutations that turn this block red:
 *   - an engine indicator, or any field of one, sent as it came  -> "nothing of the engine's own"
 *   - an engine reason sent as a section's missing reason        -> "nothing of the engine's own"
 *   - a stream id, or an account id other than a card's, sent    -> "only card account ids"
 *   - a section that cannot be read failing the summary, or sent
 *     as anything but a data problem                             -> "a section that cannot be read"
 *   - insights that cannot be built failing the summary, logged
 *     with one line for both causes, or with anything of the
 *     error beyond its name                                      -> "whose building throws", "do not fit"
 *   - a section sent with a value while a bank was not read      -> "one bank was not read"
 *   - the engine run a second time for the insights              -> "one engine run"
 *   - a key added to the summary, or the insights put inside it  -> "the summary as it was"
 */
describe("POST /api/finance/summary — the insights", () => {
  const ENGINE_WORDS =
    /status|reason|minHistoryDays|p25|median|p75|excluded|betweenAccounts|spendingMonthly|incomeIrregular|incomeMonthlyRegular|adviceInputs|insufficient_history|history_incomplete|no_income|card_interest_history_short|streamId/;
  const APP_MISSING = ["not_enough_history", "data_problem", "not_applicable"];

  function clearLogs(): void {
    for (const method of [console.log, console.warn, console.error]) {
      (method as unknown as { mockClear: () => void }).mockClear();
    }
  }

  function logged(): string[] {
    const lines: string[] = [];
    for (const method of [console.log, console.warn, console.error]) {
      const calls = (method as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      for (const call of calls) lines.push(call.map(String).join(" "));
    }
    return lines;
  }

  async function real() {
    return vi.importActual<typeof import("@sungwon0162/cf-engine")>("@sungwon0162/cf-engine");
  }

  /** The engine's real answer to the default read. */
  async function realAnswer(): Promise<Record<string, any>> {
    state.engineAnswer = undefined;
    state.engineInputs = [];
    state.engineProfiles = [];
    await post();
    const engine = await real();
    return JSON.parse(
      JSON.stringify(engine.analyzeCashFlow(state.engineInputs[0] as never, state.engineProfiles[0] as never))
    ) as Record<string, any>;
  }

  /**
   * The engine's real answer to the input the route built, with a year of
   * history on its checking account and a card added, so every section the
   * history decides has a value to send.
   */
  async function yearAnswer(): Promise<Record<string, any>> {
    state.engineAnswer = undefined;
    state.engineInputs = [];
    state.engineProfiles = [];
    await post();
    const input = JSON.parse(JSON.stringify(state.engineInputs[0])) as Record<string, any>;
    const end = Date.parse(`${input.today}T00:00:00Z`);
    const day = (d: number) => new Date(end - d * 86400000).toISOString().slice(0, 10);
    const t = (id: string, accountId: string, amountCents: number, d: number, pfc: [string, string]) => ({
      transactionId: id,
      accountId,
      amountCents,
      currency: "USD",
      date: day(d),
      pending: false,
      pfcPrimary: pfc[0],
      pfcDetailed: pfc[1],
      legacyCategory: [],
      merchantEntityId: null,
    });
    const transactions: Array<Record<string, unknown>> = [];
    for (let d = 0; d < 390; d += 7) {
      transactions.push(t(`food-${d}`, "chk-1", 6000, d, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]));
      if (d % 14 === 0) {
        transactions.push(t(`pay-${d}`, "chk-1", -150000, d, ["INCOME", "INCOME_SALARY"]));
      }
    }
    for (let d = 5; d < 390; d += 30) {
      transactions.push(t(`int-${d}`, "card-1", 1500, d, ["BANK_FEES", "BANK_FEES_INTEREST_CHARGE"]));
      transactions.push(t(`cardpay-${d}`, "chk-1", 20000, d, ["LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"]));
      transactions.push(t(`move-${d}`, "chk-1", 10000, d, ["TRANSFER_OUT", "TRANSFER_OUT_SAVINGS"]));
    }
    input.transactions = transactions;
    input.accounts.push({
      accountId: "card-1",
      type: "credit",
      subtype: "credit card",
      currentCents: 30000,
      availableCents: null,
      limitCents: 200000,
      currency: "USD",
      balanceAsOf: null,
      duplicateKey: null,
      connectionKey: input.accounts[0].connectionKey,
    });
    input.connections[0].earliestTransactionDate = day(385);
    const engine = await real();
    return JSON.parse(JSON.stringify(engine.analyzeCashFlow(input as never, state.engineProfiles[0] as never))) as Record<string, any>;
  }

  /** Every [path, value] under a key in `node`, at any depth. */
  function entries(node: unknown, at = "insights"): Array<[string, unknown]> {
    if (Array.isArray(node)) return node.flatMap((v, i) => entries(v, `${at}[${i}]`));
    if (node === null || typeof node !== "object") return [];
    const out: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out.push([`${at}.${key}`, value]);
      out.push(...entries(value, `${at}.${key}`));
    }
    return out;
  }

  it("sends nothing of the engine's own: no field name, indicator or reason of it", async () => {
    const answer = await yearAnswer();
    // The answer has the history to give these sections values, so anything
    // passed on as it came would show below.
    expect(answer.spendingMonthly.status).toBe("available");
    expect(answer.monthlyFinances.status).toBe("available");
    expect(answer.adviceInputs.cardInterest).toHaveLength(1);
    state.engineAnswer = answer;
    state.engineInputs = [];
    const res = await post();
    expect(res.status).toBe(200);
    const insights = res.json.insights;
    expect(insights.monthlyFlow.months.value.length).toBeGreaterThan(0);
    expect(insights.monthlyFlow.average.missing).toBeNull();
    expect(insights.cardInterest.value).toHaveLength(1);
    expect(JSON.stringify(insights)).not.toMatch(ENGINE_WORDS);
    // Every missing reason is one of the app's own.
    for (const [path, value] of entries(insights)) {
      if (/\.(missing|monthsMissing)$/.test(path) && value !== null) {
        expect(APP_MISSING, path).toContain(value);
      }
    }
    // The checks the response already holds, over the whole body with the insights in it.
    expect(res.text).not.toContain(PLAINTEXT);
    expect(res.text).not.toContain(CIPHERTEXT);
    expect(res.text).not.toMatch(/duplicateKey|connectionKey|[0-9a-f]{64}/);
    expect(res.text).not.toMatch(/inputHash|schemaVersion|movableAmount|dataIssues/);
    expect(res.text).not.toMatch(/advice|monthlyFinances|specVersions|provenance|cashBalance\b/);
  });

  it("sends only the app's missing reasons for the default read too", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.insights.monthlyFlow.months).toEqual({ value: null, missing: "not_enough_history" });
    expect(JSON.stringify(res.json.insights)).not.toMatch(ENGINE_WORDS);
    for (const [path, value] of entries(res.json.insights)) {
      if (/\.(missing|monthsMissing)$/.test(path) && value !== null) {
        expect(APP_MISSING, path).toContain(value);
      }
    }
  });

  it("carries only card account ids, and only on the cards' interest", async () => {
    state.engineAnswer = await yearAnswer();
    // One recurring deposit on the checking account, for this request only, so
    // the deposits section has a value that an id could ride along with.
    const { plaidClient } = await import("@/lib/plaid");
    const recurring = vi.spyOn(plaidClient, "transactionsRecurringGet").mockImplementation(
      async () =>
        ({
          data: {
            outflow_streams: [],
            inflow_streams: [
              {
                stream_id: "dep-1",
                account_id: "chk-1",
                description: "Payroll",
                merchant_name: "Employer",
                last_date: "2026-10-28",
                predicted_next_date: "2026-11-28",
                frequency: "MONTHLY",
                transaction_ids: [],
                average_amount: { amount: -2500, iso_currency_code: "USD", unofficial_currency_code: null },
                last_amount: { amount: -2500, iso_currency_code: "USD", unofficial_currency_code: null },
                is_active: true,
                status: "MATURE",
                personal_finance_category: { primary: "INCOME", detailed: "INCOME_SALARY" },
              },
            ],
          },
        }) as never
    );
    try {
      const res = await post();
      expect(res.status).toBe(200);
      expect(res.json.insights.recurringDeposits.value).toHaveLength(1);
      const ids = entries(res.json.insights).filter(([path]) => /id$/i.test(path));
      expect(ids).toEqual([["insights.cardInterest.value[0].accountId", "card-1"]]);
      expect(JSON.stringify(res.json.insights)).not.toMatch(/chk-1|item-1|food-|pay-|int-|cardpay-|move-|dep-1/);
    } finally {
      recurring.mockRestore();
    }
  });

  it("a section that cannot be read is a data problem, and the figures and the other sections are sent as they are", async () => {
    const good = await post();
    expect(good.status).toBe(200);
    type Answer = Record<string, any>;
    const broken: Array<[string, (answer: Answer) => void, string]> = [
      ["no spendingMonthly", (a) => delete a.spendingMonthly, "monthlyFlow.months"],
      ["spendingMonthly a string", (a) => (a.spendingMonthly = "rows"), "monthlyFlow.months"],
      [
        "a month row with an amount as a string",
        (a) =>
          (a.spendingMonthly = {
            status: "available",
            value: [{ month: "2026-10", essential: "1", lumpy: 0, discretionary: 0, debtPayments: 0 }],
            assumptions: [],
            dataIssues: [],
          }),
        "monthlyFlow.months",
      ],
      ["an unknown status", (a) => (a.monthlyFinances = { ...a.monthlyFinances, status: "brand_new" }), "monthlyFlow.average"],
      ["no adviceInputs", (a) => delete a.adviceInputs, "cardInterest"],
      ["emergencyFund without its issues", (a) => (a.emergencyFund = { ...a.emergencyFund, dataIssues: null }), "emergencyFund"],
      ["the cash flow without its exclusions", (a) => delete a.cashFlow.excluded, "leftOut"],
    ];
    const at = (insights: Answer, path: string) =>
      path.split(".").reduce((node: Answer, key) => node[key], insights);
    const without = (insights: Answer, path: string) => {
      const copy = JSON.parse(JSON.stringify(insights)) as Answer;
      const keys = path.split(".");
      const last = keys.pop() as string;
      delete keys.reduce((node: Answer, key) => node[key], copy)[last];
      return copy;
    };
    for (const [name, change, section] of broken) {
      const answer = await realAnswer();
      change(answer);
      state.engineAnswer = answer;
      clearLogs();
      const res = await post();
      expect(res.status, name).toBe(200);
      expect(res.json.summary, name).toEqual(good.json.summary);
      expect(at(res.json.insights, section), name).toEqual({ value: null, missing: "data_problem" });
      expect(without(res.json.insights, section), name).toEqual(without(good.json.insights, section));
      const about = logged().filter((line) => line.indexOf("insight") >= 0);
      expect(about, name).toEqual([`[finance-engine] insight=${section} unreadable`]);
      expect(res.text, name).not.toMatch(/brand_new|"rows"/);
    }
  });

  it("insights whose building throws are null, logged as one line with the error's name only, and the figures are sent as they are", async () => {
    const good = await post();
    expect(good.status).toBe(200);
    expect(good.json.insights).not.toBeNull();
    const thrown: Array<[string, unknown, string]> = [
      ["a RangeError", new RangeError("150000 on chk-1"), "RangeError"],
      ["an error named outside letters", Object.assign(new Error("150000"), { name: "Bad name 150000" }), "other"],
      ["a name longer than 40 letters", Object.assign(new Error("150000"), { name: "E".repeat(41) }), "other"],
      ["a string", "150000 on chk-1", "other"],
      [
        "an object whose name throws when read",
        {
          get name(): string {
            throw new Error("150000 on chk-1");
          },
        },
        "other",
      ],
      ["null", null, "other"],
      // A function's own name is letters only; it is still not read.
      ["a function", function Named() {}, "other"],
      ["a number", 150000, "other"],
    ];
    for (const [name, error, code] of thrown) {
      const answer = await realAnswer();
      Object.defineProperty(answer, "incomeIrregular", {
        enumerable: true,
        get() {
          throw error;
        },
      });
      state.engineAnswer = answer;
      clearLogs();
      const res = await post();
      expect(res.status, name).toBe(200);
      expect(res.json.insights, name).toBeNull();
      expect(res.json.summary, name).toEqual(good.json.summary);
      const lines = logged().filter((line) => line.indexOf("[finance-engine]") >= 0);
      expect(lines, name).toEqual([`[finance-engine] insights=unreadable cause=threw error=${code}`]);
      expect(logged().join("\n"), name).not.toMatch(/150000|chk-1|Bad name|EEEEE/);
    }
  });

  it("insights that do not fit their field list are null, logged as one line, and the figures are sent as they are", async () => {
    const good = await post();
    expect(good.status).toBe(200);
    expect(good.json.insights.leftOut.missing).toBeNull();
    // The route's own modules again, with one field of the list asking for
    // another type than the one built, so the whole check fails.
    vi.resetModules();
    vi.doMock("@/lib/bankSummaryView", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../bankSummaryView")>();
      const fields = JSON.parse(JSON.stringify(actual.SUMMARY_INSIGHTS_FIELDS));
      fields.leftOut.value.orNull.refundsCents = "string";
      return { ...actual, SUMMARY_INSIGHTS_FIELDS: fields };
    });
    try {
      clearLogs();
      const res = await post();
      expect(res.status).toBe(200);
      expect(res.json.insights).toBeNull();
      expect(res.json.summary).toEqual(good.json.summary);
      const lines = logged().filter((line) => line.indexOf("[finance-engine]") >= 0);
      expect(lines).toEqual(["[finance-engine] insights=unreadable cause=shape"]);
    } finally {
      vi.doUnmock("@/lib/bankSummaryView");
      vi.resetModules();
    }
  });

  it("is built from one engine run per request", async () => {
    state.engineInputs = [];
    await post();
    expect(state.engineInputs).toHaveLength(1);
    state.engineInputs = [];
    await post({ includeTransactions: true });
    expect(state.engineInputs).toHaveLength(1);
  });

  it("sits beside the summary, and leaves the summary as it was", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual(["accounts", "connections", "insights", "success", "summary"]);
    expect(Object.keys(res.json.summary).sort()).toEqual([
      "cashBalanceCents",
      "cashFlow",
      "coverage",
      "creditUtilization",
      "nextAction",
      "recurring",
      "safeToSpend",
    ]);
    expect(res.json.summary).not.toHaveProperty("insights");
  });

  it("while one bank was not read, every section is a data problem and the cash total is held back", async () => {
    const whole = await post();
    expect(whole.status).toBe(200);
    expect(whole.json.insights.leftOut.missing).toBeNull();
    state.connections = [conn(1), conn(2)];
    state.failItems = { "item-2": "ITEM_LOGIN_REQUIRED" };
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.connections.map((c: { status: string }) => c.status)).toEqual(["ok", "login_required"]);
    expect(res.json.summary.cashBalanceCents).toBeNull();
    const insights = res.json.insights;
    for (const section of [
      insights.monthlyFlow.months,
      insights.monthlyFlow.average,
      insights.monthlyFlow.regularIncome,
      insights.monthlyFlow.irregularIncome,
      insights.emergencyFund,
      insights.cardInterest,
      insights.recurringDeposits,
      insights.leftOut,
    ]) {
      expect(section).toEqual({ value: null, missing: "data_problem" });
    }
  });

  it("is null when no bank was read", async () => {
    state.connections = [conn(1)];
    state.failItems = { "item-1": "ITEM_LOGIN_REQUIRED" };
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary).toBeNull();
    expect(res.json.insights).toBeNull();
    expect(state.engineInputs).toHaveLength(0);
  });

  it("writes no figure, reason or id to the log", async () => {
    state.engineAnswer = await yearAnswer();
    clearLogs();
    const res = await post();
    expect(res.status).toBe(200);
    const text = logged().join("\n");
    expect(text).not.toMatch(/insight|card-1|150000|insufficient_history|not_enough_history|data_problem/);
  });
});

// Red if: the line is not written when the figure is held back, is written
// when it is not, names another reason than the one that held it back, takes
// the branches in another order, or carries an amount or an id.
describe("POST /api/finance/summary — the held-back safe-to-spend log line", () => {
  const PREFIX = "[finance-engine] safe_to_spend=hidden";

  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    for (const method of [console.log, console.info, console.warn, console.error]) {
      (method as unknown as { mockClear: () => void }).mockClear();
    }
  });

  function hiddenLines(): string[] {
    const lines: string[] = [];
    for (const method of [console.log, console.info, console.warn, console.error]) {
      const calls = (method as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      for (const call of calls) {
        const line = call.map(String).join(" ");
        if (line.startsWith(PREFIX)) lines.push(line);
      }
    }
    return lines;
  }

  function infoCalls(): unknown[][] {
    return (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  }

  /** The real engine's answer to the default read, as plain JSON. */
  async function realAnswer(): Promise<Record<string, any>> {
    await post();
    const real = await vi.importActual<typeof import("@sungwon0162/cf-engine")>("@sungwon0162/cf-engine");
    return JSON.parse(JSON.stringify(real.analyzeCashFlow(state.engineInputs[0] as never, state.engineProfiles[0] as never))) as Record<
      string,
      any
    >;
  }

  it("the engine holding the figure back writes one info line with the engine's reason, and nothing else", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    const reason = res.json.summary.safeToSpend.reason;
    expect(res.json.summary.safeToSpend.status).toBe("unavailable");
    expect(typeof reason).toBe("string");
    // Every bank's recurring read was empty too: the engine's reason still wins.
    expect(state.engineInputs[0].connections.map((c: { recurringRead: string }) => c.recurringRead)).toEqual([
      "empty",
    ]);
    expect(infoCalls().filter((c) => String(c[0]).startsWith(PREFIX))).toEqual([[`${PREFIX} reason=${reason}`]]);
    expect(hiddenLines()).toHaveLength(1);
    expect(hiddenLines()[0]).not.toMatch(/item-|user-1|chk-|Bank \d|\$|\d{3,}/);
  });

  it("a computed figure the engine says may not be shown is engine_not_showable", async () => {
    const answer = await realAnswer();
    answer.safeToSpend = { ...answer.safeToSpend, status: "computed", reason: null };
    answer.coverage.safeToSpendShowable = false;
    state.engineAnswer = answer;
    (console.info as unknown as { mockClear: () => void }).mockClear();

    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary.safeToSpend.status).toBe("computed");
    expect(hiddenLines()).toEqual([`${PREFIX} reason=engine_not_showable`]);
  });

  it("a computed figure the app holds back because every recurring read was empty is app_recurring_all_empty", async () => {
    const answer = await realAnswer();
    answer.safeToSpend = { ...answer.safeToSpend, status: "computed", reason: null };
    answer.coverage.safeToSpendShowable = true;
    state.engineAnswer = answer;
    (console.info as unknown as { mockClear: () => void }).mockClear();

    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary.coverage).toEqual({ safeToSpendShowable: false });
    expect(hiddenLines()).toEqual([`${PREFIX} reason=app_recurring_all_empty`]);
  });

  it("no bank read means no engine run and no line", async () => {
    state.failItems = { "item-1": "ITEM_LOGIN_REQUIRED" };
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json.summary).toBeNull();
    expect(hiddenLines()).toEqual([]);
  });
});
