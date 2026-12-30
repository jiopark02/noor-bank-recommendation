import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/finance/summary and the first-use date, executed with the bank
 * read faked: one bank that could not be read, so no figure is computed.
 *
 * Mutations and the test each one turns red:
 *   R1  the zone of the request not used, or the date read from the body
 *   R2  a failure to settle the date failing the summary, or logged with
 *       more than its code
 *   R3  a missing record not logged, or logged with something of the user
 *   R4  a date settled from the UTC fallback
 */

const MOMENT = "2027-01-02T03:04:05+00:00";

const state = {
  row: null as null | Record<string, unknown>,
  readError: null as unknown,
  clientFails: false,
  rpcThrows: false,
  filters: [] as unknown[],
  rpcCalls: [] as unknown[],
};

vi.mock("@/lib/apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: true, user: { id: "user-a" } }),
}));

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("not used here");
  },
  createAdminClient: () => {
    if (state.clientFails) throw new Error("no key");
    return {
      from: () => ({
        select: () => ({
          eq: (column: string, value: unknown) => {
            state.filters.push([column, value]);
            return {
              abortSignal: async () =>
                state.readError
                  ? { data: null, error: state.readError }
                  : { data: state.row ? [state.row] : [], error: null },
            };
          },
        }),
      }),
      rpc: (fn: string, args: unknown) => ({
        abortSignal: async () => {
          if (state.rpcThrows) throw new Error("SECRET user-a");
          state.rpcCalls.push([fn, args]);
          return { data: "fixed", error: null };
        },
      }),
    };
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/plaid", () => ({ isPlaidConfigured: () => true, plaidClient: {} }));
vi.mock("@/lib/plaidTokenCrypto", async (original) => ({
  ...(await original<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
}));
vi.mock("@/lib/plaidApiUtils", async (original) => ({
  ...(await original<typeof import("../plaidApiUtils")>()),
  getAllPlaidConnections: async () => [{ item_id: "item-1", status: "active" }],
}));
vi.mock("@/lib/engineSettingsStore", () => ({
  readEngineSettingForUser: async () => ({ ok: true, setting: { kind: "default" } }),
}));
vi.mock("@/lib/plaidEngineAdapter", async (original) => ({
  ...(await original<typeof import("../plaidEngineAdapter")>()),
  readBankData: async () => ({ connections: [{ status: "failed" }], accounts: [] }),
  summaryConnections: () => [],
}));

import { POST } from "../../app/api/finance/summary/route";

async function post(body: Record<string, unknown>) {
  const res = await POST(
    new Request("https://noor.test/api/finance/summary", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer t" },
      body: JSON.stringify(body),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

const ANSWER = {
  success: true,
  connections: [],
  accounts: [],
  summary: null,
  insights: null,
};
const LA = { timeZone: "America/Los_Angeles" };

let lines: string[] = [];

beforeEach(() => {
  state.row = { first_used_at: MOMENT, first_used_date: null };
  state.readError = null;
  state.clientFails = false;
  state.rpcThrows = false;
  state.filters = [];
  state.rpcCalls = [];
  lines = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function firstUseLines(): string[] {
  return lines.filter((l) => l.indexOf("first_use") !== -1);
}

describe("POST /api/finance/summary settles the first-use date", () => {
  it("R1 in the request's zone, for the token's user, ignoring a date in the body", async () => {
    const res = await post({
      ...LA,
      userId: "user-b",
      firstUsedAt: "2020-01-01T00:00:00Z",
      firstUsedDate: "2020-01-01",
      first_used_date: "2020-01-01",
    });
    expect(res).toEqual({ status: 200, json: ANSWER });
    expect(state.filters).toEqual([["user_id", "user-a"]]);
    expect(state.rpcCalls).toEqual([
      ["user_first_use_fix_date", { p_user_id: "user-a", p_date: "2027-01-01" }],
    ]);
    expect(firstUseLines()).toEqual([]);
  });

  it("R2 answers the same summary when it fails, and logs the code only", async () => {
    state.readError = { code: "42P01", message: "SECRET", details: "user-a", hint: MOMENT };
    expect(await post(LA)).toEqual({ status: 200, json: ANSWER });
    state.readError = null;
    state.rpcThrows = true;
    expect(await post(LA)).toEqual({ status: 200, json: ANSWER });
    state.clientFails = true;
    expect(await post(LA)).toEqual({ status: 200, json: ANSWER });
    expect(firstUseLines()).toEqual([
      "[finance-summary] first_use=failed code=42P01",
      "[finance-summary] first_use=failed code=throw",
      "[finance-summary] first_use=failed code=client_unavailable",
    ]);
  });

  it("R3 logs one line, with nothing of the user, when there is no record", async () => {
    state.row = null;
    expect(await post(LA)).toEqual({ status: 200, json: ANSWER });
    expect(firstUseLines()).toEqual(["[finance-summary] first_use=missing"]);
    expect(state.rpcCalls).toEqual([]);
  });

  it("R4 stores nothing when the request names no usable zone", async () => {
    for (const body of [{}, { timeZone: "Not/AZone" }, { timeZone: 5 }]) {
      expect((await post(body)).status).toBe(200);
    }
    expect(state.rpcCalls).toEqual([]);
    expect(firstUseLines()).toEqual([]);
  });
});
