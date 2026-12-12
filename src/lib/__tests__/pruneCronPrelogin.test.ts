import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { makeFakeClient, type FakeOptions } from "./householdFakeClient";
import { PRELOGIN_RETENTION_SECONDS } from "../preloginRateLimit";

/**
 * GET /api/cron/prune-household-invites also deletes old rows of the
 * per-network request limit, executed. The real route, the real household
 * prune and the real prunePreloginRequests run; faked is the service-role
 * client (householdFakeClient.ts).
 *
 * Mutations and the test each one turns red:
 *   the prelogin prune call removed                                -> CP1
 *   the retention passed as anything but the constant              -> CP1
 *   the prelogin prune skipped when the invite prune fails         -> CP2
 *   a failed prelogin prune changing the route's answer            -> CP3
 *   the error text, not the code, put in the prelogin log line     -> CP3
 *   the prelogin prune run before the bearer check                 -> CP4
 */

const SECRET = "sentinel-cron-secret-prelogin-3b";
const SENTINEL_ERROR = "sentinel-prelogin-prune-error-text";

const state = {
  fake: makeFakeClient(),
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("the cron route must not build a server client");
  },
  createAdminClient: () => state.fake.client,
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

function setFake(options: FakeOptions): void {
  state.fake = makeFakeClient(options);
}

async function call(
  authorization: string | null = `Bearer ${SECRET}`
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (authorization !== null) headers.authorization = authorization;
  const { GET } = await import("../../app/api/cron/prune-household-invites/route");
  const res = await GET(
    new Request("https://noor.test/api/cron/prune-household-invites", {
      method: "GET",
      headers,
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json() };
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];
const savedSecret = process.env.CRON_SECRET;

function consoleText(): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((a: unknown) => String(a)).join(" "))
    .join("\n");
}

function preloginCalls(): Array<[string, Record<string, unknown>]> {
  return state.fake.rpcCalls.filter(([fn]) => fn === "prelogin_request_prune");
}

beforeEach(() => {
  setFake({
    rpc: {
      household_invites_prune_expired: { data: 2, error: null },
      prelogin_request_prune: { data: 5, error: null },
    },
  });
  process.env.CRON_SECRET = SECRET;
  spies.push(
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "info").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {})
  );
});

afterEach(() => {
  while (spies.length > 0) spies.pop()?.mockRestore();
  if (savedSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedSecret;
});

describe("prune cron: the per-network request rows", () => {
  it("CP1 after the invite prune, one prelogin prune call with the retention, logged with its count", async () => {
    expect(PRELOGIN_RETENTION_SECONDS).toBe(86_400);
    const r = await call();
    expect(r).toEqual({ status: 200, json: { success: true, deleted: 2 } });
    expect(state.fake.rpcCalls).toEqual([
      ["household_invites_prune_expired", {}],
      ["prelogin_request_prune", { p_retention_seconds: PRELOGIN_RETENTION_SECONDS }],
    ]);
    expect(consoleText()).toContain("[prelogin-prune] outcome=ok deleted=5");
  });

  it("CP2 a failed invite prune still runs the prelogin prune, and the answer is the invite prune's 500", async () => {
    setFake({
      rpc: {
        household_invites_prune_expired: { data: null, error: { code: "P0001" } },
        prelogin_request_prune: { data: 1, error: null },
      },
    });
    const r = await call();
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ success: false, error: "Prune failed" });
    expect(preloginCalls()).toHaveLength(1);
    expect(consoleText()).toContain("[prelogin-prune] outcome=ok deleted=1");
  });

  it.each([
    ["an error", { data: null, error: { code: "42883", message: SENTINEL_ERROR } }, "42883"],
    ["a missing function", undefined, "PGRST202"],
    ["a throw", "throw" as const, "throw"],
    ["a non-number", { data: "5", error: null }, "bad_answer"],
  ])("CP3 the prelogin prune failing with %s leaves the answer as it was and logs the code only", async (_label, answer, code) => {
    const rpc: FakeOptions["rpc"] = {
      household_invites_prune_expired: { data: 2, error: null },
    };
    if (answer !== undefined) rpc.prelogin_request_prune = answer;
    setFake({ rpc });
    const r = await call();
    expect(r).toEqual({ status: 200, json: { success: true, deleted: 2 } });
    const text = consoleText();
    expect(text).toContain("[household-prune] outcome=ok deleted=2");
    expect(text).toContain(`[prelogin-prune] outcome=failed code=${code}`);
    expect(text).not.toContain(SENTINEL_ERROR);
    expect(text).not.toContain("sentinel-rpc-throw-text");
    expect(text).not.toContain("sentinel-missing-function");
  });

  it.each([
    ["no header", null],
    ["a different secret", "Bearer not-the-secret"],
  ])("CP4 %s: 401 and no prelogin prune", async (_label, authorization) => {
    const r = await call(authorization);
    expect(r.status).toBe(401);
    expect(preloginCalls()).toEqual([]);
  });
});
