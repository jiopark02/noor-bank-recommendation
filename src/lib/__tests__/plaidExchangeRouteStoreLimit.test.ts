import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import type { NextRequest } from "next/server";
import { ACCOUNT_LIMIT, CONNECTION_LIMIT } from "../plaidExchange";

/**
 * POST /api/plaid/exchange-token passes the connection limit to the store.
 *
 * The store hands the limit to the database function as its argument
 * (plaidConnectionStore.test.ts); this file holds that the route's value is
 * CONNECTION_LIMIT, the same constant the exchange checks before minting,
 * and that the route names no number of its own.
 *
 * Faked: the token verification, the plaid_connections helpers the route
 * builds its dependencies from, and the Plaid client. exchangeForUser runs
 * for real.
 *
 * Mutations that turn this file red:
 *   - the route calling storePlaidConnection without the limit
 *   - the route passing a literal or any other value than CONNECTION_LIMIT
 */

const state = {
  storeCalls: [] as unknown[][],
};

vi.mock("@/lib/apiAuth", () => ({
  getAuthenticatedUserIdFromRequest: async () => "user-1",
  resolveRequestAuth: async () => ({ ok: true, user: { id: "user-1" } }),
}));

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("server client must not be used in this test");
  },
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => false,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  countPlaidConnections: async () => 0,
  readPlaidAccountUsage: async () => ({ ok: true, accounts: 1 }),
  getActivePlaidConnectionByInstitution: async () => ({ ok: true, connection: null }),
  getPlaidConnectionByItemId: async () => ({ ok: true, connection: null }),
  storePlaidConnection: async (...args: unknown[]) => {
    state.storeCalls.push(args);
    return { ok: true };
  },
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
}));

vi.mock("@/lib/plaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaid")>()),
  isPlaidConfigured: () => true,
  plaidClient: {
    async itemPublicTokenExchange() {
      return { data: { access_token: "access-sandbox-fake", item_id: "item-1" } };
    },
    async itemGet() {
      return { data: { item: { institution_id: "ins_1", institution_name: "Server Bank" } } };
    },
    async accountsGet() {
      return { data: { accounts: [{ account_id: "a1" }, { account_id: "a2" }] } };
    },
  },
}));

beforeEach(() => {
  state.storeCalls = [];
});

describe("exchange-token: the limit passed to the store", () => {
  it("is CONNECTION_LIMIT, as the store's last argument", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let status: number;
    try {
      const { POST } = await import("../../app/api/plaid/exchange-token/route");
      const res = await POST(
        new Request("https://noor.test/api/plaid/exchange-token", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer test" },
          body: JSON.stringify({ publicToken: "public-sandbox-test" }),
        }) as unknown as NextRequest
      );
      status = res.status;
    } finally {
      info.mockRestore();
    }
    expect(status).toBe(200);
    expect(state.storeCalls).toHaveLength(1);
    expect(state.storeCalls[0]).toEqual([
      "user-1",
      "access-sandbox-fake",
      "item-1",
      "Server Bank",
      "ins_1",
      CONNECTION_LIMIT,
      2,
      ACCOUNT_LIMIT,
      true,
    ]);
  });

  it("names the constant in the route, not a number", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../app/api/plaid/exchange-token/route.ts"),
      "utf8"
    ).replace(/\r\n/g, "\n");
    const start = source.indexOf("storePlaidConnection(\n");
    expect(start).toBeGreaterThan(-1);
    const call = source.slice(start, source.indexOf(")", start));
    expect(call).toMatch(
      /institutionId,\s+CONNECTION_LIMIT,\s+accountCount,\s+ACCOUNT_LIMIT,\s+enforce\s*$/
    );
    expect(call).not.toMatch(/\d/);
  });
});
