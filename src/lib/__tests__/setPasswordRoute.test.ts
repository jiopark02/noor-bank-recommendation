import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

/**
 * POST /api/auth/set-password, executed. The real route, the real
 * resolveRequestAuth and setInitialPassword run; faked are the supabase
 * module's predicates, the auth server's getUser, and the service-role
 * client's getUserById and updateUserById, which record their calls.
 *
 * Mutations and the test each one turns red:
 *   the service-role check removed or moved below authentication -> R1
 *   the admin read or write reached without authentication       -> R2
 *   the id taken from the body instead of the verified token     -> R3
 *   the mark read from the token instead of getUserById          -> R4
 *   the body limit removed                                       -> R5
 */

const BEARER = "sentinel-bearer-token-91c2";
const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const OTHER_ID = "7d3c3f6e-8b2a-4c1d-9e0f-1a2b3c4d5e6f";
const GOOD = "Abcdef1!";

const state = {
  adminConfigured: true,
  tokenAppMetadata: {} as Record<string, unknown>,
  storedAppMetadata: { provider: "email", password_unset: true } as Record<string, unknown>,
  getUserCalls: 0,
  adminReads: [] as string[],
  adminWrites: [] as Array<{ id: string; attributes: unknown }>,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) => {
        state.getUserCalls++;
        if (token !== BEARER) return { data: { user: null }, error: null };
        return {
          data: { user: { id: USER_ID, app_metadata: state.tokenAppMetadata } },
          error: null,
        };
      },
    },
    from: withAcceptedConsent(),
  }),
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => {
          state.adminReads.push(id);
          return { data: { user: { id, app_metadata: state.storedAppMetadata } }, error: null };
        },
        updateUserById: async (id: string, attributes: unknown) => {
          state.adminWrites.push({ id, attributes });
          return { data: { user: null }, error: null };
        },
      },
    },
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

async function post(
  body: string,
  authorization: string | null = `Bearer ${BEARER}`
): Promise<{ status: number; json: Record<string, unknown>; cache: string | null }> {
  const { POST } = await import("../../app/api/auth/set-password/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  const res = await POST(
    new Request("https://noor.test/api/auth/set-password", {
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
  state.tokenAppMetadata = {};
  state.storedAppMetadata = { provider: "email", password_unset: true };
  state.getUserCalls = 0;
  state.adminReads = [];
  state.adminWrites = [];
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

describe("POST /api/auth/set-password", () => {
  it("R0 a marked account's password is written for the verified user", async () => {
    const res = await post(JSON.stringify({ password: GOOD }));
    expect(res.status).toBe(200);
    expect(res.cache).toBe("private, no-store");
    expect(state.adminReads).toEqual([USER_ID]);
    expect(state.adminWrites).toEqual([
      { id: USER_ID, attributes: { password: GOOD, app_metadata: { password_unset: null } } },
    ]);
  });

  it("R1 without the service-role key: 503 before authentication", async () => {
    state.adminConfigured = false;
    const res = await post(JSON.stringify({ password: GOOD }));
    expect(res.status).toBe(503);
    expect(state.getUserCalls).toBe(0);
    expect(state.adminWrites).toEqual([]);
  });

  it("R2 an unauthenticated request is 401 and touches no account", async () => {
    for (const header of [null, "Basic abc", "Bearer ", "Bearer wrong-token"]) {
      const res = await post(JSON.stringify({ password: GOOD }), header);
      expect(res.status, String(header)).toBe(401);
    }
    expect(state.adminReads).toEqual([]);
    expect(state.adminWrites).toEqual([]);
  });

  it("R3 an id or address in the body is never used", async () => {
    await post(
      JSON.stringify({ password: GOOD, userId: OTHER_ID, id: OTHER_ID, email: "x@example.test" })
    );
    expect(state.adminReads).toEqual([USER_ID]);
    expect(state.adminWrites.map((w) => w.id)).toEqual([USER_ID]);
    expect(JSON.stringify(state.adminWrites)).not.toContain(OTHER_ID);
  });

  it("R4 the mark is read from the Auth server, not from the token", async () => {
    state.tokenAppMetadata = { password_unset: true };
    state.storedAppMetadata = { provider: "email" };
    const res = await post(JSON.stringify({ password: GOOD }));
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("PASSWORD_ALREADY_SET");
    expect(state.adminWrites).toEqual([]);
  });

  it("R5 a body over the limit is 413 and nothing is read", async () => {
    const res = await post(JSON.stringify({ password: GOOD, pad: "x".repeat(2000) }));
    expect(res.status).toBe(413);
    expect(state.adminReads).toEqual([]);
  });

  it("R6 a body that is not JSON is 400 PASSWORD_INVALID", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("PASSWORD_INVALID");
    expect(state.adminReads).toEqual([]);
  });
});
