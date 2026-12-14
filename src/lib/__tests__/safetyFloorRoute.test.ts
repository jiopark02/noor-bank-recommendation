import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * PUT /api/finance/safety-floor, executed. The route, its body reader, its
 * decision function and its store run for real; only the token verification
 * and the service-role client under them are faked. The client records every
 * rpc and refuses every table read.
 *
 * Mutations and the test each one turns red:
 *   the configuration check moved after the token check             -> F1
 *   an unreachable auth server answered 401, or another cause 503   -> F1
 *   an answer sent without Cache-Control: private, no-store         -> F1, F2, F3, F5
 *   the body read without its byte limit                            -> F2
 *   the body read before the token is verified                      -> F2
 *   a fraction, a negative, a string or a value over the limit
 *   accepted, rounded or clamped                                    -> F3
 *   a missing floorCents read as "reset"                            -> F3
 *   the user id taken from the body                                 -> F4
 *   source, asOf or another body key passed to the write            -> F4
 *   null answered by storing a value instead of deleting the row    -> F4
 *   a failed write, or an unexpected answer, reported as saved      -> F5
 *   the amount, the user's id or an error's message written to the
 *   log                                                             -> F6
 *   every line written at one level, or a failed write at a level
 *   below error                                                     -> F6
 */

const USER_ID = "7c1f6c1e-5a0b-4c58-9d2e-3b1f0a9d4e11";
const OTHER_ID = "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a";

type AuthAnswer =
  | { ok: true; user: { id: string } }
  | { ok: false; cause: string };

const state = vi.hoisted(() => ({
  adminConfigured: true,
  auth: { ok: true, user: { id: "" } } as unknown,
  authCalls: 0,
  /** Whether the body had been read when the token was verified. */
  bodyUsedAtAuth: [] as boolean[],
  clientFails: false,
  clients: 0,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  /** What the next rpc answers; a function may throw. */
  rpcAnswer: null as null | (() => { data: unknown; error: unknown }),
  tableReads: [] as string[],
}));

vi.mock("@/lib/supabase", () => ({
  isSupabaseAdminConfigured: () => state.adminConfigured,
  createAdminClient: () => {
    state.clients += 1;
    if (state.clientFails) throw new Error("service-role key is not configured");
    return {
      async rpc(fn: string, args: Record<string, unknown>) {
        state.rpcCalls.push({ fn, args });
        if (state.rpcAnswer !== null) return state.rpcAnswer();
        return {
          data: fn === "user_engine_settings_clear" ? "cleared" : "saved",
          error: null,
        };
      },
      from(table: string) {
        state.tableReads.push(table);
        throw new Error("the write route reads no table");
      },
    };
  },
  createServerClient: () => {
    throw new Error("the server client must not be used by the write route");
  },
}));

vi.mock("@/lib/apiAuth", () => ({
  resolveRequestAuth: async (request: Request) => {
    state.authCalls += 1;
    state.bodyUsedAtAuth.push(request.bodyUsed);
    return state.auth;
  },
}));

import { PUT } from "../../app/api/finance/safety-floor/route";
import { CUSHION_FLOOR_MAX_CENTS, SAFETY_FLOOR_BODY_MAX_BYTES } from "../engineSettings";

let lines: string[] = [];
/** The same lines in the same order, each with the console method that wrote it. */
let leveled: Array<[string, string]> = [];

async function put(
  body: unknown,
  opts: { raw?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; json: any; cache: string | null; text: string }> {
  const res = await PUT(
    new Request("https://noor.test/api/finance/safety-floor", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer test", ...opts.headers },
      body: opts.raw !== undefined ? opts.raw : JSON.stringify(body),
    }) as unknown as NextRequest
  );
  const text = await res.text();
  return {
    status: res.status,
    json: JSON.parse(text),
    cache: res.headers.get("cache-control"),
    text,
  };
}

beforeEach(() => {
  state.adminConfigured = true;
  state.auth = { ok: true, user: { id: USER_ID } } satisfies AuthAnswer;
  state.authCalls = 0;
  state.bodyUsedAtAuth = [];
  state.clientFails = false;
  state.clients = 0;
  state.rpcCalls = [];
  state.rpcAnswer = null;
  state.tableReads = [];
  lines = [];
  leveled = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
      leveled.push([method, args.map(String).join(" ")]);
    });
  }
});

describe("PUT /api/finance/safety-floor", () => {
  it("F1 the gate: configuration before the token, then the token, each answer not stored", async () => {
    // Without the service-role key: 503 before any token is read.
    state.adminConfigured = false;
    state.auth = { ok: false, cause: "no_header" } satisfies AuthAnswer;
    const unconfigured = await put({ floorCents: 50000 });
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.json.code).toBe("ADMIN_UNCONFIGURED");
    expect(unconfigured.cache).toBe("private, no-store");
    expect(state.authCalls).toBe(0);

    // An auth server that gave no usable answer is ours to report.
    state.adminConfigured = true;
    state.auth = { ok: false, cause: "auth_unreachable" } satisfies AuthAnswer;
    const unreachable = await put({ floorCents: 50000 });
    expect(unreachable.status).toBe(503);
    expect(unreachable.json.code).toBe("AUTH_UNAVAILABLE");
    expect(unreachable.cache).toBe("private, no-store");

    // Every other cause is a plain 401.
    for (const cause of [
      "no_header",
      "not_bearer",
      "empty_token",
      "token_rejected",
      "client_unavailable",
      "supabase_unconfigured",
    ]) {
      state.auth = { ok: false, cause } satisfies AuthAnswer;
      const refused = await put({ floorCents: 50000 });
      expect(refused.status, cause).toBe(401);
      expect(refused.json, cause).toEqual({ error: "Unauthorized" });
      expect(refused.cache, cause).toBe("private, no-store");
    }

    // None of these made a client, a write or a table read.
    expect(state.clients).toBe(0);
    expect(state.rpcCalls).toEqual([]);
    expect(state.tableReads).toEqual([]);
  });

  it("F2 a body over the byte limit is 413, read only after the token is verified", async () => {
    const big = JSON.stringify({ floorCents: 50000, pad: "x".repeat(SAFETY_FLOOR_BODY_MAX_BYTES) });
    // Declared too large.
    const declared = await put(null, { raw: big, headers: { "content-length": String(big.length) } });
    expect(declared.status).toBe(413);
    expect(declared.json.code).toBe("REQUEST_TOO_LARGE");
    expect(declared.cache).toBe("private, no-store");
    // Not declared, or declared falsely: counted as it arrives.
    const counted = await put(null, { raw: big });
    expect(counted.status).toBe(413);
    expect(state.rpcCalls).toEqual([]);
    expect(state.clients).toBe(0);
    // The token was verified before any body was read.
    expect(state.bodyUsedAtAuth.length).toBeGreaterThan(0);
    expect(state.bodyUsedAtAuth.every((used) => used === false)).toBe(true);
    // A body at the limit is read.
    const fits = JSON.stringify({ floorCents: 50000, pad: "" });
    const padded = fits.replace('""', `"${"x".repeat(SAFETY_FLOOR_BODY_MAX_BYTES - fits.length)}"`);
    expect(padded.length).toBe(SAFETY_FLOOR_BODY_MAX_BYTES);
    expect((await put(null, { raw: padded })).status).toBe(200);
    // An unauthenticated caller is told 401, not 413: the body is not read.
    state.auth = { ok: false, cause: "no_header" } satisfies AuthAnswer;
    expect((await put(null, { raw: big })).status).toBe(401);
  });

  it("F3 only null or whole cents within the limit are accepted", async () => {
    const refused: Array<[string, string]> = [
      ["not JSON", "{"],
      ["empty", ""],
      ["null", "null"],
      ["an array", "[50000]"],
      ["a number", "50000"],
      ["a string", '"50000"'],
      ["no key", "{}"],
      ["another key only", '{"cushionFloorCents":50000}'],
      ["a string value", '{"floorCents":"50000"}'],
      ["a fraction", '{"floorCents":500.5}'],
      ["a negative", '{"floorCents":-1}'],
      ["over the limit", `{"floorCents":${CUSHION_FLOOR_MAX_CENTS + 1}}`],
      ["beyond a safe integer", '{"floorCents":1e30}'],
      ["a boolean", '{"floorCents":true}'],
      ["an object", '{"floorCents":{"value":50000}}'],
      ["an array value", '{"floorCents":[50000]}'],
    ];
    for (const [name, raw] of refused) {
      const res = await put(null, { raw });
      expect(res.status, name).toBe(400);
      expect(res.json.code, name).toBe("FLOOR_INVALID_REQUEST");
      expect(res.cache, name).toBe("private, no-store");
    }
    expect(state.rpcCalls).toEqual([]);

    // The limits of the range are accepted as they are.
    expect((await put({ floorCents: 0 })).status).toBe(200);
    expect((await put({ floorCents: CUSHION_FLOOR_MAX_CENTS })).status).toBe(200);
    expect(state.rpcCalls.map((c) => c.args.p_cushion_floor_cents)).toEqual([0, CUSHION_FLOOR_MAX_CENTS]);
  });

  it("F4 writes for the verified user only, with the floor and nothing else from the body", async () => {
    const forged = {
      floorCents: 50000,
      userId: OTHER_ID,
      user_id: OTHER_ID,
      p_user_id: OTHER_ID,
      source: "default",
      asOf: "2020-01-01",
      updated_at: "2020-01-01T00:00:00Z",
    };
    const saved = await put(forged);
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ ok: true });
    expect(saved.cache).toBe("private, no-store");
    expect(state.rpcCalls).toEqual([
      { fn: "user_engine_settings_set", args: { p_user_id: USER_ID, p_cushion_floor_cents: 50000 } },
    ]);

    // null goes back to the engine's default by deleting the row: no value is stored.
    state.rpcCalls = [];
    const reset = await put({ ...forged, floorCents: null });
    expect(reset.status).toBe(200);
    expect(reset.json).toEqual({ ok: true });
    expect(state.rpcCalls).toEqual([{ fn: "user_engine_settings_clear", args: { p_user_id: USER_ID } }]);
    expect(state.tableReads).toEqual([]);
  });

  it("F5 a write that fails or answers oddly is 500, never reported as saved", async () => {
    const answers: Array<[string, () => { data: unknown; error: unknown }]> = [
      ["an error", () => ({ data: null, error: { code: "23514", message: "check: SECRET-DETAIL 50000" } })],
      ["no word", () => ({ data: null, error: null })],
      ["an empty word", () => ({ data: "", error: null })],
      ["the other function's word", () => ({ data: "cleared", error: null })],
      ["a throw", () => {
        throw new Error("network: SECRET-DETAIL");
      }],
    ];
    for (const [name, answer] of answers) {
      state.rpcAnswer = answer;
      const res = await put({ floorCents: 50000 });
      expect(res.status, name).toBe(500);
      expect(res.json.code, name).toBe("SERVER_ERROR");
      expect(res.cache, name).toBe("private, no-store");
      expect(res.text, name).not.toContain("SECRET-DETAIL");
    }
    // A reset that answers the save's word is not a reset either.
    state.rpcAnswer = () => ({ data: "saved", error: null });
    expect((await put({ floorCents: null })).status).toBe(500);

    state.rpcAnswer = null;
    state.clientFails = true;
    const noClient = await put({ floorCents: 50000 });
    expect(noClient.status).toBe(500);
    expect(noClient.json.code).toBe("SERVER_ERROR");
  });

  it("F6 logs the route, the outcome and a code only, at the level of the outcome: no amount, no id, no message", async () => {
    const LINE = /^\[engine-settings\] route=safety-floor outcome=[a-z_]+(?: code=[A-Za-z0-9_]{1,32})?$/;

    await put({ floorCents: 51234, userId: OTHER_ID });
    await put({ floorCents: null });
    await put({ floorCents: 51234.5 });
    const big = JSON.stringify({ floorCents: 51234, pad: "x".repeat(SAFETY_FLOOR_BODY_MAX_BYTES) });
    await put(null, { raw: big });
    state.rpcAnswer = () => ({
      data: null,
      error: { code: "23514", message: "new row violates check: SECRET-DETAIL 51234" },
    });
    await put({ floorCents: 51234 });
    state.rpcAnswer = () => ({ data: null, error: { code: "42501; drop table x", message: "x" } });
    await put({ floorCents: 51234 });
    state.rpcAnswer = null;
    state.auth = { ok: false, cause: "auth_unreachable" } satisfies AuthAnswer;
    await put({ floorCents: 51234 });
    state.auth = { ok: false, cause: "token_rejected" } satisfies AuthAnswer;
    await put({ floorCents: 51234 });
    state.adminConfigured = false;
    await put({ floorCents: 51234 });

    expect(lines).toEqual([
      "[engine-settings] route=safety-floor outcome=saved",
      "[engine-settings] route=safety-floor outcome=reset",
      "[engine-settings] route=safety-floor outcome=invalid",
      "[engine-settings] route=safety-floor outcome=too_large",
      "[engine-settings] route=safety-floor outcome=failed code=23514",
      "[engine-settings] route=safety-floor outcome=failed code=invalid",
      "[engine-settings] route=safety-floor outcome=auth_unavailable",
      // A plain 401 writes no line.
      "[engine-settings] route=safety-floor outcome=admin_unconfigured",
    ]);
    // The level follows how the request ended: a write that was made is
    // info, a request refused before any write is warn, and a write that is
    // not known to have been made is error.
    expect(leveled).toEqual([
      ["info", "[engine-settings] route=safety-floor outcome=saved"],
      ["info", "[engine-settings] route=safety-floor outcome=reset"],
      ["warn", "[engine-settings] route=safety-floor outcome=invalid"],
      ["warn", "[engine-settings] route=safety-floor outcome=too_large"],
      ["error", "[engine-settings] route=safety-floor outcome=failed code=23514"],
      ["error", "[engine-settings] route=safety-floor outcome=failed code=invalid"],
      ["warn", "[engine-settings] route=safety-floor outcome=auth_unavailable"],
      ["warn", "[engine-settings] route=safety-floor outcome=admin_unconfigured"],
    ]);
    // A client that cannot be made is a failed write too.
    state.adminConfigured = true;
    state.auth = { ok: true, user: { id: USER_ID } } satisfies AuthAnswer;
    state.clientFails = true;
    await put({ floorCents: 51234 });
    expect(leveled[leveled.length - 1]).toEqual([
      "error",
      "[engine-settings] route=safety-floor outcome=failed code=client_unavailable",
    ]);

    const all = lines.join("\n");
    for (const line of lines) expect(line).toMatch(LINE);
    for (const secret of ["51234", "512", USER_ID, OTHER_ID, "SECRET-DETAIL", "drop table"]) {
      expect(all, secret).not.toContain(secret);
    }
  });
});
