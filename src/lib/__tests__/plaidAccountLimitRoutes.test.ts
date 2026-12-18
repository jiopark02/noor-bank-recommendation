import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * The account limit and its switch through the two routes, executed: what each
 * route passes on with ACCOUNT_LIMIT_MODE set to off, unset, empty and
 * mistyped. Faked: the token verification, the plaid_connections helpers, the
 * token crypto check and the Plaid client. exchangeForUser runs for real.
 *
 * Mutations and the test each one turns red:
 *   a route reading the switch any other way than exactly "off"   -> M1, M2
 *   off still refusing on the recorded accounts                   -> M1, M2
 *   off no longer counting or storing the new Item's accounts     -> M2
 *   the count taken from anything but the issued token's answer   -> M3
 *   the link check placed after the issue claim                   -> M4
 */

const state = {
  accounts: 8 as number | null,
  usageReads: 0,
  storeCalls: [] as unknown[][],
  exchanges: 0,
  linkTokens: 0,
  claims: 0,
  accountsRequests: [] as unknown[],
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

// The link-token issue limit stays on; its claim is faked, and counted.
vi.mock("@/lib/plaidLinkTokenLimit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidLinkTokenLimit")>()),
  claimLinkTokenIssue: async () => {
    state.claims += 1;
    return { claim: "claimed" };
  },
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  countPlaidConnections: async () => 1,
  readPlaidAccountUsage: async () => {
    state.usageReads += 1;
    return { ok: true, accounts: state.accounts };
  },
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
      state.exchanges += 1;
      return { data: { access_token: "access-sandbox-issued", item_id: "item-1" } };
    },
    async itemGet() {
      return { data: { item: { institution_id: "ins_1", institution_name: "Server Bank" } } };
    },
    async accountsGet(request: unknown) {
      state.accountsRequests.push(request);
      return {
        data: { accounts: [{ account_id: "a1" }, { account_id: "a2" }, { account_id: "a1" }] },
      };
    },
    async linkTokenCreate() {
      state.linkTokens += 1;
      return { data: { link_token: "link-sandbox-test", expiration: "2026-11-11T12:00:00Z" } };
    },
  },
}));

function request(route: string, body: unknown): NextRequest {
  return new Request(`https://noor.test/api/plaid/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

async function link() {
  const { POST } = await import("../../app/api/plaid/create-link-token/route");
  const res = await POST(request("create-link-token", {}));
  return { status: res.status, json: await res.json() };
}

async function exchange() {
  const { POST } = await import("../../app/api/plaid/exchange-token/route");
  const res = await POST(request("exchange-token", { publicToken: "public-sandbox-test" }));
  return { status: res.status, json: await res.json() };
}

const ENFORCING: Array<[string, string | undefined]> = [
  ["unset", undefined],
  ["empty", ""],
  ["mistyped", "of"],
  ["another case", "OFF"],
];

beforeEach(() => {
  state.accounts = 8;
  state.usageReads = 0;
  state.storeCalls = [];
  state.exchanges = 0;
  state.linkTokens = 0;
  state.claims = 0;
  state.accountsRequests = [];
  vi.stubEnv("PLAID_LINK_TOKEN_LIMIT_MODE", undefined);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("create-link-token with the account limit", () => {
  it.each(ENFORCING)("M1 %s: refuses at the limit before any Plaid call", async (_n, value) => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", value);
    const res = await link();
    expect(res.status).toBe(422);
    expect(res.json.code).toBe("ACCOUNT_LIMIT_REACHED");
    expect(state.linkTokens).toBe(0);
  });

  it("M1 off: opens Link at the limit and with an unknown count, without reading either", async () => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", "off");
    for (const accounts of [8, null]) {
      state.accounts = accounts;
      expect((await link()).status).toBe(200);
    }
    expect(state.usageReads).toBe(0);
  });

  it("M4 a refusal for accounts claims no link-token issue; a request let through claims one", async () => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", undefined);
    expect((await link()).status).toBe(422);
    expect(state.claims).toBe(0);

    state.accounts = 7;
    expect((await link()).status).toBe(200);
    expect(state.claims).toBe(1);
    expect(state.linkTokens).toBe(1);
  });
});

describe("exchange-token with the account limit", () => {
  it.each(ENFORCING)("M2 %s: refuses at the limit without exchanging", async (_n, value) => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", value);
    const res = await exchange();
    expect(res.status).toBe(422);
    expect(res.json.code).toBe("ACCOUNT_LIMIT_REACHED");
    expect(state.exchanges).toBe(0);
  });

  it("M2 off: stores the new bank with its count and tells the store not to enforce", async () => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", "off");
    const res = await exchange();
    expect(res.status).toBe(200);
    expect(state.usageReads).toBe(0);
    expect(state.storeCalls).toEqual([
      ["user-1", "access-sandbox-issued", "item-1", "Server Bank", "ins_1", 5, 2, 8, false],
    ]);
  });

  it("M3 counts the distinct accounts the issued token answers with", async () => {
    vi.stubEnv("ACCOUNT_LIMIT_MODE", undefined);
    state.accounts = 6;
    expect((await exchange()).status).toBe(200);
    expect(state.accountsRequests).toEqual([{ access_token: "access-sandbox-issued" }]);
    expect(state.storeCalls[0].slice(5)).toEqual([5, 2, 8, true]);
  });
});
