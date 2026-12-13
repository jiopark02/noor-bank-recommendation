import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { AuthApiError } from "@supabase/supabase-js";
import { withAcceptedConsent } from "./consentStub";

/**
 * The routes that need Plaid and the token encryption key, executed with the
 * real resolveRequestAuth() and authRefusalResponse() while neither is
 * configured. A caller who is not signed in gets the plain 401 and learns
 * nothing about those settings; a verified user gets the route's 503.
 *
 * Faked: the supabase module (the client whose getUser verifies the token)
 * and the two configuration predicates. Nothing past the refusal may build a
 * client or read a row; the fakes count it.
 *
 * Mutations that turn this file red:
 *   - a route's Plaid check moved back in front of the authentication -> "not signed in"
 *   - a refused token logged                                          -> "not signed in"
 *   - the Plaid check removed or moved past the work                  -> "a verified user"
 */

const SENTINEL_TOKEN = "sentinel-access-token-5e1c";
const SERVER_FAULT = "Something went wrong on our end. Please check back in a moment.";

const state = {
  verified: false,
  getUserCalls: 0,
  queryCalls: 0,
  adminClientCalls: 0,
};

function countingQuery(): unknown {
  state.queryCalls++;
  throw new Error("nothing may be read in this test");
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.getUserCalls++;
        return state.verified
          ? { data: { user: { id: "user-1" } }, error: null }
          : { data: { user: null }, error: new AuthApiError("sentinel", 403, "bad_jwt") };
      },
    },
    from: withAcceptedConsent(countingQuery),
    rpc: countingQuery,
  }),
  createAdminClient: () => {
    state.adminClientCalls++;
    throw new Error("the admin client must not be built in this test");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/plaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaid")>()),
  isPlaidConfigured: () => false,
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => false,
}));

type Handler = (request: NextRequest) => Promise<Response>;

const ROUTES: Array<{ name: string; load: () => Promise<Handler> }> = [
  {
    name: "plaid/disconnect",
    load: async () => (await import("../../app/api/plaid/disconnect/route")).POST as Handler,
  },
  {
    name: "plaid/relink",
    load: async () => (await import("../../app/api/plaid/relink/route")).POST as Handler,
  },
  {
    name: "finance/summary",
    load: async () => (await import("../../app/api/finance/summary/route")).POST as Handler,
  },
];

let spies: Array<ReturnType<typeof vi.spyOn>> = [];

function consoleLines(): string[] {
  return spies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(" "));
}

async function call(
  load: () => Promise<Handler>,
  authorization: string | null
): Promise<{ status: number; json: unknown }> {
  const handler = await load();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  const res = await handler(
    new Request("https://noor.test/api/route", {
      method: "POST",
      headers,
      body: JSON.stringify({ itemId: "item-1" }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  state.verified = false;
  state.getUserCalls = 0;
  state.queryCalls = 0;
  state.adminClientCalls = 0;
  spies = (["error", "warn", "info", "log"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(ROUTES)("$name — Plaid and the token key are not configured", (route) => {
  it("not signed in: the plain 401, nothing logged, nothing read", async () => {
    for (const authorization of [null, `Bearer ${SENTINEL_TOKEN}`]) {
      for (const spy of spies) spy.mockClear();

      const res = await call(route.load, authorization);

      expect(res, String(authorization)).toEqual({
        status: 401,
        json: { error: "Unauthorized" },
      });
      expect(consoleLines(), String(authorization)).toEqual([]);
    }
    expect(state.getUserCalls).toBe(1);
    expect(state.queryCalls).toBe(0);
    expect(state.adminClientCalls).toBe(0);
  });

  it("a verified user: the route's 503, before anything is read", async () => {
    state.verified = true;

    const res = await call(route.load, `Bearer ${SENTINEL_TOKEN}`);

    expect(res).toEqual({
      status: 503,
      json: { error: SERVER_FAULT, code: "PLAID_CRYPTO_UNCONFIGURED" },
    });
    expect(state.queryCalls).toBe(0);
    expect(state.adminClientCalls).toBe(0);
  });
});
