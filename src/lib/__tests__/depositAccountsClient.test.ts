import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionReadResult } from "../supabase-browser";
import type { HouseholdHttp } from "../householdClient";
import { BANK_SCREEN_FETCH_TIMEOUT_MS } from "../screenFetchTimeout";
import {
  DEPOSIT_ACCOUNTS_PATH,
  loadDepositAccounts,
  readDepositAnswer,
} from "../depositAccountsClient";

/**
 * The deposit account screen's request and the reading of its answer,
 * executed with a fake session read and a fake network.
 *
 * Mutations and the test each one turns red:
 *   C1  the body carries a key other than the time zone, or the request is
 *       not one POST to the route
 *   C2  a request sent when the session read found no session
 *   C3  a session that could not be confirmed read as ended
 *   C4  a 401 read as an ended session (whose sign-in link leads back here)
 *       or as a failed load, instead of a session that could not be confirmed
 *   C5  a throw from the session read or the network escaping the loader, or
 *       a non-2xx answer read as an answer
 *   C6  the server's sentence or code carried into the result
 *   C7  an unknown status read as one of the five simple ones, or a simple
 *       status not read
 *   C8  any one shape check of an evaluated answer removed
 *   C9  the abort signal not passed to the request, so the time limit
 *       cannot end it
 *   C10 the default time limit made other than the bank screens' limit
 */

const SESSION = {
  status: "session",
  session: { access_token: "tok" },
} as unknown as SessionReadResult;
const NONE = { status: "none" } as unknown as SessionReadResult;
const UNAVAILABLE = { status: "unavailable", reason: "timeout", elapsedMs: 1 } as unknown as SessionReadResult;

type Sent = { path: string; method: string; accessToken: string; body: unknown; signal?: AbortSignal };

function fakeHttp(answer: { status: number; json: unknown } | null | "hang"): {
  http: HouseholdHttp;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const http: HouseholdHttp = (path, init) => {
    sent.push({
      path,
      method: init.method,
      accessToken: init.accessToken,
      body: init.body,
      signal: init.signal,
    });
    if (answer === "hang") {
      return new Promise((resolve) => {
        init.signal?.addEventListener("abort", () => resolve(null));
      });
    }
    return Promise.resolve(answer);
  };
  return { http, sent };
}

function replay(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    feesCents: 1200,
    feesByKind: { monthly_maintenance: 1200 },
    interestCents: 3,
    bonusCents: 500,
    netCents: -697,
    waivedCycles: 0,
    overdraftItems: 1,
    unfavorableReads: [],
    negativeDays: 4,
    feeDays: 12,
    longestNegativeRunDays: 2,
    ...over,
  };
}

function evaluated(): Record<string, any> {
  return {
    success: true,
    status: "evaluated",
    groups: [
      {
        productType: "checking",
        basis: "replay",
        replayWindow: { start: "2025-11-01", end: "2026-10-31" },
        reason: null,
        ranked: [
          {
            productId: "p-1",
            productName: "One Checking",
            institutionName: "Bank One",
            rank: 1,
            replay: replay(),
            structure: null,
            notEvaluatedFees: ["wire_out"],
            assumptions: ["day_count_365"],
          },
        ],
      },
      {
        productType: "savings_mmda",
        basis: "structure",
        replayWindow: null,
        reason: "no_accounts_of_type",
        ranked: [
          {
            productId: "p-2",
            productName: null,
            institutionName: null,
            rank: 1,
            replay: null,
            structure: { maintenanceFree: true, overdraftFree: false, lowestTierApyBps: 400 },
            notEvaluatedFees: [],
            assumptions: [],
          },
        ],
      },
    ],
    assumptions: ["flows_replayed_as_is"],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the request (C1, C2, C3)", () => {
  it("C1 sends one POST to the route with the time zone only", async () => {
    const { http, sent } = fakeHttp({ status: 200, json: { success: true, status: "disabled" } });
    await loadDepositAccounts(async () => SESSION, http, "America/Los_Angeles");
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe(DEPOSIT_ACCOUNTS_PATH);
    expect(sent[0].path).toBe("/api/finance/deposit-accounts");
    expect(sent[0].method).toBe("POST");
    expect(sent[0].accessToken).toBe("tok");
    expect(sent[0].body).toEqual({ timeZone: "America/Los_Angeles" });
    expect(Object.keys(sent[0].body as object)).toEqual(["timeZone"]);

    const none = fakeHttp({ status: 200, json: { success: true, status: "disabled" } });
    await loadDepositAccounts(async () => SESSION, none.http, null);
    expect(none.sent[0].body).toEqual({ timeZone: null });
  });

  it("C2 sends nothing when the session read found no session, and the session has ended", async () => {
    const { http, sent } = fakeHttp({ status: 200, json: { success: true, status: "disabled" } });
    expect(await loadDepositAccounts(async () => NONE, http, null)).toEqual({ kind: "session_ended" });
    expect(sent).toHaveLength(0);
  });

  it("C3 sends nothing when the session could not be confirmed, and does not call it ended", async () => {
    const { http, sent } = fakeHttp({ status: 200, json: { success: true, status: "disabled" } });
    expect(await loadDepositAccounts(async () => UNAVAILABLE, http, null)).toEqual({
      kind: "session_unconfirmed",
    });
    const noToken = { status: "session", session: { access_token: "" } } as unknown as SessionReadResult;
    expect(await loadDepositAccounts(async () => noToken, http, null)).toEqual({
      kind: "session_unconfirmed",
    });
    expect(sent).toHaveLength(0);
  });
});

describe("how a load ends (C4, C5, C6)", () => {
  it("C4 reads a 401 as a session that could not be confirmed, not as an ended one", async () => {
    const { http, sent } = fakeHttp({ status: 401, json: { error: "Unauthorized" } });
    expect(await loadDepositAccounts(async () => SESSION, http, null)).toEqual({ kind: "session_unconfirmed" });
    // The 401 came back to a request that went out, so the browser held a session.
    expect(sent).toHaveLength(1);
  });

  it("C5 reads every other failure as failed, and never rejects", async () => {
    for (const status of [400, 403, 404, 500, 502, 503]) {
      const { http } = fakeHttp({ status, json: { success: true, status: "disabled" } });
      expect(await loadDepositAccounts(async () => SESSION, http, null), String(status)).toEqual({
        kind: "failed",
      });
    }
    const unreachable = fakeHttp(null);
    expect(await loadDepositAccounts(async () => SESSION, unreachable.http, null)).toEqual({ kind: "failed" });

    const throwing: HouseholdHttp = () => Promise.reject(new Error("x"));
    expect(await loadDepositAccounts(async () => SESSION, throwing, null)).toEqual({ kind: "failed" });

    const { http, sent } = fakeHttp({ status: 200, json: { success: true, status: "disabled" } });
    const readThrows = () => Promise.reject(new Error("read"));
    expect(await loadDepositAccounts(readThrows, http, null)).toEqual({ kind: "session_unconfirmed" });
    expect(sent).toHaveLength(0);
  });

  it("C6 carries no sentence or code from the server into the result", async () => {
    const body = { error: "We couldn't compare deposit accounts right now.", code: "CATALOG_UNAVAILABLE" };
    for (const status of [500, 503]) {
      const { http } = fakeHttp({ status, json: body });
      const result = await loadDepositAccounts(async () => SESSION, http, null);
      expect(result).toEqual({ kind: "failed" });
      expect(JSON.stringify(result)).not.toContain("compare");
      expect(JSON.stringify(result)).not.toContain("CATALOG");
    }
    const { http } = fakeHttp({ status: 200, json: { success: true, status: "no_bank", error: "x", code: "y" } });
    const result = await loadDepositAccounts(async () => SESSION, http, null);
    expect(result).toEqual({ kind: "answer", answer: { success: true, status: "no_bank" } });
  });
});

describe("reading the answer (C7, C8)", () => {
  it("C7 reads the five simple statuses as they are, and nothing else as one of them", () => {
    for (const status of ["disabled", "state_missing", "state_unsupported", "no_bank", "banks_not_read"]) {
      expect(readDepositAnswer({ success: true, status }), status).toEqual({ success: true, status });
    }
    for (const body of [
      { success: true, status: "paused" },
      { success: true, status: "DISABLED" },
      { success: true },
      { success: false, status: "disabled" },
      { status: "disabled" },
      { success: "true", status: "disabled" },
      { success: true, status: ["disabled"] },
    ]) {
      expect(readDepositAnswer(body as Record<string, unknown>), JSON.stringify(body)).toBeNull();
    }
  });

  it("C8 reads an evaluated answer only when every part of it is in shape", () => {
    const ok = readDepositAnswer(evaluated());
    expect(ok).not.toBeNull();
    expect(ok).toEqual(evaluated());

    const hidden = evaluated();
    hidden.groups[0].ranked[0].replay = replay({ negativeDays: null, feeDays: null, longestNegativeRunDays: null });
    expect(readDepositAnswer(hidden)).not.toBeNull();

    const bad: Array<[string, (a: Record<string, any>) => void]> = [
      ["no groups", (a) => delete a.groups],
      ["one group", (a) => a.groups.pop()],
      ["three groups", (a) => a.groups.push(a.groups[0])],
      ["the same group twice", (a) => (a.groups[1].productType = "checking")],
      ["an unknown product type", (a) => (a.groups[0].productType = "cd")],
      ["an unknown basis", (a) => (a.groups[0].basis = "guess")],
      ["a replay group without a window", (a) => (a.groups[0].replayWindow = null)],
      ["a window date of another form", (a) => (a.groups[0].replayWindow.end = "10/31/2026")],
      ["a replay group with a reason", (a) => (a.groups[0].reason = "x")],
      ["a structure group with a window", (a) => (a.groups[1].replayWindow = { start: "2025-11-01", end: "2026-10-31" })],
      ["a structure group without a reason", (a) => (a.groups[1].reason = null)],
      ["ranked not a list", (a) => (a.groups[0].ranked = {})],
      ["a product not an object", (a) => (a.groups[0].ranked[0] = "p-1")],
      ["a product id not text", (a) => (a.groups[0].ranked[0].productId = 1)],
      ["a product name as a number", (a) => (a.groups[0].ranked[0].productName = 7)],
      ["an institution name missing", (a) => delete a.groups[0].ranked[0].institutionName],
      ["a rank as text", (a) => (a.groups[0].ranked[0].rank = "1")],
      ["a rank of 0", (a) => (a.groups[0].ranked[0].rank = 0)],
      ["a replay group without a replay", (a) => (a.groups[0].ranked[0].replay = null)],
      ["a replay group with a structure", (a) => (a.groups[0].ranked[0].structure = { maintenanceFree: true, overdraftFree: true, lowestTierApyBps: 0 })],
      ["a structure group with a replay", (a) => (a.groups[1].ranked[0].replay = replay())],
      ["a structure group without a structure", (a) => (a.groups[1].ranked[0].structure = null)],
      ["a fractional amount", (a) => (a.groups[0].ranked[0].replay.netCents = 1.5)],
      ["an amount as text", (a) => (a.groups[0].ranked[0].replay.feesCents = "1200")],
      ["interest missing", (a) => delete a.groups[0].ranked[0].replay.interestCents],
      ["bonus missing", (a) => delete a.groups[0].ranked[0].replay.bonusCents],
      ["a fee kind amount as text", (a) => (a.groups[0].ranked[0].replay.feesByKind = { monthly_maintenance: "1" })],
      ["fees by kind not an object", (a) => (a.groups[0].ranked[0].replay.feesByKind = [])],
      ["a negative count", (a) => (a.groups[0].ranked[0].replay.overdraftItems = -1)],
      ["a waived count missing", (a) => delete a.groups[0].ranked[0].replay.waivedCycles],
      ["a negative day count", (a) => (a.groups[0].ranked[0].replay.feeDays = -1)],
      ["one day count hidden alone", (a) => (a.groups[0].ranked[0].replay.feeDays = null)],
      ["unfavorable reads not a list", (a) => (a.groups[0].ranked[0].replay.unfavorableReads = "x")],
      ["a code not text", (a) => a.groups[0].ranked[0].assumptions.push(3)],
      ["fees not evaluated missing", (a) => delete a.groups[0].ranked[0].notEvaluatedFees],
      ["a structure flag as text", (a) => (a.groups[1].ranked[0].structure.maintenanceFree = "yes")],
      ["a negative rate", (a) => (a.groups[1].ranked[0].structure.lowestTierApyBps = -5)],
      ["a fractional rate", (a) => (a.groups[1].ranked[0].structure.lowestTierApyBps = 4.5)],
      ["no top-level assumptions", (a) => delete a.assumptions],
      ["a top-level assumption not text", (a) => (a.assumptions = [null])],
    ];
    for (const [name, change] of bad) {
      const a = evaluated();
      change(a);
      expect(readDepositAnswer(a), name).toBeNull();
    }
  });

  it("C8 a 2xx answer of another shape is a failed load, not a part of one", async () => {
    const a = evaluated();
    a.groups[0].ranked[0].rank = 0;
    const { http } = fakeHttp({ status: 200, json: a });
    expect(await loadDepositAccounts(async () => SESSION, http, null)).toEqual({ kind: "failed" });
    const notJson = fakeHttp({ status: 200, json: "evaluated" });
    expect(await loadDepositAccounts(async () => SESSION, notJson.http, null)).toEqual({ kind: "failed" });
  });
});

describe("the time limit (C9, C10)", () => {
  it("C9 aborts the request when the limit passes, and the load fails", async () => {
    const { http, sent } = fakeHttp("hang");
    const result = await loadDepositAccounts(async () => SESSION, http, null, 10);
    expect(result).toEqual({ kind: "failed" });
    expect(sent).toHaveLength(1);
    expect(sent[0].signal).toBeDefined();
    expect(sent[0].signal?.aborted).toBe(true);
  });

  it("C10 waits the bank screens' limit by default, and no longer", async () => {
    vi.useFakeTimers();
    const { http, sent } = fakeHttp("hang");
    let settled: unknown = "pending";
    void loadDepositAccounts(async () => SESSION, http, null).then((r) => {
      settled = r;
    });
    await vi.advanceTimersByTimeAsync(BANK_SCREEN_FETCH_TIMEOUT_MS - 1);
    expect(settled).toBe("pending");
    expect(sent[0].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal?.aborted).toBe(true);
    expect(settled).toEqual({ kind: "failed" });
  });
});
