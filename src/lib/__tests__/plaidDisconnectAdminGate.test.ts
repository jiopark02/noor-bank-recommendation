import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * /api/plaid/disconnect refuses before it reads anything when the service-role
 * key is missing.
 *
 * WHAT THE REFUSAL IS FOR
 * A client built on the anon key attaches no user JWT, so `auth.uid()` is NULL.
 * Under per-user policies on plaid_connections the row lookup would match zero
 * rows, this route would read that as "already gone", and it would answer
 * 200 { success: true } while the row and its live Plaid Item both survived:
 * the user told their bank was removed when it was not. Verifying the token
 * builds the server client, which cannot be built without the key, so the
 * route is refused there, before the lookup, and answers by the cause: a 503
 * that names our configuration, not a 401 that blames the caller's session.
 *
 * The route runs here with the real authenticateWithCause() and the real
 * resolveRequestAuth(). Faked: the supabase module (the server client throws
 * without the key, as the real constructor does), the Plaid configuration
 * predicates, the row lookup and the revocation, each counting its calls, so
 * "did not run" is observed.
 *
 * Mutations that turn this file red:
 *   - the missing key answered 401, or with success          -> "refuses with a named 503"
 *   - the lookup or the revocation run before verification   -> "refuses with a named 503" (counts), "verifies"
 *   - the route reading the environment variable itself      -> "asks no environment variable"
 */

const state = {
  adminConfigured: true,
  getUserCalls: 0,
  lookupCalls: 0,
  revokeCalls: 0,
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
}));

vi.mock("@/lib/plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
}));

vi.mock("@/lib/plaidApiUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidApiUtils")>()),
  getRevocableConnectionByItemId: async () => {
    state.lookupCalls++;
    return { ok: true, connection: null };
  },
}));

vi.mock("@/lib/plaidRevocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidRevocation")>()),
  liveRevocationDeps: () => ({}),
  revokeAndDeleteConnection: async () => {
    state.revokeCalls++;
    return { itemId: "item-1", ok: true };
  },
}));

async function post(): Promise<{ status: number; json: any }> {
  const { POST } = await import("../../app/api/plaid/disconnect/route");
  const res = await POST(
    new Request("https://noor.test/api/plaid/disconnect", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ itemId: "item-1" }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

/** Resolved against this file, not the cwd, so the probe survives being run from anywhere. */
function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

/**
 * The source with its comments removed, so an assertion can be about the CODE:
 * the route's comment names the environment variable on purpose. Regex-level:
 * a `//` inside a string is treated as a comment start.
 */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const DISCONNECT_SOURCE = "../../app/api/plaid/disconnect/route.ts";

beforeEach(() => {
  state.adminConfigured = true;
  state.getUserCalls = 0;
  state.lookupCalls = 0;
  state.revokeCalls = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/api/plaid/disconnect — the service-role key is a precondition", () => {
  it("refuses with a named 503 and never with success, before anything is read", async () => {
    state.adminConfigured = false;

    const res = await post();

    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "Something went wrong on our end. Please check back in a moment.",
      code: "ADMIN_UNCONFIGURED",
    });
    expect(state.getUserCalls).toBe(0);
    expect(state.lookupCalls).toBe(0);
    expect(state.revokeCalls).toBe(0);
  });

  it("uses the same code string /api/account/delete uses for this fault", () => {
    // One fault, one name in the logs. The two routes answer with different
    // statuses on purpose — each matches its own route's convention — but a
    // support conversation and a log search key on the code.
    const accountDeletion = read("../accountDeletion.ts");

    expect(accountDeletion).toContain("ADMIN_UNCONFIGURED");
  });

  it("verifies the token before the lookup, and looks up before revoking", () => {
    // Source order backs the counts above for the paths that are not executed
    // here: verification is where a missing key is refused.
    const source = withoutComments(read(DISCONNECT_SOURCE));

    const authAt = source.indexOf("await authenticateWithCause(request)");
    const lookupAt = source.indexOf("await getRevocableConnectionByItemId(");
    const revokeAt = source.indexOf("await revokeAndDeleteConnection(");

    expect(authAt).toBeGreaterThan(-1);
    expect(lookupAt).toBeGreaterThan(authAt);
    expect(revokeAt).toBeGreaterThan(lookupAt);
  });

  it("asks no environment variable itself", () => {
    const code = withoutComments(read(DISCONNECT_SOURCE));

    expect(code).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(code).not.toContain("process.env");
  });
});
