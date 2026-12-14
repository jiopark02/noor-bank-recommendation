import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

/**
 * POST /api/auth/clear-password-marker, executed. The real route and the real
 * resolveRequestAuth run; faked are the supabase module's predicates, the auth
 * server's getUser, and the service-role client's admin methods, which record
 * their calls.
 *
 * Mutations and the test each one turns red:
 *   the service-role check removed or moved below authentication -> M1
 *   the update made without a verified token                     -> M2
 *   the id taken from the body                                   -> M3
 *   a password, or any app_metadata key but the mark, sent       -> M4
 *   the account read first, or 409 without the mark              -> M5
 *   a failed or thrown update answered 200                       -> M6
 */

const BEARER = "sentinel-bearer-token-3f8e";
const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const OTHER_ID = "7d3c3f6e-8b2a-4c1d-9e0f-1a2b3c4d5e6f";

type UpdateAnswer = { error: unknown } | "throw";

const state = {
  adminConfigured: true,
  getUserCalls: 0,
  adminReads: [] as string[],
  adminWrites: [] as Array<{ id: string; attributes: unknown }>,
  updateAnswer: { error: null } as UpdateAnswer,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) => {
        state.getUserCalls++;
        if (token !== BEARER) return { data: { user: null }, error: null };
        return { data: { user: { id: USER_ID } }, error: null };
      },
    },
    from: withAcceptedConsent(),
  }),
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => {
          state.adminReads.push(id);
          return { data: { user: { id, app_metadata: {} } }, error: null };
        },
        updateUserById: async (id: string, attributes: unknown) => {
          state.adminWrites.push({ id, attributes });
          if (state.updateAnswer === "throw") throw new Error("sentinel throw");
          return { data: { user: null }, ...state.updateAnswer };
        },
      },
    },
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

async function post(
  authorization: string | null = `Bearer ${BEARER}`,
  body = JSON.stringify({ userId: OTHER_ID, id: OTHER_ID, password: "Abcdef1!" })
): Promise<{ status: number; json: Record<string, unknown>; cache: string | null }> {
  const { POST } = await import("../../app/api/auth/clear-password-marker/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  const res = await POST(
    new Request("https://noor.test/api/auth/clear-password-marker", {
      method: "POST",
      headers,
      body,
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json(), cache: res.headers.get("cache-control") };
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  state.adminConfigured = true;
  state.getUserCalls = 0;
  state.adminReads = [];
  state.adminWrites = [];
  state.updateAnswer = { error: null };
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

describe("POST /api/auth/clear-password-marker", () => {
  it("M0 removes the mark of the verified user and answers 200", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: "cleared" });
    expect(res.cache).toBe("private, no-store");
    expect(state.adminWrites.length).toBe(1);
  });

  it("M1 without the service-role key: 503 before authentication", async () => {
    state.adminConfigured = false;
    const res = await post();
    expect(res.status).toBe(503);
    expect(state.getUserCalls).toBe(0);
    expect(state.adminWrites).toEqual([]);
  });

  it("M2 an unauthenticated request is 401 and updates nobody", async () => {
    for (const header of [null, "Basic abc", "Bearer ", "Bearer wrong-token"]) {
      const res = await post(header);
      expect(res.status, String(header)).toBe(401);
    }
    expect(state.adminWrites).toEqual([]);
  });

  it("M3 the body is never read: an id or password in it is not used", async () => {
    await post();
    await post(`Bearer ${BEARER}`, "not json");
    expect(state.adminWrites.map((w) => w.id)).toEqual([USER_ID, USER_ID]);
    expect(JSON.stringify(state.adminWrites)).not.toContain(OTHER_ID);
    expect(JSON.stringify(state.adminWrites)).not.toContain("Abcdef1!");
  });

  it("M4 the update carries app_metadata { password_unset: null } and nothing else", async () => {
    await post();
    expect(state.adminWrites).toEqual([
      { id: USER_ID, attributes: { app_metadata: { password_unset: null } } },
    ]);
  });

  it("M5 nothing is read first, and a repeated call answers the same", async () => {
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(state.adminReads).toEqual([]);
  });

  it("M6 a failed or thrown update is 502, never a success", async () => {
    for (const answer of [{ error: { code: "unexpected_failure" } }, "throw"] as UpdateAnswer[]) {
      state.updateAnswer = answer;
      const res = await post();
      expect(res.status, JSON.stringify(answer)).toBe(502);
      expect(res.json.code).toBe("PASSWORD_MARKER_FAILED");
    }
  });
});
