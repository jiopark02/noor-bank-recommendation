import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { makeFakeClaim } from "./preloginFakeClaim";
import { PRELOGIN_CHECK_CODE, PRELOGIN_LIMIT_CODE } from "../preloginRateLimit";

/**
 * POST /api/waitlist under the per-network limit, executed. The real route
 * and preloginRateLimit.ts run; faked are the admin client (its claim rpc
 * counts like the database function, preloginFakeClaim.ts; its insert
 * records) and the sender.
 *
 * Mutations of route.ts and the test each one turns red:
 *   the claim removed                                   -> WL1, WL2
 *   the claim moved after the insert or the mail         -> WL2
 *   a claim error let through                            -> WL3
 *   the claim made before the format check               -> WL4
 *   a duplicate answered differently from before         -> WL5
 */

const SERVICE_KEY = "sentinel-service-role-key-for-tests";

const fake = makeFakeClaim();

const state = {
  inserts: [] as unknown[],
  insertError: null as { code: string } | null,
  sends: [] as string[],
};

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "prelogin_request_claim") {
        return fake.claim(args as Parameters<typeof fake.claim>[0]);
      }
      return { data: null, error: { code: "42883" } };
    },
    from: (table: string) => ({
      insert: async (row: unknown) => {
        state.inserts.push({ table, row });
        return { error: state.insertError };
      },
    }),
  }),
}));

vi.mock("@/lib/email", () => ({
  sendWaitlistConfirmationEmail: async (to: string) => {
    state.sends.push(to);
    return true;
  },
}));

async function post(
  email: string,
  network = "198.51.100.44"
): Promise<{ status: number; json: Record<string, unknown> }> {
  const { POST } = await import("../../app/api/waitlist/route");
  const res = await POST(
    new Request("https://noor.test/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": network },
      body: JSON.stringify({ email }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  fake.reset();
  state.inserts = [];
  state.insertError = null;
  state.sends = [];
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  for (const method of ["error", "warn", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  while (spies.length > 0) spies.pop()?.mockRestore();
  vi.unstubAllEnvs();
});

describe("the waitlist route under the per-network limit", () => {
  it("WL1 the first ten requests from one network pass; the eleventh is 429", async () => {
    for (let i = 1; i <= 10; i++) {
      expect((await post(`user${i}@example.com`)).status, `request ${i}`).toBe(200);
    }
    const eleventh = await post("user11@example.com");
    expect(eleventh.status).toBe(429);
    expect(eleventh.json).toEqual({
      success: false,
      code: PRELOGIN_LIMIT_CODE,
      message: "Too many attempts from this network. Please wait a while and try again.",
    });
    expect(state.inserts).toHaveLength(10);
    expect(state.sends).toHaveLength(10);
    expect(fake.calls.every((c) => c.p_bucket === "waitlist")).toBe(true);
  });

  it("WL2 a held claim: 429, nothing stored and no mail", async () => {
    fake.force({ data: false, error: null });
    const res = await post("ann@example.com");
    expect(res.status).toBe(429);
    expect(state.inserts).toEqual([]);
    expect(state.sends).toEqual([]);
  });

  it.each([
    ["an rpc error", { data: null, error: { code: "42883" } }],
    ["a throw", "throw" as const],
  ])("WL3 %s: 503, nothing stored and no mail", async (_label, answer) => {
    fake.force(answer);
    const res = await post("ann@example.com");
    expect(res.status).toBe(503);
    expect(res.json.code).toBe(PRELOGIN_CHECK_CODE);
    expect(state.inserts).toEqual([]);
    expect(state.sends).toEqual([]);
  });

  it("WL3 no service-role key: 503 with no claim, nothing stored", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const res = await post("ann@example.com");
    expect(res.status).toBe(503);
    expect(fake.calls).toEqual([]);
    expect(state.inserts).toEqual([]);
  });

  it("WL4 a malformed address is answered before any claim", async () => {
    expect((await post("not-an-address")).status).toBe(400);
    expect(fake.calls).toEqual([]);
  });

  it("WL5 a duplicate address still answers 409 already_registered with no mail", async () => {
    state.insertError = { code: "23505" };
    const res = await post("ann@example.com");
    expect(res).toEqual({ status: 409, json: { message: "already_registered" } });
    expect(fake.calls).toHaveLength(1);
    expect(state.sends).toEqual([]);
  });
});
