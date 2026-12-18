import { readFileSync } from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { makeFakeClient, type FakeOptions } from "./householdFakeClient";
import {
  REASON_FIELDS,
  lineFields,
  logByOutcome,
  ordinaryLine,
  outcomeOfLine,
  outcomesWithoutReason,
} from "../outcomeLogLevel";
import { HOUSEHOLD_ORDINARY_OUTCOMES, householdGate, householdLog } from "../householdRoute";
import {
  REAUTH_ORDINARY_OUTCOMES,
  REAUTH_REQUEST_SIDE_CAUSES,
  reauthLog,
  reauthRouteGate,
} from "../accountReauthRoute";
import { PASSWORD_SET_ORDINARY_OUTCOMES, passwordSetLog } from "../passwordSet";
import { accountSessionsLog } from "../accountSessionsLog";
import { CRON_MAX_NEW_FACTS_PER_SESSION, capNewFacts } from "../cronInputBudget";
import type { AuthFailureCause } from "../authFailureCause";

/**
 * The level of a log line whose sink mixes ordinary answers with faults: an
 * ordinary line is console.info, every other line keeps the level it had
 * (console.warn for these sinks). A line is ordinary only when its outcome is
 * listed AND each reason field it carries (cause, code, reason) holds a value
 * listed for that outcome, so one outcome word can be ordinary for a cause
 * about the request and a fault for a cause on our side. The text of a line
 * never changes.
 *
 * The household prune route and the reauthentication gate run for real; the
 * service-role client is the household fake, and resolveRequestAuth answers
 * from state so the gate meets each cause.
 *
 * Mutations and the test each one turns red:
 *   an ordinary line written back to console.warn               -> O2, O3, O4, O5, O6
 *   a fault's line moved to console.info                        -> O2, O3, O4, O5, O6
 *   a line with no outcome field quieter than the fallback       -> O1
 *   the level decided from the outcome word alone, without its
 *   reason fields                                                -> O1, O2, O3, O4, O5, O7
 *   a fault cause added to the request-side causes of
 *   `unauthorized`                                               -> O7
 *   the request-side causes of `unauthorized` sent to warn        -> O7
 *   the gate handing the household routes another logger         -> O2
 *   a route not using its sink                                   -> O4, O5
 *   the prune's ok lines back on console.warn, or failed on info -> O6
 *   the cap on new facts logging on console.warn by default      -> O8
 */

const SECRET = "sentinel-cron-secret-levels-7c";

const state = {
  fake: makeFakeClient(),
  auth: {
    ok: true,
    user: { id: "11111111-1111-4111-8111-111111111111", email: "a@example.test" },
  } as { ok: true; user: Record<string, unknown> } | { ok: false; cause: AuthFailureCause },
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("not used here");
  },
  createAdminClient: () => state.fake.client,
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/apiAuth", () => ({
  resolveRequestAuth: async () => state.auth,
}));

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
const savedSecret = process.env.CRON_SECRET;

function lines(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
}

function clearAll(): void {
  warn.mockClear();
  info.mockClear();
  error.mockClear();
}

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.CRON_SECRET = SECRET;
  state.auth = {
    ok: true,
    user: { id: "11111111-1111-4111-8111-111111111111", email: "a@example.test" },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedSecret;
});

function expectInfo(sink: (line: string) => void, line: string): void {
  clearAll();
  sink(line);
  expect(lines(info), line).toEqual([line]);
  expect(lines(warn), line).toEqual([]);
  expect(lines(error), line).toEqual([]);
}

function expectWarn(sink: (line: string) => void, line: string): void {
  clearAll();
  sink(line);
  expect(lines(warn), line).toEqual([line]);
  expect(lines(info), line).toEqual([]);
}

/**
 * Each ordinary outcome without a reason field is info. The same outcome with
 * a reason field the sink does not list for it is a warning, for every reason
 * field: a fault's cause or code must never ride an ordinary word down to
 * info. Each fault outcome is a warning.
 */
function expectSplit(
  sink: (line: string) => void,
  prefix: string,
  ordinary: readonly string[],
  faults: readonly string[]
): void {
  for (const outcome of ordinary) {
    expectInfo(sink, `${prefix} outcome=${outcome}`);
    for (const field of REASON_FIELDS) {
      expectWarn(sink, `${prefix} outcome=${outcome} ${field}=client_unavailable`);
    }
  }
  for (const outcome of faults) {
    expectWarn(sink, `${prefix} outcome=${outcome} code=x`);
  }
}

describe("outcomeLogLevel", () => {
  it("O1 the whole line decides: no outcome, an unlisted outcome, or an unlisted reason value goes to the fallback", () => {
    expect(lineFields("[x] route=a outcome=ok deleted=2")).toEqual({
      route: "a",
      outcome: "ok",
      deleted: "2",
    });
    expect(outcomeOfLine("outcome=first outcome=second")).toBe("first");
    expect(outcomeOfLine("[x] route=a nooutcome=ok")).toBeNull();
    expect(outcomeOfLine("[x] route=a")).toBeNull();

    const isOrdinary = ordinaryLine({
      ...outcomesWithoutReason(["ok"]),
      refused: { cause: ["no_header"] },
    });
    const fallback: string[] = [];
    const sink = (line: string): void => logByOutcome(line, isOrdinary, (l) => fallback.push(l));
    sink("[x] outcome=ok deleted=2");
    sink("[x] outcome=refused cause=no_header");
    sink("[x] no field");
    sink("[x] outcome=okay");
    sink("[x] outcome=ok code=42883");
    sink("[x] outcome=ok reason=throw");
    sink("[x] outcome=refused cause=client_unavailable");
    sink("[x] outcome=refused cause=no_header code=PGRST301");
    expect(lines(info)).toEqual(["[x] outcome=ok deleted=2", "[x] outcome=refused cause=no_header"]);
    expect(fallback).toEqual([
      "[x] no field",
      "[x] outcome=okay",
      "[x] outcome=ok code=42883",
      "[x] outcome=ok reason=throw",
      "[x] outcome=refused cause=client_unavailable",
      "[x] outcome=refused cause=no_header code=PGRST301",
    ]);
  });
});

describe("sinks", () => {
  it("O2 household: the routes' logger splits ordinary answers from faults, and the gate hands it to every route", async () => {
    expectSplit(householdLog, "[household] route=invite-accept", HOUSEHOLD_ORDINARY_OUTCOMES, [
      "call_failed",
      "read_failed",
      "bad_answer",
      "ensure_failed",
      "repair_failed",
      "limit_check_failed",
      "owner_read_failed",
      "owner_read_cancelled",
      "names_failed",
      "read",
    ]);
    const gate = await householdGate(
      new Request("https://noor.test/api/household", {
        headers: { authorization: "Bearer t" },
      }) as unknown as NextRequest
    );
    expect(gate.ok).toBe(true);
    if (gate.ok) expect(gate.context.log).toBe(householdLog);
  });

  it("O3 reauthentication: refusals about the request are info; failures of ours, and a token without a session, stay warnings", () => {
    expectSplit(
      reauthLog,
      "[account-reauth] route=start",
      REAUTH_ORDINARY_OUTCOMES.filter((o) => o !== "unauthorized"),
      ["locked", "unavailable", "auth_unavailable", "send_failed", "no_session"]
    );
  });

  it("O4 set-password: set and the request's own refusals are info; failures, a missing user, and any other code stay warnings", () => {
    expectSplit(
      passwordSetLog,
      "[set-password]",
      PASSWORD_SET_ORDINARY_OUTCOMES.filter((o) => o !== "weak_password"),
      [
        "read_threw",
        "read_failed",
        "write_threw",
        "write_failed",
        "no_user",
        "unavailable",
        "auth_unavailable",
        "consent_unavailable",
      ]
    );
    // The auth server's weak-password refusal carries its own code: ordinary.
    expectInfo(passwordSetLog, "[set-password] outcome=weak_password code=weak_password");
    expectWarn(passwordSetLog, "[set-password] outcome=weak_password code=unexpected_failure");
    expectWarn(passwordSetLog, "[set-password] outcome=weak_password cause=client");
    const route = readFileSync(
      path.resolve(__dirname, "../../app/api/auth/set-password/route.ts"),
      "utf8"
    );
    expect(route).toContain("const log = passwordSetLog;");
  });

  it("O5 sign-out-others: the sign-out is info; every failure stays a warning", () => {
    expectSplit(accountSessionsLog, "[account-sessions] route=sign-out-others", ["signed_out_others"], [
      "failed",
      "unavailable",
      "auth_unavailable",
    ]);
    const route = readFileSync(
      path.resolve(__dirname, "../../app/api/account/sessions/sign-out-others/route.ts"),
      "utf8"
    );
    expect(route).toContain("const log = accountSessionsLog;");
  });
});

describe("the reauthentication gate's unauthorized line", () => {
  const FAULT_CAUSES: AuthFailureCause[] = [
    "supabase_unconfigured",
    "client_unavailable",
    "auth_unreachable",
    "consent_unavailable",
  ];

  async function gate(cause: AuthFailureCause): Promise<number> {
    state.auth = { ok: false, cause };
    clearAll();
    const result = await reauthRouteGate(
      new Request("https://noor.test/api/account/reauth/start", {
        method: "POST",
        headers: { authorization: "Bearer t", "content-type": "application/json" },
        body: "{}",
      }) as unknown as NextRequest,
      "start"
    );
    expect(result.ok).toBe(false);
    return result.ok ? 200 : result.response.status;
  }

  it("O7 a cause of ours stays a warning and a cause about the request is info, run through the gate and through the logger", async () => {
    // Every cause about the request is info, through the real gate.
    expect(REAUTH_REQUEST_SIDE_CAUSES).toEqual(["no_header", "not_bearer", "empty_token", "token_rejected"]);
    for (const cause of REAUTH_REQUEST_SIDE_CAUSES) {
      expect(await gate(cause), cause).toBe(401);
      expect(lines(info), cause).toEqual([`[account-reauth] route=start outcome=unauthorized cause=${cause}`]);
      expect(lines(warn), cause).toEqual([]);
    }

    // The causes the gate answers 401 for that are ours stay warnings.
    for (const cause of ["supabase_unconfigured", "client_unavailable"] as const) {
      expect(await gate(cause), cause).toBe(401);
      expect(lines(warn), cause).toEqual([`[account-reauth] route=start outcome=unauthorized cause=${cause}`]);
      expect(lines(info), cause).toEqual([]);
    }

    // An auth server with no usable answer is answered 503, a warning.
    expect(await gate("auth_unreachable")).toBe(503);
    expect(lines(warn)).toEqual(["[account-reauth] route=start outcome=auth_unavailable"]);
    expect(lines(info)).toEqual([]);

    // The logger itself, for every cause of ours on that word, whichever
    // path writes it.
    for (const cause of FAULT_CAUSES) {
      expectWarn(reauthLog, `[account-reauth] route=verify outcome=unauthorized cause=${cause}`);
    }
    for (const cause of REAUTH_REQUEST_SIDE_CAUSES) {
      expectInfo(reauthLog, `[account-reauth] route=verify outcome=unauthorized cause=${cause}`);
    }
    // A code beside a request-side cause is not ordinary.
    expectWarn(reauthLog, "[account-reauth] route=verify outcome=unauthorized cause=no_header code=x");
  });
});

describe("the household prune cron", () => {
  async function call(options: FakeOptions): Promise<number> {
    state.fake = makeFakeClient(options);
    // The retention delete at the end of the run succeeds with nothing to
    // delete, so it writes no line.
    const from = state.fake.client.from;
    state.fake.client.from = (table: string) => {
      const builder = from(table);
      builder.delete = () => ({ lt: async () => ({ error: null, count: 0 }) });
      return builder;
    };
    const { GET } = await import("../../app/api/cron/prune-household-invites/route");
    const res = await GET(
      new Request("https://noor.test/api/cron/prune-household-invites", {
        headers: { authorization: `Bearer ${SECRET}` },
      }) as unknown as NextRequest
    );
    return res.status;
  }

  it("O6 both prunes that ran are info lines; a failed one is a warning, with the same text", async () => {
    expect(
      await call({
        rpc: {
          household_invites_prune_expired: { data: 2, error: null },
          prelogin_request_prune: { data: 5, error: null },
        },
      })
    ).toBe(200);
    expect(lines(info)).toEqual([
      "[household-prune] outcome=ok deleted=2",
      "[prelogin-prune] outcome=ok deleted=5",
    ]);
    expect(lines(warn)).toEqual([]);

    clearAll();
    expect(
      await call({
        rpc: {
          household_invites_prune_expired: { data: null, error: { code: "P0001" } },
          prelogin_request_prune: { data: null, error: { code: "42883" } },
        },
      })
    ).toBe(500);
    expect(lines(warn)).toEqual([
      "[household-prune] outcome=failed code=P0001",
      "[prelogin-prune] outcome=failed code=42883",
    ]);
    expect(lines(info)).toEqual([]);
  });
});

describe("the cap on new facts", () => {
  it("O8 with no logger given, the count of facts left out is an info line", () => {
    const items = Array.from({ length: CRON_MAX_NEW_FACTS_PER_SESSION + 2 }, (_, i) => i);
    expect(capNewFacts(items)).toHaveLength(CRON_MAX_NEW_FACTS_PER_SESSION);
    expect(info.mock.calls).toEqual([["[cron-facts-cap] dropped=%d", 2]]);
    expect(warn).not.toHaveBeenCalled();
  });
});
