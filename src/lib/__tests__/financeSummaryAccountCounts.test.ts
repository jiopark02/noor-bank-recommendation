import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/finance/summary writes each read connection's account count back,
 * executed. The real authenticateWithCause(), adapter and engine run; the
 * token verification, the connection read, the count write, the Plaid client
 * and the token crypto are faked.
 *
 * Mutations and the test each one turns red:
 *   the write's outcome changing the answer (awaited outside a guard,
 *   or its failure reaching the outer catch)                         -> C25
 *   the write made for an id from the body instead of the token      -> C26
 *   the write left unawaited (not finished when the answer is sent)  -> C26
 */

const PLAINTEXT = "access-sandbox-PLAINTEXT-TOKEN-7f3a";
const CIPHERTEXT = "v1:CIPHERTEXT-TOKEN-91bc";

const state = {
  userId: "user-1" as string | null,
  connections: [] as Array<Record<string, unknown>>,
  /** Accounts each item's /accounts/get answers with. */
  accountsPerItem: {} as Record<string, number>,
  writes: [] as Array<[string, string, number]>,
  /** "ok" answers updated; "error" answers kind error; "throw" rejects. */
  writeMode: "ok" as "ok" | "error" | "throw",
  /** Writes still running when the response was built. */
  pendingWrites: 0,
};

vi.mock("@/lib/apiAuth", () => ({
  getAuthenticatedUserIdFromRequest: async () => state.userId,
  resolveRequestAuth: async () =>
    state.userId ? { ok: true, user: { id: state.userId } } : { ok: false, cause: "token_rejected" },
}));

// The stored engine setting read answers no row; any other table fails.
vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    from(table: string) {
      if (table !== "user_engine_settings") throw new Error(`unexpected table ${table}`);
      const builder = {
        select: () => builder,
        eq: () => builder,
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(ok, bad),
      };
      return builder;
    },
  }),
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => false,
  isSupabaseAdminConfigured: () => false,
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  getAllPlaidConnections: async () => state.connections,
  setPlaidConnectionAccountCount: async (userId: string, itemId: string, count: number) => {
    state.writes.push([userId, itemId, count]);
    state.pendingWrites += 1;
    await new Promise((r) => setTimeout(r, 5));
    state.pendingWrites -= 1;
    if (state.writeMode === "throw") throw new Error("write threw");
    if (state.writeMode === "error") return { kind: "error", code: "42883" };
    return { kind: "updated" };
  },
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
  decryptPlaidAccessToken: (stored: string) => PLAINTEXT + stored.slice(CIPHERTEXT.length),
}));

function itemOf(token: string): string {
  return "item" + token.slice(PLAINTEXT.length);
}

vi.mock("@/lib/plaid", () => ({
  isPlaidConfigured: () => true,
  plaidClient: {
    async itemGet() {
      return { data: { status: { transactions: { last_successful_update: "2026-11-11T03:00:00Z" } } } };
    },
    async accountsGet(req: { access_token: string }) {
      const item = itemOf(req.access_token);
      const n = state.accountsPerItem[item] ?? 1;
      return {
        data: {
          accounts: Array.from({ length: n }, (_, i) => ({
            account_id: `${item}-acct-${i}`,
            name: "Checking",
            official_name: null,
            mask: "1111",
            type: "depository",
            subtype: "checking",
            balances: { current: 1000, available: 900, limit: null, iso_currency_code: "USD" },
          })),
        },
      };
    },
    async transactionsGet() {
      return { data: { total_transactions: 0, transactions: [] } };
    },
    async transactionsRecurringGet() {
      return { data: { outflow_streams: [], inflow_streams: [] } };
    },
  },
}));

function conn(n: number, accountCount: unknown) {
  return {
    access_token: `${CIPHERTEXT}-${n}`,
    item_id: `item-${n}`,
    institution_name: `Bank ${n}`,
    status: "active",
    account_count: accountCount,
  };
}

async function post(): Promise<{ status: number; json: any }> {
  const { POST } = await import("../../app/api/finance/summary/route");
  const res = await POST(
    new Request("https://noor.test/api/finance/summary", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ userId: "someone-else", timeZone: "UTC" }),
    }) as unknown as NextRequest
  );
  // Read before any timer can run, so a write left running is still pending.
  const pendingAtResponse = state.pendingWrites;
  const json = JSON.parse(await res.text());
  return { status: res.status, json: { ...json, __pending: pendingAtResponse } };
}

/** The answer without the parts that change between two runs. */
function stable(json: any): unknown {
  const copy = JSON.parse(JSON.stringify(json));
  delete copy.__pending;
  return copy;
}

beforeEach(() => {
  state.userId = "user-1";
  state.connections = [conn(1, 1), conn(2, null)];
  state.accountsPerItem = { "item-1": 1, "item-2": 2 };
  state.writes = [];
  state.writeMode = "ok";
  state.pendingWrites = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-11T12:00:00Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/finance/summary — account counts", () => {
  it("C26 writes the changed count for the token's user, finished before the answer", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    // item-1 already holds 1; item-2 had no count and now has 2.
    expect(state.writes).toEqual([["user-1", "item-2", 2]]);
    expect(res.json.__pending).toBe(0);
  });

  it("C25 a failed or throwing write leaves the same 200 answer", async () => {
    const ok = await post();
    expect(ok.status).toBe(200);

    state.writeMode = "error";
    const failed = await post();
    expect(failed.status).toBe(200);
    expect(stable(failed.json)).toEqual(stable(ok.json));

    state.writeMode = "throw";
    const threw = await post();
    expect(threw.status).toBe(200);
    expect(stable(threw.json)).toEqual(stable(ok.json));
  });

  it("the answer carries no stored count", async () => {
    const res = await post();
    expect(JSON.stringify(res.json)).not.toMatch(/account_count|accountCount/);
  });
});
