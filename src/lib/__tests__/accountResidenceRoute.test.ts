import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { AuthApiError } from "@supabase/supabase-js";
import { withAcceptedConsent } from "./consentStub";

/**
 * GET and PUT /api/account/residence, executed.
 *
 * Real: resolveRequestAuth and authRefusalResponse, the bounded body reader,
 * the decision (setResidenceState), the write (makeResidenceStore) and the
 * read (readResidenceStateForUser). Faked: the Supabase client. It verifies
 * two tokens, keeps a users table it filters and updates as asked, records
 * every update and its filters, and counts any insert, upsert, delete or rpc
 * (each of which throws). The clock is fixed.
 *
 * Mutations and the test each one turns red:
 *   A1  a configuration check put before the authentication, or a refusal
 *       answered other than through authRefusalResponse
 *   A2  the body read without its byte limit, or before the token is verified
 *   A3  the state checked by its form instead of by the list
 *   A4  the target row's id taken from the body
 *   A5  the body spread into the update, or updated_at left out of it
 *   A6  null refused instead of clearing the stored state
 *   A7  the number of rows the update changed not checked, or a failed write
 *       answered as saved
 *   A8  a failed read, or a stored value of another form, answered as null
 *   A9  the no-store header set on some answers only
 *   A10 the state, a user id or an error's message written to a log line, or
 *       every line written at one level
 *   A11 the update made an upsert or an insert
 *   A12 a write client that cannot be made answered as saved, or as anything
 *       but 500, or logged other than as a failed write with its code
 */

const NOW = "2026-12-09T12:00:00.000Z";
const SECRET = "SECRET-DETAIL-4e1b";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };

const state = {
  /** createServerClient and createAdminClient throw when false. */
  keyConfigured: true,
  /** createAdminClient alone throws when true; the token is still verified. */
  adminClientFails: false,
  getUserThrows: false,
  getUserCalls: 0,
  users: [] as Row[],
  readError: null as null | { code: string; message: string },
  /** What the next update answers instead of the table; may throw. */
  writeAnswer: null as null | (() => Answer),
  updates: [] as Array<{ payload: Row; filters: Array<[string, unknown]> }>,
  readFilters: [] as Array<[string, unknown]>,
  tableTouches: 0,
  otherWrites: 0,
};

const TOKENS: Record<string, string> = { "tok-a": "user-a", "tok-b": "user-b" };

function otherWrite(): never {
  state.otherWrites += 1;
  throw new Error("only an update may be made");
}

function usersTable(table: string) {
  state.tableTouches += 1;
  if (table !== "users") throw new Error(`must not touch ${table}`);
  let payload: Row | null = null;
  const filters: Array<[string, unknown]> = [];
  const b: any = {
    select() {
      return b;
    },
    update(p: Row) {
      payload = { ...p };
      return b;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return b;
    },
    insert: otherWrite,
    upsert: otherWrite,
    delete: otherWrite,
    then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
      const match = (r: Row) => filters.every(([c, v]) => r[c] === v);
      if (payload !== null) {
        state.updates.push({ payload, filters: filters.slice() });
        if (state.writeAnswer !== null) {
          return Promise.resolve(state.writeAnswer()).then(onFulfilled, onRejected);
        }
        const rows = state.users.filter(match);
        for (const r of rows) Object.assign(r, payload);
        return Promise.resolve({ data: rows.map((r) => ({ id: r.id })), error: null }).then(
          onFulfilled,
          onRejected
        );
      }
      for (const f of filters) state.readFilters.push(f);
      if (state.readError !== null) {
        return Promise.resolve({ data: null, error: state.readError }).then(onFulfilled, onRejected);
      }
      const data = state.users.filter(match).map((r) => ({ residence_state: r.residence_state }));
      return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected);
    },
  };
  return b;
}

function client() {
  if (!state.keyConfigured) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
  return {
    auth: {
      getUser: async (token: string) => {
        state.getUserCalls += 1;
        if (state.getUserThrows) throw new Error("network down");
        const id = TOKENS[token];
        return id
          ? { data: { user: { id } }, error: null }
          : { data: { user: null }, error: new AuthApiError("bad", 403, "bad_jwt") };
      },
    },
    from: withAcceptedConsent(usersTable),
    rpc: otherWrite,
  };
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => client(),
  createAdminClient: () => {
    if (state.adminClientFails) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
    return client();
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.keyConfigured,
}));

import { GET, PUT } from "../../app/api/account/residence/route";
import { RESIDENCE_BODY_MAX_BYTES } from "../residence";

type Res = { status: number; json: any; text: string; cache: string | null };

async function finish(res: Response): Promise<Res> {
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text), text, cache: res.headers.get("cache-control") };
}

function headersFor(token: string | null, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function get(token: string | null = "tok-a", query = ""): Promise<Res> {
  return finish(
    await GET(
      new Request(`https://noor.test/api/account/residence${query}`, {
        method: "GET",
        headers: headersFor(token),
      }) as unknown as NextRequest
    )
  );
}

async function put(
  body: unknown,
  opts: { token?: string | null; raw?: string; headers?: Record<string, string> } = {}
): Promise<Res> {
  const token = opts.token === undefined ? "tok-a" : opts.token;
  return finish(
    await PUT(
      new Request("https://noor.test/api/account/residence", {
        method: "PUT",
        headers: headersFor(token, opts.headers),
        body: opts.raw !== undefined ? opts.raw : JSON.stringify(body),
      }) as unknown as NextRequest
    )
  );
}

let leveled: Array<[string, string]> = [];

function lines(): string[] {
  return leveled.map(([, line]) => line);
}

beforeEach(() => {
  state.keyConfigured = true;
  state.adminClientFails = false;
  state.getUserThrows = false;
  state.getUserCalls = 0;
  state.users = [
    { id: "user-a", email: "a@example.com", first_name: "A", residence_state: null, updated_at: "old" },
    { id: "user-b", email: "b@example.com", first_name: "B", residence_state: "NY", updated_at: "old" },
  ];
  state.readError = null;
  state.writeAnswer = null;
  state.updates = [];
  state.readFilters = [];
  state.tableTouches = 0;
  state.otherWrites = 0;
  leveled = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      leveled.push([method, args.map(String).join(" ")]);
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const HANDLERS: Array<[string, (token: string | null) => Promise<Res>]> = [
  ["GET", (token) => get(token)],
  ["PUT", (token) => put({ state: "CA" }, { token })],
];

describe("/api/account/residence", () => {
  it.each(HANDLERS)("A1 %s authenticates first, and answers a refusal by its cause", async (_m, call) => {
    // No token, or one the auth server does not know: a plain 401.
    for (const token of [null, "tok-unknown"]) {
      const res = await call(token);
      expect(res.status, String(token)).toBe(401);
      expect(res.json, String(token)).toEqual({ error: "Unauthorized" });
    }
    // Without the service-role key, a request with no token is still told 401.
    state.keyConfigured = false;
    expect((await call(null)).status).toBe(401);
    // With a token it is our fault: 503 with a code.
    const unconfigured = await call("tok-a");
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.json.code).toBe("ADMIN_UNCONFIGURED");
    state.keyConfigured = true;
    state.getUserThrows = true;
    const unreachable = await call("tok-a");
    expect(unreachable.status).toBe(503);
    expect(unreachable.json.code).toBe("AUTH_UNAVAILABLE");
    // None of these touched the table.
    expect(state.tableTouches).toBe(0);
    expect(state.updates).toEqual([]);
  });

  it("A2 a body over the byte limit is 413, and is read only after the token is verified", async () => {
    const big = JSON.stringify({ state: "CA", pad: "x".repeat(RESIDENCE_BODY_MAX_BYTES) });
    const declared = await put(null, { raw: big, headers: { "content-length": String(big.length) } });
    expect(declared.status).toBe(413);
    expect(declared.json.code).toBe("REQUEST_TOO_LARGE");
    const counted = await put(null, { raw: big });
    expect(counted.status).toBe(413);
    expect(state.updates).toEqual([]);
    // A caller without a token is told 401, not 413: the body is not read.
    expect((await put(null, { raw: big, token: null })).status).toBe(401);
    // A body at the limit is read.
    const fits = JSON.stringify({ state: "CA", pad: "" });
    const padded = fits.replace('""', `"${"x".repeat(RESIDENCE_BODY_MAX_BYTES - fits.length)}"`);
    expect(padded.length).toBe(RESIDENCE_BODY_MAX_BYTES);
    expect((await put(null, { raw: padded })).status).toBe(200);
  });

  it("A3 accepts only a listed code or null, exactly as listed", async () => {
    const refused: Array<[string, string]> = [
      ["not JSON", "{"],
      ["empty", ""],
      ["null body", "null"],
      ["an array", '["CA"]'],
      ["a bare string", '"CA"'],
      ["no key", "{}"],
      ["another key only", '{"residence_state":"CA"}'],
      ["lower case", '{"state":"ca"}'],
      ["a leading space", '{"state":" CA"}'],
      ["a trailing space", '{"state":"CA "}'],
      ["a code of the form not in the list", '{"state":"XX"}'],
      ["a territory", '{"state":"PR"}'],
      ["a name", '{"state":"California"}'],
      ["a number", '{"state":6}'],
      ["an object", '{"state":{}}'],
      ["an array value", '{"state":["CA"]}'],
      ["a boolean", '{"state":true}'],
    ];
    for (const [name, raw] of refused) {
      const res = await put(null, { raw });
      expect(res.status, name).toBe(400);
      expect(res.json.code, name).toBe("RESIDENCE_INVALID_REQUEST");
    }
    expect(state.updates).toEqual([]);

    for (const code of ["CA", "DC", "WY", "AL"]) {
      expect((await put({ state: code })).status, code).toBe(200);
    }
    expect(state.updates.map((u) => u.payload.residence_state)).toEqual(["CA", "DC", "WY", "AL"]);
  });

  it("A4 A5 writes the verified user's row only, with the state and updated_at and nothing else", async () => {
    const forged = {
      state: "CA",
      userId: "user-b",
      user_id: "user-b",
      id: "user-b",
      email: "x@example.com",
      first_name: "Forged",
      residence_state: "TX",
      updated_at: "2020-01-01T00:00:00Z",
    };
    const res = await put(forged);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(state.updates).toEqual([
      { payload: { residence_state: "CA", updated_at: NOW }, filters: [["id", "user-a"]] },
    ]);
    expect(state.users[0]).toEqual({
      id: "user-a",
      email: "a@example.com",
      first_name: "A",
      residence_state: "CA",
      updated_at: NOW,
    });
    expect(state.users[1].residence_state).toBe("NY");
    expect(state.users[1].updated_at).toBe("old");
  });

  it("A6 null clears the stored state", async () => {
    state.users[0].residence_state = "CA";
    const res = await put({ state: null });
    expect(res.status).toBe(200);
    expect(state.updates).toEqual([
      { payload: { residence_state: null, updated_at: NOW }, filters: [["id", "user-a"]] },
    ]);
    expect(state.users[0].residence_state).toBeNull();
  });

  it("A7 a write that changed no row, several rows, or failed is never answered as saved", async () => {
    // No row for this user: nothing was written, and the answer says so.
    state.users = [state.users[1]];
    const missing = await put({ state: "CA" });
    expect(missing.status).toBe(409);
    expect(missing.json.code).toBe("RESIDENCE_NO_PROFILE");
    expect(state.users).toHaveLength(1);

    const answers: Array<[string, () => Answer]> = [
      ["an error", () => ({ data: null, error: { code: "23514", message: SECRET } })],
      ["two rows", () => ({ data: [{ id: "user-a" }, { id: "user-a" }], error: null })],
      ["no array", () => ({ data: null, error: null })],
      ["a throw", () => {
        throw new Error(SECRET);
      }],
    ];
    for (const [name, answer] of answers) {
      state.writeAnswer = answer;
      const res = await put({ state: "CA" });
      expect(res.status, name).toBe(500);
      expect(res.json.code, name).toBe("SERVER_ERROR");
      expect(res.text, name).not.toContain(SECRET);
    }
  });

  it("A8 GET answers the stored state of the token's user, and never a failed read as null", async () => {
    expect((await get()).json).toEqual({ state: null });
    state.users[0].residence_state = "CA";
    const stored = await get("tok-a", "?id=user-b&userId=user-b");
    expect(stored.status).toBe(200);
    expect(stored.json).toEqual({ state: "CA" });
    expect(state.readFilters.every(([c, v]) => c === "id" && v === "user-a")).toBe(true);
    // A code of the right form that is not in the list is returned as stored.
    state.users[0].residence_state = "PR";
    expect((await get()).json).toEqual({ state: "PR" });
    // No row at all is no state.
    state.users = [state.users[1]];
    expect((await get()).json).toEqual({ state: null });

    state.readError = { code: "PGRST000", message: SECRET };
    const failed = await get();
    expect(failed.status).toBe(503);
    expect(failed.json.code).toBe("RESIDENCE_UNAVAILABLE");
    expect(failed.text).not.toContain(SECRET);
    expect(failed.text).not.toContain('"state"');

    state.readError = null;
    state.users = [{ id: "user-a", residence_state: "ca" }];
    const malformed = await get();
    expect(malformed.status).toBe(503);
    expect(malformed.text).not.toContain('"state"');
    expect(state.updates).toEqual([]);
  });

  it("A9 marks every answer private, no-store", async () => {
    const answers: Res[] = [];
    answers.push(await get(null));
    answers.push(await put({ state: "CA" }, { token: null }));
    answers.push(await get());
    answers.push(await put({ state: "CA" }));
    answers.push(await put({ state: "XX" }));
    answers.push(await put(null, { raw: JSON.stringify({ pad: "x".repeat(RESIDENCE_BODY_MAX_BYTES) }) }));
    state.writeAnswer = () => ({ data: null, error: { code: "x", message: "x" } });
    answers.push(await put({ state: "CA" }));
    state.writeAnswer = () => ({ data: [], error: null });
    answers.push(await put({ state: "CA" }));
    state.readError = { code: "x", message: "x" };
    answers.push(await get());
    state.keyConfigured = false;
    answers.push(await get());
    expect(answers.map((a) => a.status)).toEqual([401, 401, 200, 200, 400, 413, 500, 409, 503, 503]);
    for (const a of answers) expect(a.cache).toBe("private, no-store");
  });

  it("A10 logs the method, the outcome and a code only, at the level of the outcome", async () => {
    await get();
    await put({ state: "WY", userId: "user-b" });
    await put({ state: null });
    await put({ state: "wy" });
    await put(null, { raw: JSON.stringify({ state: "WY", pad: "x".repeat(RESIDENCE_BODY_MAX_BYTES) }) });
    state.writeAnswer = () => ({ data: null, error: { code: "23514", message: `${SECRET} WY` } });
    await put({ state: "WY" });
    state.writeAnswer = () => ({ data: null, error: { code: "42501; drop table x", message: "x" } });
    await put({ state: "WY" });
    state.writeAnswer = () => ({ data: [], error: null });
    await put({ state: "WY" });
    state.writeAnswer = null;
    state.readError = { code: "PGRST000", message: `${SECRET} WY` };
    await get();
    state.readError = null;
    state.users[0].residence_state = "WY";
    await get();

    expect(leveled).toEqual([
      ["info", "[account-residence] method=GET outcome=read"],
      ["info", "[account-residence] method=PUT outcome=saved"],
      ["info", "[account-residence] method=PUT outcome=cleared"],
      ["warn", "[account-residence] method=PUT outcome=invalid"],
      ["warn", "[account-residence] method=PUT outcome=too_large"],
      ["error", "[account-residence] method=PUT outcome=failed code=23514"],
      ["error", "[account-residence] method=PUT outcome=failed code=invalid"],
      ["warn", "[account-residence] method=PUT outcome=no_profile"],
      ["warn", "[account-residence] method=GET outcome=read_failed code=PGRST000"],
      ["info", "[account-residence] method=GET outcome=read"],
    ]);
    const LINE = /^\[account-residence\] method=(GET|PUT) outcome=[a-z_]+(?: code=[A-Za-z0-9_]{1,32})?$/;
    for (const line of lines()) expect(line).toMatch(LINE);
    const all = lines().join("\n");
    for (const secret of ["WY", "wy", "user-a", "user-b", SECRET, "drop table"]) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it("A12 a write client that cannot be made after a verified token is 500, logged, and writes nothing", async () => {
    state.adminClientFails = true;
    const res = await put({ state: "CA" });
    expect(res.status).toBe(500);
    expect(res.json).toEqual({
      error: "We couldn't save that just now. Please try again.",
      code: "SERVER_ERROR",
    });
    expect(res.cache).toBe("private, no-store");
    expect(state.getUserCalls).toBe(1);
    expect(state.updates).toEqual([]);
    expect(state.otherWrites).toBe(0);
    expect(state.users[0].residence_state).toBeNull();
    expect(leveled).toEqual([
      ["error", "[account-residence] method=PUT outcome=failed code=client_unavailable"],
    ]);
  });

  it("A11 changes the users table only by update", async () => {
    await put({ state: "CA" });
    await put({ state: null });
    await get();
    expect(state.otherWrites).toBe(0);
    expect(state.updates).toHaveLength(2);
  });
});
