import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { SIGNUP_PAUSED_MESSAGE } from "../emailSignup";

/**
 * POST /api/auth/resend-confirmation while signups are paused, executed. The
 * real route runs; faked are the body reader (to count reads), next/server's
 * `after` (to count scheduled work), the admin client (to count lookups) and
 * the senders.
 *
 * Mutations and the test each one turns red:
 *   the pause gate removed                                      -> RP1
 *   the pause gate moved after the body read                    -> RP1
 *   the pause gate moved after the answer, into the scheduled work -> RP1
 *   the gate reading "true" loosely (case-insensitive, truthy)  -> RP2
 *   the gate closing for values other than exactly "true"       -> RP2
 */

const state = {
  bodyReads: 0,
  afterTasks: [] as Array<() => unknown>,
  rpcCalls: [] as string[],
  adminClients: 0,
};

vi.mock("@/lib/boundedRequestJson", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../boundedRequestJson")>();
  return {
    ...actual,
    readRequestJsonWithByteLimit: (...args: Parameters<typeof actual.readRequestJsonWithByteLimit>) => {
      state.bodyReads += 1;
      return actual.readRequestJsonWithByteLimit(...args);
    },
  };
});

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (task: () => unknown) => {
      state.afterTasks.push(task);
    },
  };
});

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => {
    state.adminClients += 1;
    return {
      auth: { admin: {} },
      rpc: async (fn: string) => {
        state.rpcCalls.push(fn);
        if (fn === "prelogin_request_claim") return { data: true, error: null };
        return { data: [], error: null };
      },
    };
  },
  isSupabaseAdminConfigured: () => true,
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => true,
  sendAccountExistsEmail: async () => true,
}));

async function post(): Promise<{ status: number; json: Record<string, unknown> }> {
  const { POST } = await import("../../app/api/auth/resend-confirmation/route");
  const res = await POST(
    new Request("https://noor.test/api/auth/resend-confirmation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ann@example.com" }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function runAfter(): Promise<void> {
  const tasks = state.afterTasks.splice(0);
  for (const task of tasks) await task();
}

beforeEach(() => {
  state.bodyReads = 0;
  state.afterTasks = [];
  state.rpcCalls = [];
  state.adminClients = 0;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sentinel-service-role-key-for-tests");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the resend route while signups are paused", () => {
  it("RP1 SIGNUP_DISABLED exactly \"true\": 403 with the pause message, the body never read, nothing looked up or scheduled", async () => {
    vi.stubEnv("SIGNUP_DISABLED", "true");
    const res = await post();
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ success: false, message: SIGNUP_PAUSED_MESSAGE });
    expect(state.bodyReads).toBe(0);
    expect(state.afterTasks).toEqual([]);
    expect(state.adminClients).toBe(0);
    expect(state.rpcCalls).toEqual([]);
  });

  it.each([["TRUE"], [""], [undefined]])(
    "RP2 SIGNUP_DISABLED %j does not close it: the body is read, the answer is 200, the lookup is scheduled",
    async (value) => {
      if (value === undefined) {
        vi.stubEnv("SIGNUP_DISABLED", undefined as unknown as string);
      } else {
        vi.stubEnv("SIGNUP_DISABLED", value);
      }
      const res = await post();
      expect(res.status).toBe(200);
      expect(state.bodyReads).toBe(1);
      expect(state.afterTasks).toHaveLength(1);
      await runAfter();
      expect(state.rpcCalls).toEqual(["prelogin_request_claim", "auth_user_lookup_by_email"]);
    }
  );
});
