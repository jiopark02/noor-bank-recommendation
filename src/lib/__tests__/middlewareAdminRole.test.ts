import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { acceptedConsentRows } from "./consentStub";

/**
 * src/middleware.ts on the /admin pages, executed: a signed-in user who has
 * accepted the legal documents is served an /admin page only with a role in
 * admin_users, read through admin_role_self() under the user's own session.
 *
 * The real middleware runs. @supabase/ssr's createServerClient is replaced by
 * a fake that answers getUser with a user, answers user_consents with accepted
 * rows, answers rpc from state (counting calls), and, like a session refresh,
 * writes a rotated auth cookie through the cookie writer it was given.
 *
 * Mutations and the test each one turns red:
 *   M14 a user with no role served the page                         -> T14
 *   M15 a role read that fails, throws, times out or answers an
 *       unknown value served the page, or answered 404              -> T15
 *   M16 the 404 or the 503 built without the refreshed cookies       -> T16
 *   the role read made on a path outside /admin, or for a path that
 *   only starts with the same letters                               -> T14
 */

const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const ROTATED = { name: "sb-sentinel-auth-token", value: "rotated-sentinel-value" };

const state = {
  rpc: { data: "operator", error: null } as { data: unknown; error: unknown } | "throw" | "hang",
  rpcCalls: [] as string[],
};

vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createServerClient: (
      _url: string,
      _key: string,
      options: { cookies: { setAll: (c: Array<{ name: string; value: string; options: object }>) => void } }
    ) => ({
      auth: {
        getUser: async () => {
          options.cookies.setAll([{ name: ROTATED.name, value: ROTATED.value, options: { path: "/" } }]);
          return { data: { user: { id: USER_ID } }, error: null };
        },
      },
      from: (table: string) => {
        if (table !== "user_consents") throw new Error(`unexpected table ${table}`);
        return {
          select: () => ({ eq: async () => ({ data: acceptedConsentRows(), error: null }) }),
        };
      },
      rpc: (fn: string) => {
        state.rpcCalls.push(fn);
        if (state.rpc === "throw") return Promise.reject(new Error("sentinel-rpc"));
        if (state.rpc === "hang") return new Promise(() => {});
        return Promise.resolve(state.rpc);
      },
    }),
  };
});

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "DEMO_DOMAIN"] as const;
let savedEnv: Record<string, string | undefined> = {};

async function run(pathname: string) {
  const { middleware } = await import("../../middleware");
  return middleware(new NextRequest(new URL(pathname, "https://app.example.test")));
}

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.DEMO_DOMAIN;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  state.rpc = { data: "operator", error: null };
  state.rpcCalls = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the /admin pages", () => {
  it.each(["/admin", "/admin/health"])("T14 %s: an operator and an executive are served; no role is a 404", async (pathname) => {
    for (const role of ["operator", "executive"]) {
      state.rpc = { data: role, error: null };
      const passed = await run(pathname);
      expect(passed.headers.get("x-middleware-next"), role).toBe("1");
      expect(passed.status, role).toBe(200);
    }
    state.rpc = { data: null, error: null };
    const refused = await run(pathname);
    expect(refused.status).toBe(404);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(refused.headers.get("x-middleware-next")).toBeNull();
    expect(state.rpcCalls).toEqual(["admin_role_self", "admin_role_self", "admin_role_self"]);
  });

  it.each(["/dashboard", "/settings", "/administrator"])("T14 %s reads no role", async (pathname) => {
    state.rpc = { data: null, error: null };
    await run(pathname);
    expect(state.rpcCalls).toEqual([]);
  });

  it.each([
    ["an error", { data: null, error: { code: "PGRST202" } }],
    ["an unknown value", { data: "admin", error: null }],
    ["a throw", "throw" as const],
  ])("T15 a role read with %s is a 503, not a pass and not a 404", async (_label, answer) => {
    state.rpc = answer;
    const res = await run("/admin/health");
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });

  it("T15 a role read that never answers is a 503 once the time limit passes", async () => {
    vi.useFakeTimers();
    state.rpc = "hang";
    const pending = run("/admin/health");
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await pending;
    expect(res.status).toBe(503);
  });

  it("T16 the 404 and the 503 carry the cookie the session refresh wrote", async () => {
    state.rpc = { data: null, error: null };
    const notFound = await run("/admin/health");
    expect(notFound.status).toBe(404);
    expect(notFound.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);

    state.rpc = { data: null, error: { code: "57014" } };
    const failed = await run("/admin/health");
    expect(failed.status).toBe(503);
    expect(failed.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });
});
