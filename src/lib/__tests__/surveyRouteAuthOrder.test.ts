import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/survey chooses its path by verifying the token first. This file
 * holds the premise that makes that order safe for the signup step: a request
 * with no Authorization header reaches the signup step without the auth
 * server being asked anything, so the step's answer waits on nothing outside
 * the process.
 *
 * The real route and the real apiAuth.ts run; the supabase module is faked so
 * that the server client's getUser counts its calls.
 *
 * Mutations and the test each one turns red:
 *   the token verified even when there is no header        -> AO1
 *   a header that does not verify answered as a signup     -> AO2
 */

const state = {
  getUserCalls: 0,
  afterTasks: [] as Array<() => unknown>,
};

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
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.getUserCalls += 1;
        return { data: { user: null }, error: null };
      },
    },
  }),
  createAdminClient: () => ({
    auth: { admin: {} },
    rpc: async (fn: string) =>
      fn === "prelogin_request_claim"
        ? { data: true, error: null }
        : { data: [], error: null },
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => true,
  sendAccountExistsEmail: async () => true,
}));

async function post(headers: Record<string, string>): Promise<number> {
  const { POST } = await import("../../app/api/survey/route");
  const res = await POST(
    new Request("https://noor.test/api/survey", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email: "ann@example.com" }),
    }) as unknown as NextRequest
  );
  return res.status;
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  state.getUserCalls = 0;
  state.afterTasks = [];
  delete process.env.SIGNUP_DISABLED;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sentinel-service-role-key-for-tests");
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  vi.unstubAllEnvs();
});

describe("survey route: path choice", () => {
  it("AO1 no Authorization header: the auth server is not asked, and the signup step runs", async () => {
    expect(await post({})).toBe(200);
    expect(state.getUserCalls).toBe(0);
    expect(state.afterTasks).toHaveLength(1);
  });

  it("AO2 a header the auth server does not accept: one verification, 401, no signup step", async () => {
    expect(await post({ authorization: "Bearer not-a-token" })).toBe(401);
    expect(state.getUserCalls).toBe(1);
    expect(state.afterTasks).toEqual([]);
  });
});
