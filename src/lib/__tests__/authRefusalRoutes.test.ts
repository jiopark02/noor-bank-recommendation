import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * The user routes answering a refused request, executed with the real
 * resolveRequestAuth(). Faked: the supabase module, and the Plaid
 * configuration predicates (both report configured). The server client
 * counts every call past token verification, so "nothing ran after the
 * refusal" is observed rather than assumed.
 *
 * Mutations that turn this file red:
 *   - a route answering every refusal with 401             -> T5, T6
 *   - a route back on a helper that drops the cause        -> T5, T6
 *   - a configuration check put in front of authentication -> T7
 *   - a handler file naming a helper that drops the cause  -> T12
 */

const SENTINEL_TOKEN = "sentinel-access-token-3b9d";
const SERVER_FAULT = "Something went wrong on our end. Please check back in a moment.";
const AUTH_UNAVAILABLE =
  "We couldn't confirm your sign-in right now. Please try again in a moment.";

const state = {
  adminConfigured: true,
  getUserThrows: false,
  serverClientCalls: 0,
  getUserCalls: 0,
  queryCalls: 0,
  adminClientCalls: 0,
};

function countingQuery(): unknown {
  state.queryCalls++;
  throw new Error("nothing may be read after a refused authentication");
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    state.serverClientCalls++;
    if (!state.adminConfigured) {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
    }
    return {
      auth: {
        getUser: async () => {
          state.getUserCalls++;
          if (state.getUserThrows) throw new Error("network down");
          return { data: { user: { id: "user-1" } }, error: null };
        },
      },
      from: countingQuery,
      rpc: countingQuery,
    };
  },
  createAdminClient: () => {
    state.adminClientCalls++;
    throw new Error("the admin client must not be built after a refusal");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

// Plaid configured, so a route that checks it before authenticating reaches
// the authentication.
vi.mock("@/lib/plaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaid")>()),
  isPlaidConfigured: () => true,
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
}));

type Handler = (request: NextRequest) => Promise<Response>;

type RouteCase = {
  name: string;
  method: "GET" | "POST";
  load: () => Promise<Handler>;
};

const ROUTES: RouteCase[] = [
  {
    name: "chat POST",
    method: "POST",
    load: async () => (await import("../../app/api/chat/route")).POST as Handler,
  },
  {
    name: "chat GET",
    method: "GET",
    load: async () => (await import("../../app/api/chat/route")).GET as Handler,
  },
  {
    name: "plaid/connections GET",
    method: "GET",
    load: async () => (await import("../../app/api/plaid/connections/route")).GET as Handler,
  },
  {
    name: "account/delete POST",
    method: "POST",
    load: async () => (await import("../../app/api/account/delete/route")).POST as Handler,
  },
  {
    name: "finance/summary POST",
    method: "POST",
    load: async () => (await import("../../app/api/finance/summary/route")).POST as Handler,
  },
  {
    name: "plaid/disconnect POST",
    method: "POST",
    load: async () => (await import("../../app/api/plaid/disconnect/route")).POST as Handler,
  },
  {
    name: "plaid/relink POST",
    method: "POST",
    load: async () => (await import("../../app/api/plaid/relink/route")).POST as Handler,
  },
  {
    name: "account/export GET",
    method: "GET",
    load: async () => (await import("../../app/api/account/export/route")).GET as Handler,
  },
  {
    name: "auth/sync-profile POST",
    method: "POST",
    load: async () => (await import("../../app/api/auth/sync-profile/route")).POST as Handler,
  },
];

async function call(
  route: RouteCase,
  authorization: string | null
): Promise<{ status: number; json: unknown }> {
  const handler = await route.load();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  const res = await handler(
    new Request("https://noor.test/api/route", {
      method: route.method,
      headers,
      body: route.method === "POST" ? JSON.stringify({ itemId: "item-1" }) : undefined,
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  state.adminConfigured = true;
  state.getUserThrows = false;
  state.serverClientCalls = 0;
  state.getUserCalls = 0;
  state.queryCalls = 0;
  state.adminClientCalls = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(ROUTES)("$name — a refused authentication", (route) => {
  it("T5: without the service-role key, a request with a token gets 503 ADMIN_UNCONFIGURED", async () => {
    state.adminConfigured = false;

    const res = await call(route, `Bearer ${SENTINEL_TOKEN}`);

    expect(res).toEqual({
      status: 503,
      json: { error: SERVER_FAULT, code: "ADMIN_UNCONFIGURED" },
    });
    expect(state.getUserCalls).toBe(0);
    expect(state.queryCalls).toBe(0);
    expect(state.adminClientCalls).toBe(0);
  });

  it("T6: an auth server that gave no answer gets 503 AUTH_UNAVAILABLE", async () => {
    state.getUserThrows = true;

    const res = await call(route, `Bearer ${SENTINEL_TOKEN}`);

    expect(res).toEqual({
      status: 503,
      json: { error: AUTH_UNAVAILABLE, code: "AUTH_UNAVAILABLE" },
    });
    expect(state.getUserCalls).toBe(1);
    expect(state.queryCalls).toBe(0);
    expect(state.adminClientCalls).toBe(0);
  });

  it("T7: without the key, a request with no Authorization header still gets the plain 401", async () => {
    state.adminConfigured = false;

    const res = await call(route, null);

    expect(res).toEqual({ status: 401, json: { error: "Unauthorized" } });
    expect(state.serverClientCalls).toBe(0);
    expect(state.queryCalls).toBe(0);
    expect(state.adminClientCalls).toBe(0);
  });
});

/** The source with its comments removed, so the probe is about code. */
function code(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("the handler files answer by the cause", () => {
  // Source probe, beside the execution above: a path the execution does not
  // reach could still call a helper that drops the cause.
  it.each([
    "../../app/api/chat/route.ts",
    "../../app/api/plaid/connections/route.ts",
    "../../app/api/account/delete/route.ts",
    "../../app/api/finance/summary/route.ts",
    "../../app/api/plaid/disconnect/route.ts",
    "../../app/api/plaid/relink/route.ts",
    "../../app/api/account/export/route.ts",
    "../../app/api/auth/sync-profile/route.ts",
  ])("T12: %s names no helper that drops the cause", (path) => {
    const source = code(path);
    expect(source).toContain("authRefusalResponse(");
    expect(source).not.toContain("getAuthenticatedUserIdFromRequest");
    expect(source).not.toContain("getAuthenticatedUserFromRequest");
    expect(source).not.toMatch(/\bauthenticate\(/);
    expect(source).not.toContain('{ error: "Unauthorized" }');
  });
});
