import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * POST /api/auth/sync-profile executed with the real resolveRequestAuth() and
 * the real profile decision; only the supabase module is faked. The admin
 * client counts every database call, so "nothing was read or written" is
 * observed rather than assumed.
 *
 * Mutations that turn this file red:
 *   - the body read back on request.json()             -> B1, B2, B3
 *   - the plain-object check removed                   -> B2
 *   - the byte limit removed or raised                 -> B3
 *   - the byte limit lowered below 4096                -> B4
 *   - the body no longer passed to the decision        -> B5
 */

const USER_ID = "4f7c1e2a-0b9d-4c55-9a6e-2d1f0c3b8e71";
const EMAIL = "member@example.test";

const state = {
  adminClientCalls: 0,
  fromCalls: 0,
  rpcCalls: 0,
  upserts: [] as Array<{ table: string; payload: Record<string, unknown> }>,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: {
          user: { id: USER_ID, email: EMAIL, user_metadata: { full_name: "x" } },
        },
        error: null,
      }),
    },
  }),
  createAdminClient: () => {
    state.adminClientCalls++;
    return {
      from: (table: string) => {
        state.fromCalls++;
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          upsert: async (payload: Record<string, unknown>) => {
            state.upserts.push({ table, payload });
            return { error: null };
          },
        };
      },
      rpc: async () => {
        state.rpcCalls++;
        return { data: "household-1", error: null };
      },
    };
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

async function post(body: BodyInit | null): Promise<{ status: number; json: unknown }> {
  const { POST } = await import("../../app/api/auth/sync-profile/route");
  const request = new NextRequest("http://localhost/api/auth/sync-profile", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-access-token",
    },
    body,
  });
  const response = await POST(request);
  return { status: response.status, json: await response.json() };
}

/** A JSON object whose serialized form is exactly `bytes` bytes long. */
function objectOfBytes(bytes: number): string {
  const base = JSON.stringify({ id: USER_ID, pad: "" });
  const text = JSON.stringify({ id: USER_ID, pad: "a".repeat(bytes - base.length) });
  expect(new TextEncoder().encode(text).byteLength).toBe(bytes);
  return text;
}

function expectNoDatabaseCall(): void {
  expect(state.adminClientCalls).toBe(0);
  expect(state.fromCalls).toBe(0);
  expect(state.rpcCalls).toBe(0);
  expect(state.upserts).toHaveLength(0);
}

beforeEach(() => {
  state.adminClientCalls = 0;
  state.fromCalls = 0;
  state.rpcCalls = 0;
  state.upserts = [];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("sync-profile request body", () => {
  it("B1 a body that is not JSON is 400 with no database call", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
    expect(res.json).toEqual({
      success: false,
      message: "Request body must be a JSON object.",
    });
    expectNoDatabaseCall();
  });

  it.each([
    ["an array", "[]"],
    ["null", "null"],
    ["a number", "42"],
    ["a string", '"text"'],
    ["a boolean", "true"],
  ])("B2 JSON that is %s is 400 with no database call", async (_label, text) => {
    const res = await post(text);
    expect(res.status).toBe(400);
    expect(res.json).toEqual({
      success: false,
      message: "Request body must be a JSON object.",
    });
    expectNoDatabaseCall();
  });

  it("B2 no body at all is 400 with no database call", async () => {
    const res = await post(null);
    expect(res.status).toBe(400);
    expectNoDatabaseCall();
  });

  it("B3 a body of 4097 bytes is 413 with no database call", async () => {
    const res = await post(objectOfBytes(4097));
    expect(res.status).toBe(413);
    expect(res.json).toEqual({ success: false, message: "Request is too large" });
    expectNoDatabaseCall();
  });

  it("B4 a body of exactly 4096 bytes is accepted", async () => {
    const res = await post(objectOfBytes(4096));
    expect(res.status).toBe(200);
    expect(state.upserts).toHaveLength(1);
  });

  it("B5 a well-formed body syncs as before: names written, metadata on first insert, household ensured", async () => {
    const res = await post(
      JSON.stringify({ id: USER_ID, first_name: "Mina", last_name: "Park" })
    );
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true, first_name: "Mina", last_name: "Park" });
    expect(state.upserts).toHaveLength(1);
    const { table, payload } = state.upserts[0];
    expect(table).toBe("users");
    expect(payload).toMatchObject({
      id: USER_ID,
      email: EMAIL,
      first_name: "Mina",
      last_name: "Park",
      raw_user_meta_data: { full_name: "x" },
    });
    expect(state.rpcCalls).toBe(1);
  });

  it("B5 a body id naming another user is still refused with 403 and no write", async () => {
    const res = await post(JSON.stringify({ id: "someone-else" }));
    expect(res.status).toBe(403);
    expectNoDatabaseCall();
  });
});
