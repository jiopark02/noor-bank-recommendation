import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { protectedPrefixesFromMiddleware } from "./protectedPrefixSource";
import { acceptedConsentRows } from "./consentStub";

/**
 * src/middleware.ts on a protected path with a signed-in user: the user must
 * have accepted the current legal documents, executed.
 *
 * The real middleware runs. @supabase/ssr's createServerClient is replaced by
 * a fake that answers getUser with a user, answers user_consents from state
 * (counting reads), and, like a session refresh, writes a rotated auth cookie
 * through the cookie writer it was given.
 *
 * Mutations and the test each one turns red:
 *   M18 the missing-acceptance redirect removed                        -> T18
 *   M19 an unreadable acceptance let through, or sent to /survey       -> T19
 *   M20 the redirect or the 503 built without the refreshed cookies    -> T20
 *   the read made for another user id, or not made                     -> T18
 */

const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const ROTATED = { name: "sb-sentinel-auth-token", value: "rotated-sentinel-value" };

const state = {
  consentRows: [] as unknown[],
  consentError: null as unknown,
  hang: false,
  reads: [] as string[],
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
      // The /admin pages also read the caller's role; this user is an
      // operator, so the acceptance alone decides here.
      rpc: async (fn: string) => {
        if (fn !== "admin_role_self") throw new Error(`unexpected rpc ${fn}`);
        return { data: "operator", error: null };
      },
      from: (table: string) => {
        if (table !== "user_consents") throw new Error(`unexpected table ${table}`);
        return {
          select: () => ({
            eq: (_column: string, value: string) => {
              state.reads.push(value);
              if (state.hang) return new Promise(() => {});
              return Promise.resolve(
                state.consentError
                  ? { data: null, error: state.consentError }
                  : { data: state.consentRows, error: null }
              );
            },
          }),
        };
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

const PROTECTED = protectedPrefixesFromMiddleware();

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.DEMO_DOMAIN;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  state.consentRows = [];
  state.consentError = null;
  state.hang = false;
  state.reads = [];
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

describe("a signed-in user on a protected path", () => {
  it("lists protected prefixes to test", () => {
    expect(PROTECTED.length).toBeGreaterThan(0);
  });

  it.each(PROTECTED.flatMap((p) => [p, `${p}/nested`]))(
    "T18 %s: without the acceptance, 307 to /survey; with it, passed through",
    async (pathname) => {
      const refused = await run(pathname);
      expect(refused.status).toBe(307);
      expect(new URL(refused.headers.get("location") ?? "").pathname).toBe("/survey");

      state.consentRows = acceptedConsentRows();
      const passed = await run(pathname);
      expect(passed.headers.get("location")).toBeNull();
      expect(passed.headers.get("x-middleware-next")).toBe("1");

      expect(state.reads).toEqual([USER_ID, USER_ID]);
    }
  );

  it.each(PROTECTED)("T19 %s: an acceptance that cannot be read is a 503, not a pass or a redirect", async (pathname) => {
    state.consentError = { code: "42P01" };
    const failed = await run(pathname);
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(failed.headers.get("location")).toBeNull();
  });

  it("T19 a read that never answers is a 503 once the time limit passes", async () => {
    vi.useFakeTimers();
    state.hang = true;
    const pending = run("/dashboard");
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await pending;
    expect(res.status).toBe(503);
  });

  it("T20 the redirect and the 503 carry the cookie the session refresh wrote", async () => {
    const redirect = await run("/dashboard");
    expect(redirect.status).toBe(307);
    expect(redirect.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);

    state.consentError = { code: "57014" };
    const failed = await run("/dashboard");
    expect(failed.status).toBe(503);
    expect(failed.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("a path outside the protected prefixes reads no acceptance", async () => {
    const res = await run("/survey");
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(state.reads).toEqual([]);
  });
});
