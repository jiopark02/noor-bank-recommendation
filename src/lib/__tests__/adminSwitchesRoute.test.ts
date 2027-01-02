import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { normalizeReason, parsePress } from "../opsSwitchAdmin";

/**
 * GET and POST /api/admin/switches, executed. The route is real; requireAdmin
 * and the service-role client are faked from state, and the client records
 * every call it receives.
 *
 * Mutations and the test each one turns red:
 *   the 403 return after requireAdmin removed                          -> refused callers
 *   the reason check removed or loosened                               -> a reason out of bounds
 *   the key allowlist removed                                          -> an unknown key
 *   the actor read from the body instead of the verified admin         -> the actor
 *   a user id, an email or a cron row added to the GET answer          -> the GET answer
 */

const ADMIN = { userId: "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11", email: "admin@example.test", role: "executive" as const };

const state = {
  admin: ADMIN as typeof ADMIN | null,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcError: null as unknown,
  tablesRead: [] as string[],
};

const SWITCH_ROWS = [
  "app",
  "signup_email",
  "chat",
  "bank_connect",
  "cron_summarize",
  "cron_extract_facts",
  "cron_prune",
].map((key) => ({ key, stopped: key === "chat", updated_at: "2026-12-18T00:00:00Z" }));

const EVENT_ROWS = [
  {
    switch_key: "chat",
    stopped: true,
    reason: "model outage",
    actor_role: "operator",
    created_at: "2026-12-18T00:00:00Z",
  },
];

vi.mock("@/lib/apiAuth", () => ({
  requireAdmin: async () => state.admin,
}));

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return { data: null, error: state.rpcError };
    },
    from: (table: string) => {
      state.tablesRead.push(table);
      if (table === "ops_switches") {
        return { select: async () => ({ data: SWITCH_ROWS, error: null }) };
      }
      if (table === "ops_switch_events") {
        return {
          select: () => ({
            order: () => ({ limit: async () => ({ data: EVENT_ROWS, error: null }) }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  }),
}));

function post(body: unknown): NextRequest {
  return new NextRequest("https://noor.test/api/admin/switches", {
    method: "POST",
    headers: { authorization: "Bearer sentinel", "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function get(): NextRequest {
  return new NextRequest("https://noor.test/api/admin/switches", {
    method: "GET",
    headers: { authorization: "Bearer sentinel" },
  });
}

beforeEach(() => {
  state.admin = ADMIN;
  state.rpcCalls = [];
  state.rpcError = null;
  state.tablesRead = [];
  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a caller who is not an administrator", () => {
  it("refused callers: 403 on GET and POST, and nothing is read or written", async () => {
    state.admin = null;
    const { GET, POST } = await import("../../app/api/admin/switches/route");
    expect((await GET(get())).status).toBe(403);
    expect((await POST(post({ key: "chat", stopped: true, reason: "a good reason" }))).status).toBe(403);
    expect(state.rpcCalls).toEqual([]);
    expect(state.tablesRead).toEqual([]);
  });
});

describe("POST", () => {
  it.each([
    ["empty", ""],
    ["four characters", "abcd"],
    ["only spaces around three", "   abc   "],
    ["501 characters", "x".repeat(501)],
    ["not a string", 12345],
    ["missing", undefined],
  ])("a reason out of bounds (%s) is a 400 with no write", async (_label, reason) => {
    const { POST } = await import("../../app/api/admin/switches/route");
    const res = await POST(post({ key: "chat", stopped: true, reason }));
    expect(res.status).toBe(400);
    expect(state.rpcCalls).toEqual([]);
  });

  it("a reason of exactly 5 and exactly 500 characters is accepted", async () => {
    const { POST } = await import("../../app/api/admin/switches/route");
    expect((await POST(post({ key: "chat", stopped: true, reason: "12345" }))).status).toBe(200);
    expect((await POST(post({ key: "chat", stopped: false, reason: "x".repeat(500) }))).status).toBe(200);
    expect(state.rpcCalls).toHaveLength(2);
  });

  it.each([["not_a_switch"], [""], [7], [null]])("an unknown key (%s) is a 400 with no write", async (key) => {
    const { POST } = await import("../../app/api/admin/switches/route");
    const res = await POST(post({ key, stopped: true, reason: "a good reason" }));
    expect(res.status).toBe(400);
    expect(state.rpcCalls).toEqual([]);
  });

  it("a stopped value that is not a boolean is a 400", async () => {
    const { POST } = await import("../../app/api/admin/switches/route");
    expect((await POST(post({ key: "chat", stopped: "true", reason: "a good reason" }))).status).toBe(400);
    expect((await POST(post("not json"))).status).toBe(400);
    expect(state.rpcCalls).toEqual([]);
  });

  it("the actor is the verified admin; a user id or role in the body is ignored", async () => {
    const { POST } = await import("../../app/api/admin/switches/route");
    const res = await POST(
      post({
        key: "chat",
        stopped: true,
        reason: "  model outage  ",
        p_actor: "11111111-1111-1111-1111-111111111111",
        actor: "11111111-1111-1111-1111-111111111111",
        actorRole: "operator",
        role: "operator",
      })
    );
    expect(res.status).toBe(200);
    expect(state.rpcCalls).toEqual([
      {
        fn: "ops_switch_set",
        args: {
          p_key: "chat",
          p_stopped: true,
          p_reason: "model outage",
          p_actor: ADMIN.userId,
          p_actor_role: "executive",
        },
      },
    ]);
  });

  it("a failed write is a 500 and says nothing about why", async () => {
    state.rpcError = { code: "42501", message: "sentinel-secret" };
    const { POST } = await import("../../app/api/admin/switches/route");
    const res = await POST(post({ key: "chat", stopped: true, reason: "a good reason" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("sentinel-secret");
  });

  it("the reason is not written to any log", async () => {
    const spies = (["error", "warn", "info", "log"] as const).map((m) => vi.spyOn(console, m));
    const { POST } = await import("../../app/api/admin/switches/route");
    await POST(post({ key: "chat", stopped: true, reason: "sentinel-reason-text" }));
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain("sentinel-reason-text");
    }
  });
});

describe("GET", () => {
  it("the GET answer: every switch, the recent presses and the caller's role, and no user id, email or cron row", async () => {
    const { GET } = await import("../../app/api/admin/switches/route");
    const res = await GET(get());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.role).toBe("executive");
    expect(body.switches).toHaveLength(7);
    expect(body.events).toEqual(EVENT_ROWS);
    const text = JSON.stringify(body);
    expect(text).not.toContain(ADMIN.userId);
    expect(text).not.toContain(ADMIN.email);
    expect(state.tablesRead.sort()).toEqual(["ops_switch_events", "ops_switches"]);
  });
});

describe("the press parser", () => {
  it("counts a surrogate pair as one character, as the database does", () => {
    expect(normalizeReason("\u{1F600}\u{1F600}\u{1F600}\u{1F600}")).toBeNull();
    expect(normalizeReason("\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}")).not.toBeNull();
  });

  it("reads only key, stopped and reason", () => {
    const parsed = parsePress({ key: "app", stopped: false, reason: "all clear", extra: 1 });
    expect(parsed).toEqual({ ok: true, press: { key: "app", stopped: false, reason: "all clear" } });
  });
});
