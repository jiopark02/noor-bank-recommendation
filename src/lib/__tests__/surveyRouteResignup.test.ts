import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/survey without an Authorization header: the first signup step,
 * through the route's own adapters (lookup rpc, getUserById, createUser,
 * generateLink, claim rpc, the two senders). updateUserById and deleteUser
 * are faked too, only to prove the step never calls them.
 *
 * HOW
 * The admin client and the email senders are faked; next/server's `after` is
 * replaced by one that only records the task, so each test sees the answer
 * first and runs the work afterwards, as the platform does. The route,
 * emailSignup.ts, authUserLookup.ts and confirmationSendLimit.ts run for
 * real. Every fake records its calls in one shared order.
 *
 * Mutations of route.ts and the tests each one turns red:
 *   any admin call other than the per-network claim made
 *   before the answer                                        -> RR0
 *   the lookup not done through the lookup function           -> RR1, RR4
 *   the adapter not passing the user's own metadata           -> RR1
 *   the not-found mapping of getUserById removed              -> RR2
 *   every getUserById error mapped to "no user"               -> RR3
 *   the creation without the mark, with another key, or
 *   confirmed (email_confirm)                                 -> RR4
 *   the mark written in a separate call, or a delete restored -> RR4
 *   any key added to generateLink's metadata                  -> RR4
 *   the creation's email_exists answer swallowed by the adapter -> RR10
 *   the request's password or names reaching any admin call   -> RR4, RR9
 *   the account-exists email sent without a claim             -> RR5
 *   a branch answering a different body                       -> RR6
 *   a header that does not verify answered as a signup        -> RR7
 *   the pause gate moved after the answer                     -> RR8
 */

const USER_ID = "00000000-0000-4000-8000-0000000000a1";
const NEW_ID = "00000000-0000-4000-8000-0000000000b2";
const EMAIL = "ann@example.com";
const BODY_PASSWORD = "Body#Pass1";
const STORED_METADATA = { first_name: "Stored", last_name: "Row" };

type Recorded = { name: string; args: unknown[]; order: number };
type LookupRow = { user_id: string; email_confirmed: boolean };

const state = {
  order: 0,
  calls: [] as Recorded[],
  afterTasks: [] as Array<() => unknown>,
  lookup: { data: [] as LookupRow[] | null, error: null as unknown },
  getUserById: (async () => ({ data: { user: null }, error: null })) as (
    id: string
  ) => Promise<{ data: { user: unknown }; error: unknown }>,
  linkUserId: NEW_ID,
  createError: null as unknown,
  tokens: 0,
};

function record(name: string, ...args: unknown[]): void {
  state.order += 1;
  state.calls.push({ name, args, order: state.order });
}

function callsTo(name: string): Recorded[] {
  return state.calls.filter((c) => c.name === name);
}

function fakeAdmin() {
  return {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          record("getUserById", id);
          return state.getUserById(id);
        },
        createUser: async (attributes: unknown) => {
          record("createUser", attributes);
          return state.createError
            ? { data: { user: null }, error: state.createError }
            : { data: { user: { id: NEW_ID } }, error: null };
        },
        generateLink: async (params: unknown) => {
          record("generateLink", params);
          state.tokens += 1;
          return {
            data: {
              user: { id: state.linkUserId },
              properties: { hashed_token: "tok_" + state.tokens },
            },
            error: null,
          };
        },
        updateUserById: async (id: string, attributes: unknown) => {
          record("updateUserById", id, attributes);
          return { data: { user: null }, error: null };
        },
        deleteUser: async (id: string) => {
          record("deleteUser", id);
          return { error: null };
        },
      },
    },
    rpc: async (fn: string, args: unknown) => {
      record("rpc:" + fn, args);
      if (fn === "auth_user_lookup_by_email") return state.lookup;
      return { data: true, error: null };
    },
    from: (table: string) => {
      record("from", table);
      throw new Error("no table is read or written on the signup step");
    },
  };
}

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
  createAdminClient: () => fakeAdmin(),
  isSupabaseAdminConfigured: () => true,
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async (to: string, link: string) => {
    record("sendConfirmation", to, link);
    return true;
  },
  sendAccountExistsEmail: async (to: string, appUrl: string) => {
    record("sendAccountExists", to, appUrl);
    return true;
  },
}));

async function post(
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; text: string }> {
  const { POST } = await import("../../app/api/survey/route");
  const res = await POST(
    new Request("https://noor.test/api/survey", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }) as unknown as NextRequest
  );
  return { status: res.status, text: await res.text() };
}

async function runAfter(): Promise<void> {
  const tasks = state.afterTasks.splice(0);
  for (const task of tasks) await task();
}

const SIGNUP = {
  email: " Ann@Example.com ",
  password: BODY_PASSWORD,
  first_name: "Request",
  last_name: "Names",
  monthly_income: 2000,
  monthly_budget: 1500,
};

function unconfirmedMarked() {
  state.lookup = { data: [{ user_id: USER_ID, email_confirmed: false }], error: null };
  state.linkUserId = USER_ID;
  state.getUserById = async (id) => ({
    data: {
      user: {
        id,
        email: EMAIL,
        email_confirmed_at: null,
        app_metadata: { provider: "email", password_unset: true },
        user_metadata: STORED_METADATA,
      },
    },
    error: null,
  });
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  state.order = 0;
  state.calls = [];
  state.afterTasks = [];
  state.lookup = { data: [], error: null };
  state.linkUserId = NEW_ID;
  state.createError = null;
  state.tokens = 0;
  state.getUserById = async () => ({ data: { user: null }, error: null });
  delete process.env.SIGNUP_DISABLED;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sentinel-service-role-key-for-tests");
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  delete process.env.SIGNUP_DISABLED;
  vi.unstubAllEnvs();
});

function consoleLines(): string[] {
  return spies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(" "));
}

describe("the signup step through the route", () => {
  it("RR0 the answer is made before any admin call; the work is left to after()", async () => {
    unconfirmedMarked();
    const res = await post(SIGNUP);
    expect(res.status).toBe(200);
    expect(state.calls.map((c) => c.name)).toEqual(["rpc:prelogin_request_claim"]);
    expect(state.afterTasks).toHaveLength(1);
  });

  it("RR1 an unconfirmed, marked user: lookup, Auth read, claim, token with the user's own metadata, send", async () => {
    unconfirmedMarked();
    await post(SIGNUP);
    await runAfter();

    const lookups = callsTo("rpc:auth_user_lookup_by_email");
    expect(lookups.map((c) => c.args)).toEqual([[{ p_email: EMAIL }]]);
    const read = callsTo("getUserById");
    expect(read.map((c) => c.args)).toEqual([[USER_ID]]);
    const claims = callsTo("rpc:email_confirmation_claim");
    expect(claims.map((c) => c.args)).toEqual([[{ p_user_id: USER_ID }]]);
    const links = callsTo("generateLink");
    expect(links).toHaveLength(1);
    expect(links[0].args[0]).toMatchObject({
      type: "signup",
      email: EMAIL,
      options: { data: STORED_METADATA },
    });
    const sends = callsTo("sendConfirmation");
    expect(sends).toHaveLength(1);
    expect(sends[0].args[0]).toBe(EMAIL);
    expect(String(sends[0].args[1])).toContain("#token_hash=tok_1&type=signup");

    expect(lookups[0].order).toBeLessThan(read[0].order);
    expect(read[0].order).toBeLessThan(claims[0].order);
    expect(claims[0].order).toBeLessThan(links[0].order);
    expect(links[0].order).toBeLessThan(sends[0].order);

    expect(callsTo("from")).toEqual([]);
    expect(callsTo("createUser")).toEqual([]);
    expect(callsTo("deleteUser")).toEqual([]);
    expect(callsTo("updateUserById")).toEqual([]);
  });

  it.each([
    { name: "code user_not_found", error: { code: "user_not_found" } },
    { name: "status 404", error: { status: 404 } },
  ])("RR2 getUserById answering $name is 'no user': no claim, no token, no send", async ({ error }) => {
    unconfirmedMarked();
    state.getUserById = async () => ({ data: { user: null }, error });
    const res = await post(SIGNUP);
    await runAfter();
    expect(res.status).toBe(200);
    expect(callsTo("rpc:email_confirmation_claim")).toEqual([]);
    expect(callsTo("generateLink")).toEqual([]);
    expect(callsTo("sendConfirmation")).toEqual([]);
    expect(consoleLines()).toContain("[signup-step1] branch=unconfirmed outcome=no_auth_user");
  });

  it("RR3 any other getUserById error sends nothing and is logged by code, the answer unchanged", async () => {
    unconfirmedMarked();
    state.getUserById = async () => ({
      data: { user: null },
      error: { code: "unexpected_failure", status: 500 },
    });
    const res = await post(SIGNUP);
    await runAfter();
    expect(res.status).toBe(200);
    expect(callsTo("rpc:email_confirmation_claim")).toEqual([]);
    expect(callsTo("sendConfirmation")).toEqual([]);
    expect(consoleLines()).toContain(
      "[signup-step1] branch=unconfirmed outcome=auth_read_error code=unexpected_failure"
    );
  });

  it("RR4 a new address: one creation carrying the mark, then claim, one token with empty metadata, send", async () => {
    await post(SIGNUP);
    await runAfter();

    const creations = callsTo("createUser");
    expect(creations).toHaveLength(1);
    const created = creations[0].args[0] as { password: string };
    expect(created).toEqual({
      email: EMAIL,
      password: created.password,
      app_metadata: { password_unset: true },
    });
    expect(typeof created.password).toBe("string");
    expect(created.password).not.toBe(BODY_PASSWORD);

    const links = callsTo("generateLink");
    expect(links).toHaveLength(1);
    const params = links[0].args[0] as { password: string };
    expect(params).toEqual({
      type: "signup",
      email: EMAIL,
      password: params.password,
      options: { data: {} },
    });
    expect(params.password).not.toBe(BODY_PASSWORD);

    const claims = callsTo("rpc:email_confirmation_claim");
    expect(claims.map((c) => c.args)).toEqual([[{ p_user_id: NEW_ID }]]);
    const sends = callsTo("sendConfirmation");
    expect(sends).toHaveLength(1);
    expect(String(sends[0].args[1])).toContain("#token_hash=tok_1&type=signup");

    expect(creations[0].order).toBeLessThan(claims[0].order);
    expect(claims[0].order).toBeLessThan(links[0].order);
    expect(links[0].order).toBeLessThan(sends[0].order);

    expect(callsTo("updateUserById")).toEqual([]);
    expect(callsTo("deleteUser")).toEqual([]);
    expect(callsTo("getUserById")).toEqual([]);
    expect(callsTo("from")).toEqual([]);
  });

  it("RR10 a creation refused with email_exists: nothing claimed, linked or sent, the same answer", async () => {
    state.createError = { code: "email_exists", status: 422 };
    const res = await post(SIGNUP);
    await runAfter();
    expect(res.status).toBe(200);
    expect(callsTo("createUser")).toHaveLength(1);
    expect(callsTo("rpc:email_confirmation_claim")).toEqual([]);
    expect(callsTo("generateLink")).toEqual([]);
    expect(callsTo("sendConfirmation")).toEqual([]);
    expect(callsTo("rpc:auth_user_lookup_by_email")).toHaveLength(1);
    expect(consoleLines()).toContain("[signup-step1] branch=none outcome=exists_on_create");
  });

  it("RR5 a confirmed address: claim, then the account-exists email; no token", async () => {
    state.lookup = { data: [{ user_id: USER_ID, email_confirmed: true }], error: null };
    await post(SIGNUP);
    await runAfter();
    const claims = callsTo("rpc:email_confirmation_claim");
    const sends = callsTo("sendAccountExists");
    expect(claims.map((c) => c.args)).toEqual([[{ p_user_id: USER_ID }]]);
    expect(sends).toHaveLength(1);
    expect(sends[0].args[0]).toBe(EMAIL);
    expect(sends[0].order).toBeGreaterThan(claims[0].order);
    expect(callsTo("generateLink")).toEqual([]);
    expect(callsTo("getUserById")).toEqual([]);
  });

  it("RR6 new, taken on creation, unconfirmed, confirmed and a failed lookup all answer the same bytes", async () => {
    const texts: string[] = [];
    texts.push((await post(SIGNUP)).text);
    state.createError = { code: "email_exists", status: 422 };
    texts.push((await post(SIGNUP)).text);
    unconfirmedMarked();
    texts.push((await post(SIGNUP)).text);
    state.lookup = { data: [{ user_id: USER_ID, email_confirmed: true }], error: null };
    texts.push((await post(SIGNUP)).text);
    state.lookup = { data: null, error: { code: "42501" } };
    texts.push((await post(SIGNUP)).text);
    await runAfter();
    expect(new Set(texts).size).toBe(1);
    expect(JSON.parse(texts[0])).toEqual({
      success: true,
      message: expect.any(String),
    });
  });

  it("RR7 a header that does not verify is 401 and schedules nothing", async () => {
    const res = await post(SIGNUP, { authorization: "Bearer not-a-token" });
    expect(res.status).toBe(401);
    expect(JSON.parse(res.text).code).toBe("AUTH_REQUIRED");
    expect(state.afterTasks).toEqual([]);
    expect(state.calls).toEqual([]);
  });

  it("RR8 with signups paused: 403 before the answer, nothing scheduled", async () => {
    process.env.SIGNUP_DISABLED = "true";
    const res = await post(SIGNUP);
    expect(res.status).toBe(403);
    expect(state.afterTasks).toEqual([]);
  });

  it("RR9 nothing from the request but the address reaches an admin call or a log line", async () => {
    unconfirmedMarked();
    await post(SIGNUP);
    state.lookup = { data: [], error: null };
    state.linkUserId = NEW_ID;
    await post(SIGNUP);
    await runAfter();
    const recorded = JSON.stringify(state.calls) + "\n" + consoleLines().join("\n");
    for (const secret of [BODY_PASSWORD, "Request", "Names"]) {
      expect(recorded, secret).not.toContain(secret);
    }
    expect(consoleLines().join("\n")).not.toContain("@");
  });
});
