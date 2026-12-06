import { describe, expect, it, vi } from "vitest";
import { analyzeCashFlow } from "@sungwon0162/cf-engine";
import { CUSHION_FLOOR_MAX_CENTS } from "../engineSettings";
import type { HouseholdHttp } from "../householdClient";
import {
  SAFETY_FLOOR_DEFAULT_CENTS,
  SAFETY_FLOOR_OPTIONS,
  SAFETY_FLOOR_PATH,
  SAFETY_FLOOR_SAVE_TIMEOUT_MS,
  SAFETY_FLOOR_UI,
  afterFloorRefetch,
  afterFloorSave,
  currentFloorChoice,
  floorNeedsConfirm,
  floorRequestFor,
  parseDollarsToCents,
  saveSafetyFloor,
} from "../safetyFloorClient";
import { formatCents } from "../bankSummaryView";

/**
 * The decisions behind the choice of safety floor (safetyFloorClient.ts),
 * executed: the options, the option in use, a typed amount, the confirmation,
 * and the one request that saves.
 *
 * Mutations and the test each one turns red:
 *   the option in use decided by the amount alone, so a stored floor
 *   of the default's amount reads as the default                    -> C1
 *   the default's amount in the label or the constant changed away
 *   from what the engine reports as its default                     -> C2
 *   a typed amount read through a floating-point product            -> C3
 *   a fraction of a cent, a negative, an exponent or an empty field
 *   rounded or read as zero instead of refused                      -> C3
 *   an amount over the limit sent to the server                     -> C3
 *   the confirmation asked at an equal amount, or not asked above   -> C4
 *   the confirmation compared with the stored value, so the default
 *   is never asked about                                            -> C4
 *   choosing the default storing its amount instead of deleting
 *   the stored floor                                                -> C5
 *   the request sent to another path, by another method, with
 *   another body, or with no session                                -> C6
 *   a refused request reported as saved                             -> C6
 *   a 5xx answer, which can follow a write that was made, reported
 *   as refused                                                      -> C6
 *   a request with no answer (network failure, no session) reported
 *   as refused, or as saved                                         -> C6
 *   a request cut off at its time limit reported as refused         -> C7
 *   the figures not read again after an unknown outcome, or read
 *   again after a refusal                                           -> C8
 *   an unknown outcome, or a save whose figures could not be
 *   updated, told in the words of a failed save                     -> C8
 */

function minimalEngineInput(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    now: "2026-11-11T12:00:00Z",
    today: "2026-11-11",
    dateBasis: "utc",
    currency: "USD",
    readWindow: { start: "2026-08-14", end: "2026-11-11" },
    period: { start: "2026-08-14", end: "2026-11-11" },
    accounts: [
      {
        accountId: "a",
        type: "depository",
        subtype: "checking",
        currentCents: 100,
        availableCents: null,
        limitCents: null,
        currency: "USD",
        balanceAsOf: null,
        duplicateKey: null,
        connectionKey: "c0",
      },
    ],
    connections: [
      {
        connectionKey: "c0",
        state: "ok",
        lastSuccessfulUpdate: null,
        recurringRead: "ok",
        transactionsTruncated: false,
        earliestTransactionDate: null,
      },
    ],
    transactions: [],
    recurring: { streams: [], incomeStreams: [] },
  };
}

/** Every value found under `key` in `node`, at any depth. */
function valuesUnder(node: unknown, key: string, out: unknown[] = []): unknown[] {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) valuesUnder(item, key, out);
    return out;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === key) out.push(v);
    valuesUnder(v, key, out);
  }
  return out;
}

const session = (token: string | null) => async () =>
  (token === null
    ? { status: "none" }
    : { status: "session", session: { access_token: token } }) as never;

describe("the choice of safety floor", () => {
  it("C1 the option in use follows the floor's source, then its amount", () => {
    expect(currentFloorChoice({ cents: 75000, source: "default" })).toBe("default");
    // The engine's default at another amount is still the default option.
    expect(currentFloorChoice({ cents: 90000, source: "default" })).toBe("default");
    expect(currentFloorChoice({ cents: 50000, source: "default" })).toBe("default");
    expect(currentFloorChoice({ cents: 50000, source: "user" })).toBe("preset_500");
    expect(currentFloorChoice({ cents: 100000, source: "user" })).toBe("preset_1000");
    // A floor the user stored at the default's amount is theirs, not the default.
    expect(currentFloorChoice({ cents: 75000, source: "user" })).toBe("custom");
    expect(currentFloorChoice({ cents: 0, source: "user" })).toBe("custom");
    expect(currentFloorChoice({ cents: 123456, source: "user" })).toBe("custom");
  });

  it("C2 the default option names the amount the engine itself reports as its default", () => {
    const byDefault = analyzeCashFlow(minimalEngineInput() as never, {});
    const reported = valuesUnder(byDefault, "cushionFloorDefaultCents");
    expect(reported.length).toBeGreaterThan(0);
    for (const value of reported) expect(value).toBe(SAFETY_FLOOR_DEFAULT_CENTS);
    // It is the engine's own default, not the floor in use: another floor
    // leaves it as it is.
    const chosen = analyzeCashFlow(minimalEngineInput() as never, {
      cushionFloorCents: { value: 30000, source: "user", asOf: null },
    });
    for (const value of valuesUnder(chosen, "cushionFloorDefaultCents")) {
      expect(value).toBe(SAFETY_FLOOR_DEFAULT_CENTS);
    }

    // The options: their order, words and amounts.
    expect(SAFETY_FLOOR_OPTIONS).toEqual([
      { choice: "preset_500", label: "$500", cents: 50000 },
      { choice: "default", label: "$750 (default)", cents: null },
      { choice: "preset_1000", label: "$1,000", cents: 100000 },
      { choice: "custom", label: "Custom", cents: null },
    ]);
    // Each label that names an amount names the amount it stands for.
    const whole = (cents: number) => formatCents(cents).replace(/\.00$/, "");
    expect(SAFETY_FLOOR_OPTIONS[0].label).toBe(whole(50000));
    expect(SAFETY_FLOOR_OPTIONS[1].label).toBe(`${whole(SAFETY_FLOOR_DEFAULT_CENTS)} (default)`);
    expect(SAFETY_FLOOR_OPTIONS[2].label).toBe(whole(100000));
  });

  it("C3 a typed amount is whole cents exactly, or refused", () => {
    const good: Array<[string, number]> = [
      ["12.34", 1234],
      ["1.15", 115],
      ["0.29", 29],
      ["4.35", 435],
      ["600", 60000],
      ["600.5", 60050],
      ["600.50", 60050],
      ["0", 0],
      ["0.00", 0],
      ["007", 700],
      ["1,000", 100000],
      ["1,234,567.89", 123456789],
      ["$750", 75000],
      ["$ 1,000.00", 100000],
      ["  42  ", 4200],
      ["10000000", CUSHION_FLOOR_MAX_CENTS],
      ["10,000,000.00", CUSHION_FLOOR_MAX_CENTS],
    ];
    for (const [text, cents] of good) {
      expect(parseDollarsToCents(text), text).toEqual({ ok: true, cents });
    }
    const invalid = [
      "",
      "   ",
      "$",
      "abc",
      "1.234",
      "1.",
      ".5",
      "-1",
      "+1",
      "1e3",
      "1 000",
      "1,00",
      "1,0000",
      ",100",
      "1..2",
      "12.3.4",
      "１２",
      "NaN",
      "Infinity",
      "0x10",
    ];
    for (const text of invalid) {
      expect(parseDollarsToCents(text), JSON.stringify(text)).toEqual({ ok: false, reason: "invalid" });
    }
    for (const text of ["10000000.01", "10,000,001", "99999999999999999999", "100000000"]) {
      expect(parseDollarsToCents(text), text).toEqual({ ok: false, reason: "too_large" });
    }
  });

  it("C4 asks before saving only when the floor in use would be more than the spendable cash", () => {
    expect(floorNeedsConfirm(50001, 50000)).toBe(true);
    expect(floorNeedsConfirm(50000, 50000)).toBe(false);
    expect(floorNeedsConfirm(49999, 50000)).toBe(false);
    expect(floorNeedsConfirm(0, 0)).toBe(false);
    expect(floorNeedsConfirm(1, 0)).toBe(true);
    expect(floorNeedsConfirm(50000, -100)).toBe(true);
    // The default is compared by the amount it puts in use, not by what it stores.
    const reset = floorRequestFor("default", "");
    expect(reset.kind).toBe("store");
    if (reset.kind === "store") {
      expect(floorNeedsConfirm(reset.inUseCents, SAFETY_FLOOR_DEFAULT_CENTS - 1)).toBe(true);
      expect(floorNeedsConfirm(reset.inUseCents, SAFETY_FLOOR_DEFAULT_CENTS)).toBe(false);
    }
    expect(SAFETY_FLOOR_UI.confirm).toBe(
      "This floor is more than your spendable cash, so nothing will show as free to spend."
    );
  });

  it("C5 the default deletes the stored floor; a preset or a typed amount stores that amount", () => {
    expect(floorRequestFor("default", "999")).toEqual({
      kind: "store",
      floorCents: null,
      inUseCents: SAFETY_FLOOR_DEFAULT_CENTS,
    });
    expect(floorRequestFor("preset_500", "999")).toEqual({
      kind: "store",
      floorCents: 50000,
      inUseCents: 50000,
    });
    expect(floorRequestFor("preset_1000", "")).toEqual({
      kind: "store",
      floorCents: 100000,
      inUseCents: 100000,
    });
    expect(floorRequestFor("custom", "750")).toEqual({
      kind: "store",
      floorCents: 75000,
      inUseCents: 75000,
    });
    expect(floorRequestFor("custom", "1234.56")).toEqual({
      kind: "store",
      floorCents: 123456,
      inUseCents: 123456,
    });
    expect(floorRequestFor("custom", "1.234")).toEqual({
      kind: "refuse",
      message: SAFETY_FLOOR_UI.invalidAmount,
    });
    expect(floorRequestFor("custom", "")).toEqual({
      kind: "refuse",
      message: SAFETY_FLOOR_UI.invalidAmount,
    });
    expect(floorRequestFor("custom", "10000000.01")).toEqual({
      kind: "refuse",
      message: SAFETY_FLOOR_UI.tooLarge,
    });
  });

  it("C6 saves with one PUT of floorCents under the session's token, and reports only a 2xx as saved", async () => {
    const calls: Array<{ path: string; init: Record<string, unknown> }> = [];
    const answering =
      (status: number, json: unknown): HouseholdHttp =>
      async (path, init) => {
        calls.push({ path, init: init as unknown as Record<string, unknown> });
        return { status, json };
      };

    expect(await saveSafetyFloor(session("token-1"), answering(200, { ok: true }), 50000)).toBe("saved");
    expect(await saveSafetyFloor(session("token-1"), answering(200, { ok: true }), null)).toBe("saved");
    expect(calls.map((c) => c.path)).toEqual([SAFETY_FLOOR_PATH, SAFETY_FLOOR_PATH]);
    expect(SAFETY_FLOOR_PATH).toBe("/api/finance/safety-floor");
    for (const call of calls) {
      expect(call.init.method).toBe("PUT");
      expect(call.init.accessToken).toBe("token-1");
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(calls[0].init.body).toEqual({ floorCents: 50000 });
    expect(calls[1].init.body).toEqual({ floorCents: null });

    // A 4xx is a refusal: the request was turned away before any write, so
    // the floor is unchanged.
    for (const [status, json] of [
      [400, { error: "SERVER-WORDS", code: "FLOOR_INVALID_REQUEST" }],
      [401, { error: "Unauthorized" }],
      [413, { error: "SERVER-WORDS", code: "REQUEST_TOO_LARGE" }],
      [499, {}],
    ] as Array<[number, unknown]>) {
      expect(await saveSafetyFloor(session("token-1"), answering(status, json), 50000), String(status)).toBe(
        "refused"
      );
    }
    // A 5xx can follow a write that was made, so what happened to the floor
    // is not known, whatever the body says and whether or not it is JSON.
    for (const [status, json] of [
      [500, { error: "SERVER-WORDS", code: "SERVER_ERROR" }],
      [502, "<html><body>Bad Gateway</body></html>"],
      [503, { error: "SERVER-WORDS", code: "AUTH_UNAVAILABLE" }],
    ] as Array<[number, unknown]>) {
      expect(await saveSafetyFloor(session("token-1"), answering(status, json), 50000), String(status)).toBe(
        "unknown"
      );
    }
    // No answer was read: what happened to the floor is not known.
    expect(await saveSafetyFloor(session("token-1"), async () => null, 50000)).toBe("unknown");
    expect(
      await saveSafetyFloor(
        session("token-1"),
        async () => {
          throw new Error("network");
        },
        50000
      )
    ).toBe("unknown");
    expect(
      await saveSafetyFloor(
        async () => {
          throw new Error("session read failed");
        },
        answering(200, { ok: true }),
        50000
      )
    ).toBe("unknown");

    // With no session nothing is sent.
    const before = calls.length;
    expect(await saveSafetyFloor(session(null), answering(200, { ok: true }), 50000)).toBe("unknown");
    expect(calls.length).toBe(before);

    expect(SAFETY_FLOOR_SAVE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(SAFETY_FLOOR_SAVE_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it("C7 a request cut off at its time limit is an unknown outcome, not a refusal", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const hanging: HouseholdHttp = (_path, init) =>
        new Promise((resolve) => {
          // The browser's fetch rejects on abort, which the transport answers as null.
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            resolve(null);
          });
        });
      const pending = saveSafetyFloor(session("token-1"), hanging, 50000);
      // Let the session read settle, so the request and its limit have started.
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(SAFETY_FLOOR_SAVE_TIMEOUT_MS - 1);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted).toBe(true);
      expect(await pending).toBe("unknown");
    } finally {
      vi.useRealTimers();
    }
  });

  it("C8 what follows a save: read again after a save or an unknown outcome, never after a refusal", () => {
    expect(afterFloorSave("saved")).toEqual({ refetch: true, notice: null });
    expect(afterFloorSave("unknown")).toEqual({ refetch: true, notice: SAFETY_FLOOR_UI.unconfirmed });
    expect(afterFloorSave("refused")).toEqual({ refetch: false, notice: SAFETY_FLOOR_UI.saveFailed });

    // Once the figures were read again.
    expect(afterFloorRefetch("saved", true)).toBeNull();
    expect(afterFloorRefetch("saved", false)).toBe(SAFETY_FLOOR_UI.savedNotUpdated);
    // An unknown outcome keeps its sentence whatever the read did: the screen
    // never learned how the save itself ended.
    expect(afterFloorRefetch("unknown", true)).toBe(SAFETY_FLOOR_UI.unconfirmed);
    expect(afterFloorRefetch("unknown", false)).toBe(SAFETY_FLOOR_UI.unconfirmed);
    expect(afterFloorRefetch("refused", true)).toBe(SAFETY_FLOOR_UI.saveFailed);

    // The three sentences are three different things to be told.
    expect(SAFETY_FLOOR_UI.saveFailed).toBe("We couldn't save that just now. Please try again.");
    expect(SAFETY_FLOOR_UI.unconfirmed).toBe("We couldn't confirm that was saved.");
    expect(SAFETY_FLOOR_UI.savedNotUpdated).toBe("Saved. We couldn't update the figures just now.");
    // A save that is not known to have failed is never told as a failure.
    expect(afterFloorSave("unknown").notice).not.toBe(SAFETY_FLOOR_UI.saveFailed);
    expect(afterFloorRefetch("saved", false)).not.toBe(SAFETY_FLOOR_UI.saveFailed);
  });
});
