import { readFileSync } from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * src/middleware.ts reads the app switch on the app's own pages, executed, and
 * only logs what it read: nothing it reads changes any response.
 *
 * The real middleware runs. @supabase/ssr's createServerClient is replaced by
 * a fake with no session; @supabase/supabase-js's createClient by a fake that
 * records how it was built and answers ops_app_stopped from state.
 *
 * Mutations and the test each one turns red:
 *   the read made on a page outside the app's own list, or not made on one -> where
 *   the read made without waiting for it to be requested after the answer
 *     (a read that blocks or fails the request)                            -> never reaches the request
 *   the read built from the visitor's cookies or token                     -> carries nothing of the visitor
 *   the read made on every request instead of from the instance's cache    -> the cache lives between requests
 *   a stopped answer changing the response                                 -> blocks nothing
 *   the service-role key or client named in the middleware                 -> names no service-role key
 */

const state = {
  rpc: { data: false, error: null } as { data: unknown; error: unknown } | "throw",
  rpcCalls: [] as string[],
  clients: [] as Array<{ url: string; key: string; options: Record<string, unknown> }>,
};

vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/supabase-js")>();
  return {
    ...actual,
    createClient: (url: string, key: string, options: Record<string, unknown>) => {
      state.clients.push({ url, key, options });
      return {
        rpc: (fn: string) => {
          state.rpcCalls.push(fn);
          if (state.rpc === "throw") return Promise.reject(new Error("sentinel-rpc"));
          return Promise.resolve(state.rpc);
        },
      };
    },
  };
});

vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createServerClient: () => ({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    }),
  };
});

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "DEMO_DOMAIN"] as const;
let savedEnv: Record<string, string | undefined> = {};
let infoLines: string[] = [];

function fakeEvent() {
  const pending: Array<Promise<unknown>> = [];
  return {
    event: { waitUntil: (p: Promise<unknown>) => pending.push(p) } as never,
    settle: () => Promise.all(pending),
    count: () => pending.length,
  };
}

async function run(pathname: string, options: { event?: ReturnType<typeof fakeEvent> | null; cookie?: string } = {}) {
  const { middleware } = await import("../../middleware");
  const event = options.event === undefined ? fakeEvent() : options.event;
  const request = new NextRequest(new URL(pathname, "https://app.example.test"), {
    headers: options.cookie ? { cookie: options.cookie } : {},
  });
  const response = await middleware(request, event ? event.event : undefined);
  if (event) await event.settle();
  return response;
}

beforeEach(() => {
  vi.resetModules();
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.DEMO_DOMAIN;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  state.rpc = { data: false, error: null };
  state.rpcCalls = [];
  state.clients = [];
  infoLines = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    infoLines.push(String(line));
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SWITCH_LINE = /^\[ops-switch\] read source=middleware ms=\d+ result=(ok|failed)$/;

describe("where the switch is read", () => {
  it.each(["/dashboard", "/dashboard/x", "/money", "/settings", "/chat", "/plan", "/survey", "/forgot-password"])(
    "where: %s reads it once and logs one line",
    async (pathname) => {
      await run(pathname);
      expect(state.rpcCalls).toEqual(["ops_app_stopped"]);
      expect(infoLines).toHaveLength(1);
      expect(infoLines[0]).toMatch(SWITCH_LINE);
      expect(infoLines[0]).toContain("result=ok");
    }
  );

  it.each(["/", "/login", "/auth/callback", "/admin", "/admin/health", "/terms", "/privacy", "/demo", "/waitlist", "/planning", "/dashboardx"])(
    "where: %s reads nothing",
    async (pathname) => {
      await run(pathname);
      expect(state.rpcCalls).toEqual([]);
      expect(infoLines).toEqual([]);
    }
  );

  it("where: with no event from the runtime nothing is read", async () => {
    await run("/dashboard", { event: null });
    expect(state.rpcCalls).toEqual([]);
  });

  it("where: with no Supabase setting nothing is read", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    await run("/survey");
    expect(state.rpcCalls).toEqual([]);
  });
});

describe("what the read is", () => {
  it("never reaches the request: a read that fails, throws or answers nonsense leaves the response as it was", async () => {
    const baseline = await run("/dashboard");
    for (const answer of [{ data: null, error: { code: "42883" } }, { data: "yes", error: null }, "throw" as const]) {
      vi.resetModules();
      state.rpc = answer;
      const res = await run("/dashboard");
      expect(res.status).toBe(baseline.status);
      expect(res.headers.get("location")).toBe(baseline.headers.get("location"));
    }
    expect(infoLines.some((line) => line.includes("result=failed"))).toBe(true);
  });

  it("blocks nothing: a stopped app answers the same as a running one", async () => {
    const running = await run("/survey");
    vi.resetModules();
    state.rpc = { data: true, error: null };
    const stopped = await run("/survey");
    expect(stopped.status).toBe(running.status);
    expect(stopped.headers.get("x-middleware-next")).toBe(running.headers.get("x-middleware-next"));
    const dash = await run("/dashboard");
    expect(dash.status).toBe(307);
    expect(new URL(dash.headers.get("location") ?? "").pathname).toBe("/login");
  });

  it("carries nothing of the visitor: the client has the anon key, no session, and no cookie or token", async () => {
    await run("/dashboard", { cookie: "sb-sentinel-auth-token=expired-sentinel; other=1" });
    expect(state.clients).toHaveLength(1);
    const [client] = state.clients;
    expect(client.url).toBe("http://127.0.0.1:9");
    expect(client.key).toBe("test-anon-key");
    expect(client.options).toEqual({
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    expect(JSON.stringify(state.clients)).not.toContain("expired-sentinel");
  });
});

describe("the cache between requests", () => {
  it("the cache lives between requests: twelve requests in a minute make a few reads, not twelve", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const { middleware } = await import("../../middleware");
    for (let i = 0; i < 12; i++) {
      const event = fakeEvent();
      await middleware(
        new NextRequest(new URL("/dashboard", "https://app.example.test")),
        event.event
      );
      await event.settle();
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(state.rpcCalls).toHaveLength(4);
    expect(infoLines).toHaveLength(4);
  });
});

describe("the middleware's source", () => {
  it("names no service-role key and builds no admin client", () => {
    const source = readFileSync(path.join(__dirname, "../../middleware.ts"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(source).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|createAdminClient|createServerClient\(\)/);
  });
});
