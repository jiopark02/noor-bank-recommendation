import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { makeFakeClaim } from "./preloginFakeClaim";
import { PRELOGIN_CHECK_CODE, PRELOGIN_LIMIT_CODE } from "../preloginRateLimit";

/**
 * POST /api/auth/resend-confirmation under the per-network limit, executed.
 * The real route, resendConfirmation.ts and preloginRateLimit.ts run; faked
 * are the admin client (its claim rpc counts like the database function,
 * preloginFakeClaim.ts), next/server's `after` and the sender.
 *
 * Mutations of route.ts and the test each one turns red:
 *   the claim removed                                       -> RL1, RL2
 *   the claim moved into the scheduled work                  -> RL1, RL2
 *   a claim error let through                                -> RL3
 *   the address mixed into the key or the rpc arguments      -> RL4
 *   the claim made before the pause gate or the format check -> RL5
 *   the bucket shared with another route                     -> RL1
 */

const SERVICE_KEY = "sentinel-service-role-key-for-tests";
const NETWORK = "2001:db8:abcd:12::7";

const fake = makeFakeClaim();

const state = {
  afterTasks: [] as Array<() => unknown>,
  otherRpc: [] as string[],
  sends: 0,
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
  createAdminClient: () => ({
    auth: { admin: {} },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "prelogin_request_claim") {
        return fake.claim(args as Parameters<typeof fake.claim>[0]);
      }
      state.otherRpc.push(fn);
      return { data: [], error: null };
    },
  }),
  isSupabaseAdminConfigured: () => true,
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => {
    state.sends += 1;
    return true;
  },
  sendAccountExistsEmail: async () => true,
}));

async function post(
  email: string,
  network: string = NETWORK
): Promise<{ status: number; json: Record<string, unknown> }> {
  const { POST } = await import("../../app/api/auth/resend-confirmation/route");
  const res = await POST(
    new Request("https://noor.test/api/auth/resend-confirmation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": network },
      body: JSON.stringify({ email }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function runAfter(): Promise<void> {
  const tasks = state.afterTasks.splice(0);
  for (const task of tasks) await task();
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fake.reset();
  state.afterTasks = [];
  state.otherRpc = [];
  state.sends = 0;
  delete process.env.SIGNUP_DISABLED;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
  info.mockRestore();
  delete process.env.SIGNUP_DISABLED;
  vi.unstubAllEnvs();
});

describe("the resend route under the per-network limit", () => {
  it("RL1 the first ten requests from one network pass; the eleventh is 429", async () => {
    for (let i = 1; i <= 10; i++) {
      expect((await post(`user${i}@example.com`)).status, `request ${i}`).toBe(200);
    }
    expect(state.afterTasks).toHaveLength(10);
    const eleventh = await post("user11@example.com");
    expect(eleventh.status).toBe(429);
    expect(eleventh.json.code).toBe(PRELOGIN_LIMIT_CODE);
    expect(state.afterTasks).toHaveLength(10);
    expect(fake.calls.every((c) => c.p_bucket === "resend")).toBe(true);
  });

  it("RL1 the same /64 shares one count; another /64 does not", async () => {
    for (let i = 1; i <= 10; i++) await post(`user${i}@example.com`);
    expect((await post("user11@example.com", "2001:db8:abcd:12:ffff::1")).status).toBe(429);
    expect((await post("user11@example.com", "2001:db8:abcd:13::7")).status).toBe(200);
  });

  it("RL2 a held claim: 429, nothing scheduled, nothing looked up or sent", async () => {
    fake.force({ data: false, error: null });
    const res = await post("ann@example.com");
    expect(res.status).toBe(429);
    expect(state.afterTasks).toEqual([]);
    await runAfter();
    expect(state.otherRpc).toEqual([]);
    expect(state.sends).toBe(0);
  });

  it.each([
    ["an rpc error", { data: null, error: { code: "PGRST202" } }],
    ["a throw", "throw" as const],
  ])("RL3 %s: 503, nothing scheduled", async (_label, answer) => {
    fake.force(answer);
    const res = await post("ann@example.com");
    expect(res.status).toBe(503);
    expect(res.json.code).toBe(PRELOGIN_CHECK_CODE);
    expect(state.afterTasks).toEqual([]);
  });

  it("RL4 the claim carries no part of the address or the network", async () => {
    await post("first.person@example.com");
    const sent = JSON.stringify(fake.calls);
    for (const part of ["first.person", "example", "@", "2001:db8"]) {
      expect(sent, part).not.toContain(part);
    }
  });

  it("RL5 a paused signup or a malformed address is answered before any claim", async () => {
    process.env.SIGNUP_DISABLED = "true";
    expect((await post("ann@example.com")).status).toBe(403);
    delete process.env.SIGNUP_DISABLED;
    expect((await post("not-an-address")).status).toBe(400);
    expect(fake.calls).toEqual([]);
  });

  it("RL6 the refusal log line holds the bucket and the outcome only", async () => {
    fake.force({ data: false, error: null });
    await post("ann@example.com");
    // A held claim is the limit working: an info line, and no warning.
    const lines = info.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
    expect(lines).toEqual(["[prelogin-limit] bucket=resend outcome=held"]);
    expect(warn).not.toHaveBeenCalled();
  });
});
