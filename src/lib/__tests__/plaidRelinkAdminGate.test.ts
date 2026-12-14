import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

/**
 * POST /api/plaid/relink, executed: a missing service-role key is answered as
 * a configuration fault before anything is read.
 *
 * Verifying the token builds the server client, which cannot be built without
 * the key. The route answers that refusal by its cause, so the fault is a 503
 * that names our configuration, not a 401 that blames the caller's session.
 *
 * The real route, the real authenticateWithCause() and the real
 * resolveRequestAuth() run. Faked: the supabase module (the server client
 * throws without the key, as the real constructor does), the Plaid
 * configuration predicates, the row lookup, the decrypt, and the Plaid client's
 * linkTokenCreate. Each fake counts its calls, so "did not run" is observed and
 * not read off the source.
 *
 * Mutations that turn this file red:
 *   - the missing key answered 401                       -> "answers 503"
 *   - the refusal answered with another code or message  -> "answers 503"
 *   - anything read before the token is verified         -> "answers 503" (call counts)
 *   - a verified request refused when the key is there   -> "lets the request through"
 */

const state = {
  adminConfigured: true,
  getUserCalls: 0,
  lookupCalls: 0,
  decryptCalls: 0,
  linkTokenCalls: 0,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    if (!state.adminConfigured) {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
    }
    return {
      auth: {
        getUser: async () => {
          state.getUserCalls++;
          return { data: { user: { id: "user-1" } }, error: null };
        },
      },
      from: withAcceptedConsent(),
    };
  },
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

vi.mock("@/lib/plaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaid")>()),
  isPlaidConfigured: () => true,
  plaidClient: {
    async linkTokenCreate() {
      state.linkTokenCalls++;
      return {
        data: { link_token: "link-sandbox-test", expiration: "2026-11-16T00:00:00Z" },
      };
    },
  },
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
  decryptPlaidAccessToken: () => {
    state.decryptCalls++;
    return "access-sandbox-plain";
  },
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  getPlaidConnectionByItemId: async () => {
    state.lookupCalls++;
    return {
      ok: true,
      connection: { item_id: "item-1", access_token: "v1:a:b:c" },
    };
  },
}));

async function post(): Promise<{ status: number; json: any }> {
  const { POST } = await import("../../app/api/plaid/relink/route");
  const res = await POST(
    new Request("https://noor.test/api/plaid/relink", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ itemId: "item-1" }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  state.adminConfigured = true;
  state.getUserCalls = 0;
  state.lookupCalls = 0;
  state.decryptCalls = 0;
  state.linkTokenCalls = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("relink — the service-role key is a precondition", () => {
  it("answers 503 ADMIN_UNCONFIGURED without the key, before verifying or reading", async () => {
    state.adminConfigured = false;

    const res = await post();

    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "Something went wrong on our end. Please check back in a moment.",
      code: "ADMIN_UNCONFIGURED",
    });
    expect(state.getUserCalls).toBe(0);
    expect(state.lookupCalls).toBe(0);
    expect(state.decryptCalls).toBe(0);
    expect(state.linkTokenCalls).toBe(0);
  });

  it("lets the request through when the key is there", async () => {
    const res = await post();

    expect(res.status).toBe(200);
    expect(res.json.linkToken).toBe("link-sandbox-test");
    expect(state.getUserCalls).toBe(1);
    expect(state.lookupCalls).toBe(1);
    expect(state.linkTokenCalls).toBe(1);
  });
});
