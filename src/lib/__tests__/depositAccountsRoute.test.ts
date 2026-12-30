import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { AuthApiError } from "@supabase/supabase-js";
import { withAcceptedConsent } from "./consentStub";

/**
 * POST /api/finance/deposit-accounts, executed.
 *
 * Real: resolveRequestAuth and authRefusalResponse, getAllPlaidConnections,
 * the two store reads, the bank adapter, the deposit account evaluator, and
 * the answer picker. Faked: the Supabase client (token verification and the
 * three tables, applying the filters it is given; any write or rpc throws and
 * is counted), the Plaid client, the token crypto and the configuration
 * predicates. The engine and toPackageInput are wrapped to record what they
 * were given, and the engine can be made to throw.
 *
 * Mutations and the test each one turns red:
 *   T1  the switch checked before the authentication
 *   T3  a user id taken from the body
 *   T4  a default state used when none is stored
 *   T5  a failed residence read answered as no state
 *   T6  a failed catalog read answered as an empty catalog
 *   T8  the read window shortened to the display window
 *   T9  the result written to a table
 *   T10 a household member's shared banks read
 *   T11 the engine's message (with a value in it) logged
 *   T12 only AcctInputError caught around the engine
 *   T13 the engine's answer sent as it is
 *   T14 an answer of another shape sent rather than refused
 *   T16 the engine run on a read in which a bank failed
 *   T17 the Plaid configuration check removed
 *   T18 the no-store header set on some answers only
 *   T20 an engine input built here instead of the adapter's toPackageInput
 *   T21 the input built without each transaction's payment channel, or with a
 *       channel other than the listed value Plaid sent
 *   T22 the served-state check moved after the connection or catalog read,
 *       or removed
 *   T23 a branch that ends without its result line, writes it twice, writes
 *       it at another level, or puts a user, state, bank or amount value in
 *       it; the configuration line naming another missing setting than the
 *       one missing (one test per branch, each from the beforeEach state)
 *   T24 a result line written for a refused authentication
 *   T25 an outcome the route logs that no T23 case covers
 *   T26 a bank's institution id put into the response
 * T2, T15 and T19 are in depositAccounts.test.ts; T5, T6 and T7 at the store
 * level in depositAccountsStore.test.ts.
 */

const PLAINTEXT = "access-sandbox-PLAINTEXT-TOKEN-d41c";
const CIPHERTEXT = "v1:CIPHERTEXT-TOKEN-0a9e";
const SENTINEL = "SENTINEL-77f2";
const NOW = "2026-12-09T12:00:00Z";

type Row = Record<string, unknown>;

const state = {
  getUserCalls: 0,
  users: [] as Row[],
  usersError: null as null | { code: string; message: string },
  connections: [] as Row[],
  connectionsError: null as null | { code: string; message: string },
  catalog: [] as Row[],
  catalogErrorOnPage: null as number | null,
  catalogPages: 0,
  tableReads: [] as string[],
  filters: [] as Array<[string, string, unknown]>,
  writes: 0,
  plaidConfigured: true,
  cryptoConfigured: true,
  plaidCalls: 0,
  failItems: {} as Record<string, string>,
  decryptUserIds: [] as string[],
  transactionWindows: [] as Array<{ start: string; end: string }>,
  engineInputs: [] as Array<Record<string, any>>,
  engineOutputs: [] as unknown[],
  engineError: null as null | { kind: "acct" | "type"; message: string },
  engineAnswer: undefined as unknown,
  packageInputs: [] as unknown[],
};

const TOKENS: Record<string, string> = { "tok-a": "user-a", "tok-b": "user-b" };

function write(): never {
  state.writes += 1;
  throw new Error("nothing may be written");
}

function tableBuilder(table: string) {
  state.tableReads.push(table);
  const source =
    table === "users"
      ? state.users
      : table === "plaid_connections"
        ? state.connections
        : table === "deposit_account_catalog"
          ? state.catalog
          : null;
  if (source === null) throw new Error(`must not read ${table}`);
  let rows = source.slice();
  let columns: string[] | null = null;
  let limit = Number.POSITIVE_INFINITY;
  const b: any = {
    select(list: string) {
      columns = list === "*" ? null : list.split(",").map((c) => c.trim());
      return b;
    },
    eq(column: string, value: unknown) {
      state.filters.push([table, column, value]);
      rows = rows.filter((r) => r[column] === value);
      return b;
    },
    gt(column: string, value: unknown) {
      rows = rows.filter((r) => String(r[column]) > String(value));
      return b;
    },
    order(column: string) {
      rows = rows.slice().sort((x, y) => (String(x[column]) < String(y[column]) ? -1 : 1));
      return b;
    },
    limit(n: number) {
      limit = n;
      return b;
    },
    insert: write,
    update: write,
    upsert: write,
    delete: write,
    then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
      let error: unknown = null;
      if (table === "users") error = state.usersError;
      if (table === "plaid_connections") error = state.connectionsError;
      if (table === "deposit_account_catalog") {
        state.catalogPages += 1;
        if (state.catalogErrorOnPage === state.catalogPages) error = { code: "PGRST000", message: SENTINEL };
      }
      const data = error
        ? null
        : rows.slice(0, limit).map((r) => {
            if (columns === null) return { ...r };
            const out: Row = {};
            for (const c of columns) out[c] = r[c];
            return out;
          });
      return Promise.resolve({ data, error }).then(onFulfilled, onRejected);
    },
  };
  return b;
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) => {
        state.getUserCalls += 1;
        const id = TOKENS[token];
        return id
          ? { data: { user: { id } }, error: null }
          : { data: { user: null }, error: new AuthApiError("bad", 403, "bad_jwt") };
      },
    },
    from: withAcceptedConsent(tableBuilder),
    rpc: write,
  }),
  createAdminClient: () => {
    throw new Error("the admin client must not be built");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => state.cryptoConfigured,
  decryptPlaidAccessToken: (stored: string, userId: string) => {
    state.decryptUserIds.push(userId);
    if (!stored.startsWith(CIPHERTEXT)) throw new Error("decrypt failed");
    return PLAINTEXT + stored.slice(CIPHERTEXT.length);
  },
}));

function plaidError(code: string): Error {
  const e = new Error("Request failed with status code 400") as Error & Record<string, unknown>;
  e.isAxiosError = true;
  e.response = { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } };
  return e;
}

/** "-1" for the first connection's token, and so on. */
function suffixOf(token: string): string {
  return token.slice(PLAINTEXT.length);
}

vi.mock("@/lib/plaid", () => ({
  isPlaidConfigured: () => state.plaidConfigured,
  plaidClient: {
    async itemGet() {
      state.plaidCalls += 1;
      return { data: { status: { transactions: { last_successful_update: "2026-12-09T03:00:00Z" } } } };
    },
    async accountsGet(req: { access_token: string }) {
      state.plaidCalls += 1;
      const suffix = suffixOf(req.access_token);
      const failure = state.failItems["item" + suffix];
      if (failure) throw plaidError(failure);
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
          total_transactions: 1,
          transactions: [
            {
              transaction_id: "pay" + suffix,
              account_id: "chk" + suffix,
              amount: -2500,
              iso_currency_code: "USD",
              date: "2026-12-08",
              pending: false,
              name: "Payroll",
              merchant_name: null,
              logo_url: null,
              category: [],
              personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES", version: "v2" },
            },
          ],
        },
      };
    },
    async transactionsRecurringGet() {
      state.plaidCalls += 1;
      return { data: { outflow_streams: [], inflow_streams: [] } };
    },
  },
}));

vi.mock("@sungwon0162/cf-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sungwon0162/cf-engine")>();
  return {
    ...real,
    evaluateAccounts: (input: Record<string, any>) => {
      state.engineInputs.push(input);
      if (state.engineError !== null) {
        if (state.engineError.kind === "acct") throw new real.AcctInputError(state.engineError.message);
        throw new TypeError(state.engineError.message);
      }
      if (state.engineAnswer !== undefined) return state.engineAnswer;
      const out = real.evaluateAccounts(input as never);
      state.engineOutputs.push(out);
      return out;
    },
  };
});

vi.mock("@/lib/plaidEngineAdapter", async (importOriginal) => {
  const real = await importOriginal<typeof import("../plaidEngineAdapter")>();
  return {
    ...real,
    toPackageInput: (...args: Parameters<typeof real.toPackageInput>) => {
      const out = real.toPackageInput(...args);
      state.packageInputs.push(out);
      return out;
    },
  };
});

/** A catalog record of the engine's form, made up for the test. */
function record(productId: string, status: string, productType = "checking"): Row {
  return {
    schemaVersion: "acct-catalog-0",
    productId,
    productType,
    productName: "Probe " + productId,
    institution: { name: "Probe Bank", charter: "bank", insurer: "FDIC", certId: "0" },
    deposit: { passThrough: { isPassThrough: false, partnerBank: null } },
    availability: { states: "nationwide", online: true, branchRequired: false },
    eligibility: [],
    openingDeposit: 0,
    fees: [],
    overdraftProgram: null,
    atmRebate: null,
    interest: null,
    cd: productType === "cd" ? { termMonths: 12 } : null,
    provenance: {
      sources: [{ url: "u", docType: "d", retrievedAt: "2026-12-01T00:00:00Z", sha256: "x", pages: null }],
      asOf: "2026-12-01",
      fieldSources: { eligibility: 0 },
      collection: { method: "human", checkedBy: null, checkedAt: null },
      status,
    },
  };
}

function catalogRow(rec: Row): Row {
  return { product_id: rec.productId, record: rec };
}

function connection(n: number, userId: string): Row {
  return {
    user_id: userId,
    access_token: `${CIPHERTEXT}-${n}`,
    item_id: `item-${n}`,
    institution_name: `Bank ${n}`,
    status: "active",
    created_at: `2026-01-0${n}T00:00:00Z`,
  };
}

let spies: Array<ReturnType<typeof vi.spyOn>> = [];

function consoleLines(): string[] {
  return spies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(" "));
}

async function call(
  token: string | null = "tok-a",
  body: Record<string, unknown> = {}
): Promise<{ status: number; text: string; json: any; cache: string | null }> {
  const { POST } = await import("../../app/api/finance/deposit-accounts/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await POST(
    new Request("https://noor.test/api/finance/deposit-accounts", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }) as unknown as NextRequest
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text), cache: res.headers.get("cache-control") };
}

beforeEach(() => {
  state.getUserCalls = 0;
  state.users = [
    { id: "user-a", residence_state: "CA" },
    { id: "user-b", residence_state: "NY" },
  ];
  state.usersError = null;
  state.connections = [connection(1, "user-a"), connection(2, "user-b")];
  state.connectionsError = null;
  state.catalog = [
    catalogRow(record("p-verified", "verified")),
    catalogRow(record("p-draft", "draft")),
    catalogRow(record("p-cd", "verified", "cd")),
  ];
  state.catalogErrorOnPage = null;
  state.catalogPages = 0;
  state.tableReads = [];
  state.filters = [];
  state.writes = 0;
  state.plaidConfigured = true;
  state.cryptoConfigured = true;
  state.plaidCalls = 0;
  state.failItems = {};
  state.decryptUserIds = [];
  state.transactionWindows = [];
  state.engineInputs = [];
  state.engineOutputs = [];
  state.engineError = null;
  state.engineAnswer = undefined;
  state.packageInputs = [];
  vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "on");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  spies = (["error", "warn", "info", "log"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/finance/deposit-accounts", () => {
  it("T1 refuses without a verified user before the switch or anything else, switch on or off", async () => {
    for (const switchValue of ["on", "off"]) {
      vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", switchValue);
      for (const token of [null, "tok-unknown"]) {
        for (const spy of spies) spy.mockClear();
        const res = await call(token);
        expect(res.status, `${switchValue} ${token}`).toBe(401);
        expect(res.json, `${switchValue} ${token}`).toEqual({ error: "Unauthorized" });
        expect(consoleLines(), `${switchValue} ${token}`).toEqual([]);
      }
    }
    expect(state.tableReads).toEqual([]);
    expect(state.plaidCalls).toBe(0);
    expect(state.engineInputs).toEqual([]);
  });

  it("T3 reads the state and the banks of the token's user only, whatever the body names", async () => {
    const res = await call("tok-a", { userId: "user-b", user_id: "user-b" });
    expect(res.json.status).toBe("evaluated");
    expect(state.filters).toContainEqual(["users", "id", "user-a"]);
    expect(state.filters).toContainEqual(["plaid_connections", "user_id", "user-a"]);
    expect(state.filters.filter(([, , value]) => value === "user-b")).toEqual([]);
    expect(state.decryptUserIds.length).toBeGreaterThan(0);
    expect(new Set(state.decryptUserIds)).toEqual(new Set(["user-a"]));
    expect(state.engineInputs).toHaveLength(1);
    expect(state.engineInputs[0].residence).toEqual({ state: "CA" });
    expect(state.engineInputs[0].cf.accounts.map((a: Row) => a.accountId)).toEqual(["chk-1"]);
  });

  it("T4 answers state_missing when no state is stored, and reads nothing else", async () => {
    for (const users of [[], [{ id: "user-a", residence_state: null }]]) {
      state.users = users;
      state.tableReads = [];
      const res = await call();
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ success: true, status: "state_missing" });
      expect(state.tableReads).toEqual(["users"]);
    }
    expect(state.plaidCalls).toBe(0);
    expect(state.engineInputs).toEqual([]);
  });

  it("T5 answers a failed residence read with 503, never state_missing", async () => {
    state.usersError = { code: "PGRST000", message: SENTINEL };
    let res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "We couldn't compare deposit accounts right now.",
      code: "RESIDENCE_UNAVAILABLE",
    });
    state.usersError = null;
    state.users = [{ id: "user-a", residence_state: "ca" }];
    res = await call();
    expect(res.status).toBe(503);
    expect(res.text).not.toContain("state_missing");
    expect(consoleLines().join("\n")).toContain("outcome=residence_read_failed code=bad_value");
    expect(consoleLines().join("\n")).not.toContain(SENTINEL);
    expect(state.plaidCalls).toBe(0);
  });

  it("T6 answers a failed catalog read with 503 before any bank is read", async () => {
    // More rows than one page holds is not needed: the error is on the first page.
    state.catalogErrorOnPage = 1;
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json.code).toBe("CATALOG_UNAVAILABLE");
    expect(state.plaidCalls).toBe(0);
    expect(state.engineInputs).toEqual([]);
    expect(consoleLines().join("\n")).toContain("outcome=catalog_read_failed code=PGRST000");
    expect(consoleLines().join("\n")).not.toContain(SENTINEL);
  });

  it("T8 reads the banks over the summary's read window, ending today", async () => {
    await call();
    expect(state.transactionWindows).toEqual([{ start: "2025-11-08", end: "2026-12-09" }]);
  });

  it("T9 writes nothing and reads only its three tables", async () => {
    const res = await call();
    expect(res.json.status).toBe("evaluated");
    expect(state.writes).toBe(0);
    expect(Array.from(new Set(state.tableReads)).sort()).toEqual([
      "deposit_account_catalog",
      "plaid_connections",
      "users",
    ]);
  });

  it("T10 reads no bank another household member shares", async () => {
    await call();
    expect(state.writes).toBe(0); // the fake rpc counts here too
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    for (const file of [
      "app/api/finance/deposit-accounts/route.ts",
      "lib/depositAccounts.ts",
      "lib/depositAccountsStore.ts",
    ]) {
      const source = readFileSync(path.join(SRC, file), "utf8");
      expect(source, file).not.toMatch(
        /household_shared_connections|readSharedForChat|listSharedForChat|share_grants|\.rpc\(/
      );
    }
  });

  it("T11 answers an engine refusal with 500 and logs a fixed code, never the message", async () => {
    const cases: Array<[string, string]> = [
      [`cf §1.3: date 2026-13-45-${SENTINEL}`, "code=cf_input_invalid"],
      ["residence.state", "code=invalid_shape"],
      ["productId duplicate", "code=duplicate_id"],
      [`something new ${SENTINEL}`, "code=invalid_shape"],
    ];
    for (const [message, logged] of cases) {
      for (const spy of spies) spy.mockClear();
      state.engineError = { kind: "acct", message };
      const res = await call();
      expect(res.status, message).toBe(500);
      expect(res.json, message).toEqual({
        error: "We couldn't compare deposit accounts right now.",
        code: "ACCT_INPUT_REJECTED",
      });
      const lines = consoleLines().join("\n");
      expect(lines, message).toContain(`outcome=engine_input_error ${logged}`);
      expect(lines + res.text, message).not.toContain(SENTINEL);
    }
  });

  it("T12 answers any other engine throw with 500, logging the error's name only", async () => {
    state.engineError = { kind: "type", message: `x ${SENTINEL}` };
    const res = await call();
    expect(res.status).toBe(500);
    expect(res.json.code).toBe("ACCT_EVALUATION_FAILED");
    const lines = consoleLines().join("\n");
    expect(lines).toContain("outcome=engine_threw error=TypeError");
    expect(lines + res.text).not.toContain(SENTINEL);
  });

  it("T13 sends the picked answer, not the engine's", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.json.status).toBe("evaluated");
    expect(Object.keys(res.json).sort()).toEqual(["assumptions", "groups", "status", "success"]);
    const out = state.engineOutputs[0] as { inputHash: string };
    expect(typeof out.inputHash).toBe("string");
    for (const hidden of [
      out.inputHash,
      "inputHash",
      "engineVersion",
      "rejected",
      "excluded",
      "dataIssues",
      "p-draft",
      "p-cd",
      "chk-1",
      "item-1",
      PLAINTEXT,
      CIPHERTEXT,
      '"CA"',
    ]) {
      expect(res.text, hidden).not.toContain(hidden);
    }
    const ranked = res.json.groups.flatMap((g: { ranked: Row[] }) => g.ranked);
    expect(ranked).toHaveLength(1);
    expect(Object.keys(ranked[0])).toEqual([
      "productId",
      "productName",
      "institutionName",
      "rank",
      "replay",
      "structure",
      "notEvaluatedFees",
      "assumptions",
    ]);
    expect(ranked[0].productName).toBe("Probe p-verified");
    expect(ranked[0].institutionName).toBe("Probe Bank");
  });

  it("T14 answers an engine answer of another shape with 500", async () => {
    state.engineAnswer = { schemaVersion: 1, inputHash: SENTINEL, rejected: [], excluded: [] };
    const res = await call();
    expect(res.status).toBe(500);
    expect(res.json.code).toBe("ACCT_OUTPUT_UNEXPECTED");
    expect(res.text).not.toContain(SENTINEL);
  });

  it("T16 evaluates only when every active bank was read", async () => {
    state.connections = [connection(1, "user-a"), connection(3, "user-a")];
    state.failItems = { "item-3": "ITEM_LOGIN_REQUIRED" };
    let res = await call();
    expect(res.json).toEqual({ success: true, status: "banks_not_read" });
    expect(state.engineInputs).toEqual([]);
    expect(consoleLines().join("\n")).toContain("outcome=banks_not_read ok=1 of=2");

    state.connections = [{ ...connection(1, "user-a"), status: "error" }];
    state.plaidCalls = 0;
    res = await call();
    expect(res.json).toEqual({ success: true, status: "no_bank" });
    expect(state.plaidCalls).toBe(0);

    state.connectionsError = { code: "PGRST000", message: SENTINEL };
    res = await call();
    expect(res.status).toBe(500);
    expect(res.json.code).toBe("CONNECTION_READ_FAILED");
    expect(state.engineInputs).toEqual([]);
  });

  it("T17 answers 503 to a verified user when Plaid or the token key is not configured, before reading", async () => {
    for (const [plaid, crypto] of [
      [false, true],
      [true, false],
    ]) {
      state.plaidConfigured = plaid;
      state.cryptoConfigured = crypto;
      state.tableReads = [];
      const res = await call();
      expect(res.status).toBe(503);
      expect(res.json.code).toBe("PLAID_CRYPTO_UNCONFIGURED");
      expect(state.tableReads).toEqual([]);
    }
    expect(state.plaidCalls).toBe(0);
  });

  it("T18 marks every answer private, no-store", async () => {
    const answers: Array<{ status: number; cache: string | null }> = [];
    answers.push(await call(null));
    vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "off");
    answers.push(await call());
    vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "on");
    state.plaidConfigured = false;
    answers.push(await call());
    state.plaidConfigured = true;
    answers.push(await call());
    state.engineError = { kind: "type", message: "x" };
    answers.push(await call());
    state.engineError = null;
    state.users = [];
    answers.push(await call());
    expect(answers.map((a) => a.status)).toEqual([401, 200, 503, 200, 500, 200]);
    for (const a of answers) expect(a.cache).toBe("private, no-store");
  });

  it("T20 gives the engine the adapter's own cash-flow input, with the stored state and the whole catalog", async () => {
    await call();
    expect(state.packageInputs).toHaveLength(1);
    expect(state.engineInputs).toHaveLength(1);
    const input = state.engineInputs[0];
    expect(input.cf).toBe(state.packageInputs[0]);
    expect(Object.keys(input).sort()).toEqual(["catalog", "cf", "residence", "schemaVersion"]);
    expect(input.schemaVersion).toBe(1);
    expect(input.residence).toEqual({ state: "CA" });
    expect(input.catalog.map((r: Row) => r.productId)).toEqual(["p-cd", "p-draft", "p-verified"]);
  });

  it("T21 gives the evaluator each transaction's payment channel: a listed value as Plaid sent it, null when Plaid sent none; and logs none", async () => {
    // For this test only, Plaid's transaction answer carries a listed channel:
    // the shared fake's answer, each transaction with payment_channel added.
    // The shared fake itself is unchanged, so no other test's input changes.
    const { plaidClient } = (await import("@/lib/plaid")) as unknown as {
      plaidClient: { transactionsGet: (req: unknown) => Promise<{ data: { transactions: Row[] } & Row }> };
    };
    const original = plaidClient.transactionsGet;
    const withChannel = vi.spyOn(plaidClient, "transactionsGet").mockImplementation(async (req) => {
      const res = await original.call(plaidClient, req);
      return {
        data: {
          ...res.data,
          transactions: res.data.transactions.map((t) => ({ ...t, payment_channel: "in store" })),
        },
      };
    });
    let res = await call();
    expect(res.json.status).toBe("evaluated");
    expect(withChannel).toHaveBeenCalled();
    let transactions = state.engineInputs[0].cf.transactions as Row[];
    expect(transactions.map((t) => [t.transactionId, t.paymentChannel])).toEqual([["pay-1", "in store"]]);

    // Plaid's answer as the shared fake sends it: no payment_channel at all.
    withChannel.mockRestore();
    res = await call();
    expect(res.json.status).toBe("evaluated");
    expect(state.engineInputs).toHaveLength(2);
    transactions = state.engineInputs[1].cf.transactions as Row[];
    expect(transactions.map((t) => [t.transactionId, t.paymentChannel])).toEqual([["pay-1", null]]);
    expect(transactions[0]).toHaveProperty("paymentChannel", null);

    expect(consoleLines().join("\n")).not.toMatch(/channel|in store/i);
  });

  it("T22 answers state_unsupported for a state it does not serve, and reads nothing else", async () => {
    state.users = [{ id: "user-a", residence_state: "NY" }];
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true, status: "state_unsupported" });
    expect(res.cache).toBe("private, no-store");
    expect(state.tableReads).toEqual(["users"]);
    expect(state.plaidCalls).toBe(0);
    expect(state.decryptUserIds).toEqual([]);
    expect(state.engineInputs).toEqual([]);
    expect(state.writes).toBe(0);
    expect(res.text).not.toContain("NY");
    expect(consoleLines().join("\n")).not.toContain("NY");
  });

  it("T26 gives the evaluator a bank's institution id, which is in neither its answer nor the body and changes nothing but the input hash", async () => {
    const plain = await call();
    expect(plain.json.status).toBe("evaluated");
    state.connections = [{ ...connection(1, "user-a"), institution_id: `ins_${SENTINEL}` }];
    const res = await call();
    expect(res.json.status).toBe("evaluated");
    expect(state.engineInputs.map((i) => i.cf.accounts.map((a: Row) => a.institutionId))).toEqual([
      [null],
      [`ins_${SENTINEL}`],
    ]);

    // The evaluator's whole answer, not only the part the route picks.
    expect(state.engineOutputs).toHaveLength(2);
    for (const text of [JSON.stringify(state.engineOutputs[1]), res.text]) {
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toMatch(/institution_?id/i);
    }
    const [without, withId] = state.engineOutputs.map((out) => {
      const { inputHash, ...rest } = out as { inputHash: string } & Row;
      return { inputHash, rest };
    });
    expect(withId.rest).toEqual(without.rest);
    expect(withId.inputHash).not.toBe(without.inputHash);
    expect(res.json).toEqual(plain.json);
  });

  it("answers disabled, and reads nothing, with the switch off", async () => {
    vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "off");
    const res = await call();
    expect(res.json).toEqual({ success: true, status: "disabled" });
    expect(state.tableReads).toEqual([]);
    expect(state.plaidCalls).toBe(0);
  });
});

describe("POST /api/finance/deposit-accounts, the result line", () => {
  const PREFIX = "[deposit-accounts] ";
  const METHODS = ["error", "warn", "info", "log"] as const;

  /** Every line written under this route's prefix, with the console method that wrote it. */
  function resultLines(): Array<{ method: string; line: string }> {
    const out: Array<{ method: string; line: string }> = [];
    spies.forEach((spy, i) => {
      for (const args of spy.mock.calls) {
        const line = args.map(String).join(" ");
        if (line.indexOf(PREFIX) === 0) out.push({ method: METHODS[i], line });
      }
    });
    return out;
  }

  /** Values of the request's user, state, banks and amounts that no result line may carry. */
  const FORBIDDEN: RegExp[] = [
    /user-a/,
    /user-b/,
    /tok-a/,
    /\bCA\b/,
    /\bNY\b/,
    /\bca\b/,
    /Bank \d/,
    /Probe/,
    /item-\d/,
    /chk-\d/,
    /pay-\d/,
    /p-verified|p-draft|p-cd/,
    /\b(1000|900|2500)\b/,
    /PLAINTEXT|CIPHERTEXT/,
    new RegExp(SENTINEL),
    /@/,
  ];

  type Case = {
    name: string;
    setup: () => void;
    status: number;
    method: string;
    line: string | RegExp;
  };

  const CASES: Case[] = [
    {
      name: "disabled",
      setup: () => vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "off"),
      status: 200,
      method: "info",
      line: "[deposit-accounts] outcome=disabled",
    },
    {
      name: "Plaid not configured",
      setup: () => {
        state.plaidConfigured = false;
      },
      status: 503,
      method: "error",
      line: "[deposit-accounts] outcome=unconfigured code=PLAID_CRYPTO_UNCONFIGURED cause=plaid_config",
    },
    {
      name: "token key not configured",
      setup: () => {
        state.cryptoConfigured = false;
      },
      status: 503,
      method: "error",
      line: "[deposit-accounts] outcome=unconfigured code=PLAID_CRYPTO_UNCONFIGURED cause=token_key",
    },
    {
      name: "neither Plaid nor the token key configured",
      setup: () => {
        state.plaidConfigured = false;
        state.cryptoConfigured = false;
      },
      status: 503,
      method: "error",
      line: "[deposit-accounts] outcome=unconfigured code=PLAID_CRYPTO_UNCONFIGURED cause=both",
    },
    {
      name: "no users row",
      setup: () => {
        state.users = [];
      },
      status: 200,
      method: "info",
      line: "[deposit-accounts] outcome=state_missing",
    },
    {
      name: "no state stored",
      setup: () => {
        state.users = [{ id: "user-a", residence_state: null }];
      },
      status: 200,
      method: "info",
      line: "[deposit-accounts] outcome=state_missing",
    },
    {
      name: "state not served",
      setup: () => {
        state.users = [{ id: "user-a", residence_state: "NY" }];
      },
      status: 200,
      method: "info",
      line: "[deposit-accounts] outcome=state_unsupported",
    },
    {
      name: "residence read failed",
      setup: () => {
        state.usersError = { code: "PGRST000", message: SENTINEL };
      },
      status: 503,
      method: "warn",
      line: "[deposit-accounts] outcome=residence_read_failed code=PGRST000",
    },
    {
      name: "no active connection",
      setup: () => {
        state.connections = [{ ...connection(1, "user-a"), status: "error" }];
      },
      status: 200,
      method: "info",
      line: "[deposit-accounts] outcome=no_bank",
    },
    {
      name: "connection read failed",
      setup: () => {
        state.connectionsError = { code: "PGRST000", message: SENTINEL };
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=connection_read_failed",
    },
    {
      name: "catalog read failed",
      setup: () => {
        state.catalogErrorOnPage = 1;
      },
      status: 503,
      method: "warn",
      line: "[deposit-accounts] outcome=catalog_read_failed code=PGRST000",
    },
    {
      // Every row failing to decrypt makes the bank read throw before any call.
      name: "no stored token decrypts",
      setup: () => {
        state.connections = [
          { ...connection(1, "user-a"), access_token: "unreadable-1" },
          { ...connection(3, "user-a"), access_token: "unreadable-3" },
        ];
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=bank_read_threw code=none",
    },
    {
      name: "a bank not read",
      setup: () => {
        state.connections = [connection(1, "user-a"), connection(3, "user-a")];
        state.failItems = { "item-3": "ITEM_LOGIN_REQUIRED" };
      },
      status: 200,
      method: "warn",
      line: "[deposit-accounts] outcome=banks_not_read ok=1 of=2",
    },
    {
      name: "engine refused its input",
      setup: () => {
        state.engineError = { kind: "acct", message: "residence.state" };
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=engine_input_error code=invalid_shape",
    },
    {
      name: "engine threw",
      setup: () => {
        state.engineError = { kind: "type", message: SENTINEL };
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=engine_threw error=TypeError",
    },
    {
      name: "engine answer of another shape",
      setup: () => {
        state.engineAnswer = { schemaVersion: 1 };
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=engine_output_unexpected",
    },
    {
      name: "unexpected throw",
      setup: () => {
        state.engineAnswer = {
          get dataIssues(): never {
            throw new RangeError(SENTINEL);
          },
        };
      },
      status: 500,
      method: "error",
      line: "[deposit-accounts] outcome=unexpected error=RangeError",
    },
    {
      name: "evaluated",
      setup: () => {},
      status: 200,
      method: "info",
      line: /^\[deposit-accounts\] outcome=evaluated engine_pkg=\S+ catalog=3 ranked=\d+ rejected=\d+ excluded=\d+ date_basis=utc_fallback$/,
    },
  ];

  /** The outcome a case's expected line names. */
  function outcomeOf(c: Case): string {
    const source = typeof c.line === "string" ? c.line : c.line.source;
    const m = /outcome=([a-z_]+)/.exec(source);
    if (m === null) throw new Error(`case ${c.name} names no outcome`);
    return m[1];
  }

  // Each case is its own test and starts from the beforeEach state.
  it.each(CASES)(
    "T23 $name: exactly one result line, at the branch's level, with codes and counts only",
    async (c) => {
      c.setup();
      const res = await call();
      expect(res.status).toBe(c.status);

      const lines = resultLines();
      expect(lines).toHaveLength(1);
      expect(lines[0].method).toBe(c.method);
      if (typeof c.line === "string") expect(lines[0].line).toBe(c.line);
      else expect(lines[0].line).toMatch(c.line);
      for (const pattern of FORBIDDEN) expect(lines[0].line, String(pattern)).not.toMatch(pattern);
    }
  );

  it("T25 has a T23 case for every outcome the route logs", () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const source = readFileSync(path.join(SRC, "app/api/finance/deposit-accounts/route.ts"), "utf8");
    const logged = new Set<string>();
    const logCall = /\blog\(\s*"(?:info|warn|error)",\s*"([a-z_]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = logCall.exec(source)) !== null) logged.add(m[1]);
    expect(logged.size).toBeGreaterThan(0);
    const covered = new Set(CASES.map(outcomeOf));
    expect(Array.from(covered).sort()).toEqual(Array.from(logged).sort());
  });

  it("T24 writes no result line for a refused authentication", async () => {
    for (const token of [null, "tok-unknown"]) {
      for (const spy of spies) spy.mockClear();
      const res = await call(token);
      expect(res.status).toBe(401);
      expect(resultLines()).toEqual([]);
    }
  });
});
