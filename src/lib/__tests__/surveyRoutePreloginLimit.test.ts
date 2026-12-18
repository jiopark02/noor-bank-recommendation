import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { makeFakeClaim } from "./preloginFakeClaim";
import {
  PRELOGIN_CHECK_CODE,
  PRELOGIN_LIMIT_CODE,
  PRELOGIN_REQUEST_LIMIT,
} from "../preloginRateLimit";

/**
 * POST /api/survey's signup step under the per-network limit, executed. The
 * real route, emailSignup.ts and preloginRateLimit.ts run; faked are the
 * admin client (its claim rpc counts like the database function,
 * preloginFakeClaim.ts), next/server's `after` (it records the task), the
 * auth helper and the senders.
 *
 * Mutations of route.ts and the test each one turns red:
 *   the claim moved into the scheduled work, or after the answer  -> SL1, SL2
 *   a held claim answered 200, or its work still scheduled         -> SL2
 *   a claim error let through                                      -> SL3
 *   the address mixed into the key or the rpc arguments            -> SL4
 *   the claim made before the pause gate or the format check       -> SL5
 *   the mode switch not read, or read loosely                      -> SL6
 *   the service-role key not passed (no key let through)           -> SL3
 *   an address or hash put in the refusal log line                 -> SL7
 */

const SERVICE_KEY = "sentinel-service-role-key-for-tests";
const NETWORK = "203.0.113.7";

const fake = makeFakeClaim();

const state = {
  afterTasks: [] as Array<() => unknown>,
  otherRpc: [] as string[],
  authCalls: [] as string[],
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

vi.mock("@/lib/apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: false, cause: "token_rejected" }),
}));

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({
    auth: {
      admin: new Proxy(
        {},
        {
          get: (_t, name: string) => async () => {
            state.authCalls.push(name);
            return { data: { user: null }, error: null };
          },
        }
      ),
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "prelogin_request_claim") {
        return fake.claim(args as Parameters<typeof fake.claim>[0]);
      }
      state.otherRpc.push(fn);
      return { data: [], error: null };
    },
    from: () => {
      throw new Error("no table is read or written on the signup step");
    },
  }),
  isSupabaseAdminConfigured: () => true,
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => true,
  sendAccountExistsEmail: async () => true,
}));

async function post(
  email: string,
  network: string | null = NETWORK
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (network !== null) headers["x-real-ip"] = network;
  const { POST } = await import("../../app/api/survey/route");
  const res = await POST(
    new Request("https://noor.test/api/survey", {
      method: "POST",
      headers,
      body: JSON.stringify({ email }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
const otherSpies: Array<ReturnType<typeof vi.spyOn>> = [];

function warnLines(): string[] {
  return warn.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
}

function infoLines(): string[] {
  return info.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
}

beforeEach(() => {
  fake.reset();
  state.afterTasks = [];
  state.otherRpc = [];
  state.authCalls = [];
  delete process.env.SIGNUP_DISABLED;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  otherSpies.push(info);
  for (const method of ["error", "log"] as const) {
    otherSpies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  warn.mockRestore();
  while (otherSpies.length > 0) otherSpies.pop()?.mockRestore();
  delete process.env.SIGNUP_DISABLED;
  vi.unstubAllEnvs();
});

describe("the signup step under the per-network limit", () => {
  it("SL1 the first ten requests from one network pass; the eleventh is 429", async () => {
    expect(PRELOGIN_REQUEST_LIMIT).toBe(10);
    for (let i = 1; i <= 10; i++) {
      const res = await post(`user${i}@example.com`);
      expect(res.status, `request ${i}`).toBe(200);
    }
    expect(state.afterTasks).toHaveLength(10);
    const eleventh = await post("user11@example.com");
    expect(eleventh.status).toBe(429);
    expect(eleventh.json).toEqual({
      success: false,
      code: PRELOGIN_LIMIT_CODE,
      message: "Too many attempts from this network. Please wait a while and try again.",
    });
    expect(fake.calls).toHaveLength(11);
    expect(fake.calls.every((c) => c.p_bucket === "signup")).toBe(true);
  });

  it("SL1 another network keeps its own count", async () => {
    for (let i = 1; i <= 10; i++) await post(`user${i}@example.com`);
    expect((await post("user11@example.com")).status).toBe(429);
    expect((await post("user11@example.com", "198.51.100.20")).status).toBe(200);
  });

  it("SL2 a held claim: 429, no work scheduled, no admin call but the claim", async () => {
    fake.force({ data: false, error: null });
    const res = await post("ann@example.com");
    expect(res.status).toBe(429);
    expect(state.afterTasks).toEqual([]);
    expect(state.otherRpc).toEqual([]);
    expect(state.authCalls).toEqual([]);
  });

  it.each([
    ["an rpc error", { data: null, error: { code: "42883" } }],
    ["a non-boolean answer", { data: [], error: null }],
    ["a throw", "throw" as const],
  ])("SL3 %s: 503, no work scheduled", async (_label, answer) => {
    fake.force(answer);
    const res = await post("ann@example.com");
    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      success: false,
      code: PRELOGIN_CHECK_CODE,
      message: "Please try again later.",
    });
    expect(state.afterTasks).toEqual([]);
  });

  it("SL3 no service-role key: 503 with no claim made and no work scheduled", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const res = await post("ann@example.com");
    expect(res.status).toBe(503);
    expect(fake.calls).toEqual([]);
    expect(state.afterTasks).toEqual([]);
  });

  it("SL4 the claim carries no part of the address, and two addresses share one count", async () => {
    await post("first.person@example.com");
    await post("second.person@another.example");
    expect(fake.calls).toHaveLength(2);
    const sent = JSON.stringify(fake.calls);
    for (const part of ["first.person", "second.person", "example", "@", NETWORK]) {
      expect(sent, part).not.toContain(part);
    }
    expect(fake.calls[0].p_key_hash).toBe(fake.calls[1].p_key_hash);
  });

  it("SL5 a paused signup or a malformed address is answered before any claim", async () => {
    process.env.SIGNUP_DISABLED = "true";
    expect((await post("ann@example.com")).status).toBe(403);
    delete process.env.SIGNUP_DISABLED;
    expect((await post("not-an-address")).status).toBe(400);
    expect(fake.calls).toEqual([]);
  });

  it("SL6 PRELOGIN_IP_LIMIT_MODE exactly \"off\" makes no claim; \"OFF\" still enforces", async () => {
    vi.stubEnv("PRELOGIN_IP_LIMIT_MODE", "off");
    fake.force({ data: false, error: null });
    expect((await post("ann@example.com")).status).toBe(200);
    expect(fake.calls).toEqual([]);
    vi.stubEnv("PRELOGIN_IP_LIMIT_MODE", "OFF");
    expect((await post("ann@example.com")).status).toBe(429);
    expect(fake.calls).toHaveLength(1);
  });

  it("SL7 the refusal log line holds the bucket, the outcome and the cause only: no address, network or hash", async () => {
    fake.force({ data: false, error: null });
    await post("ann@example.com");
    fake.force({ data: null, error: { code: "42883", message: "sentinel-rpc-text" } });
    await post("ann@example.com");
    // A held claim is the limit working (info); a claim that could not be
    // made is a fault (warning).
    expect(infoLines()).toEqual(["[prelogin-limit] bucket=signup outcome=held"]);
    expect(warnLines()).toEqual(["[prelogin-limit] bucket=signup outcome=error code=42883"]);
    const text = [...infoLines(), ...warnLines()].join("\n");
    for (const part of ["ann", "@", NETWORK, fake.calls[0].p_key_hash, "sentinel-rpc-text"]) {
      expect(text, part).not.toContain(part);
    }
  });

  it("SL7 a passing claim logs nothing", async () => {
    await post("ann@example.com");
    expect(warnLines()).toEqual([]);
    expect(infoLines().filter((line) => line.startsWith("[prelogin-limit]"))).toEqual([]);
  });

  it("SL8 no network header: every such request shares one count", async () => {
    for (let i = 1; i <= 10; i++) {
      expect((await post(`user${i}@example.com`, null)).status).toBe(200);
    }
    expect((await post("user11@example.com", null)).status).toBe(429);
  });
});
