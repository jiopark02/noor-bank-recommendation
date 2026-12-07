import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * What a route says when Plaid or the token encryption key is not configured.
 * The body carries a code for logs and support and a general sentence; the
 * name of the missing setting reaches no one.
 *
 * Faked: token verification (a verified user), the configuration predicates,
 * and the Plaid client, which counts its calls.
 *
 * Mutations that turn this file red:
 *   - a route sending the setting's name again, or no code -> T8
 */

const SERVER_FAULT = "Something went wrong on our end. Please check back in a moment.";

const state = { plaidCalls: 0 };

vi.mock("@/lib/apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: true, user: { id: "user-1" } }),
  getAuthenticatedUserIdFromRequest: async () => "user-1",
}));

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("nothing may be read when Plaid is not configured");
  },
  createAdminClient: () => {
    throw new Error("nothing may be read when Plaid is not configured");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/plaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaid")>()),
  isPlaidConfigured: () => false,
  plaidClient: new Proxy(
    {},
    {
      get: () => async () => {
        state.plaidCalls++;
        throw new Error("Plaid must not be called when it is not configured");
      },
    }
  ),
}));

type Handler = (request: NextRequest) => Promise<Response>;

type RouteCase = {
  name: string;
  code: string;
  error: string;
  load: () => Promise<Handler>;
};

const ROUTES: RouteCase[] = [
  {
    name: "finance/summary",
    code: "PLAID_CRYPTO_UNCONFIGURED",
    error: SERVER_FAULT,
    load: async () => (await import("../../app/api/finance/summary/route")).POST as Handler,
  },
  {
    name: "plaid/disconnect",
    code: "PLAID_CRYPTO_UNCONFIGURED",
    error: SERVER_FAULT,
    load: async () => (await import("../../app/api/plaid/disconnect/route")).POST as Handler,
  },
  {
    name: "plaid/relink",
    code: "PLAID_CRYPTO_UNCONFIGURED",
    error: SERVER_FAULT,
    load: async () => (await import("../../app/api/plaid/relink/route")).POST as Handler,
  },
  {
    name: "plaid/exchange-token",
    code: "PLAID_CRYPTO_UNCONFIGURED",
    error: SERVER_FAULT,
    load: async () => (await import("../../app/api/plaid/exchange-token/route")).POST as Handler,
  },
  {
    name: "plaid/create-link-token",
    code: "PLAID_UNCONFIGURED",
    error: "Bank connections aren't available right now. Please try again later.",
    load: async () =>
      (await import("../../app/api/plaid/create-link-token/route")).POST as Handler,
  },
];

beforeEach(() => {
  state.plaidCalls = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

describe.each(ROUTES)("$name — Plaid is not configured", (route) => {
  it("T8: 503 with the route's code and a general sentence, naming no setting", async () => {
    const handler = await route.load();
    const res = await handler(
      new Request("https://noor.test/api/route", {
        method: "POST",
        headers: { authorization: "Bearer token-1", "content-type": "application/json" },
        body: JSON.stringify({ itemId: "item-1", publicToken: "public-1" }),
      }) as unknown as NextRequest
    );
    const text = await res.text();

    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ error: route.error, code: route.code });
    expect(text).not.toMatch(/plaid is not configured|PLAID_CLIENT_ID|PLAID_SECRET|ENCRYPTION_KEY/i);
    expect(state.plaidCalls).toBe(0);
  });
});
