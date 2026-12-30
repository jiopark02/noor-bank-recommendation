import { describe, expect, it } from "vitest";
import { settleFirstUsedDate, type FirstUseRow, type FirstUseStore } from "../firstUse";
import { makeFirstUseStore } from "../firstUseStore";
import { instantInZone } from "../plaidEngineAdapter";

/**
 * Settling the date of the first use.
 *
 * Mutations and the test each one turns red:
 *   F1  the date taken in UTC instead of the user's zone
 *   F2  a date stored when the request named no usable zone
 *   F3  a stored date written again
 *   F4  a user without a record not told apart from a settled one
 *   F5  a date the table refuses sent to it, or an error thrown
 *   F6  anything of an error but its code returned; a read not filtered
 *   F7  a date one day before, or one day after, the UTC date refused
 */

const MOMENT = "2027-01-02T03:04:05.123456+00:00";

function dateIn(zone: string) {
  return (moment: string) => instantInZone(moment, zone)?.slice(0, 10) ?? null;
}

function store(row: FirstUseRow | null, word: "fixed" | "already_fixed" | "missing" = "fixed") {
  const written: Array<[string, string]> = [];
  const fake: FirstUseStore = {
    read: async () => ({ ok: true, row }),
    fixDate: async (userId, date) => {
      written.push([userId, date]);
      return { ok: true, word };
    },
  };
  return { fake, written };
}

const OPEN: FirstUseRow = { firstUsedAt: MOMENT, firstUsedDate: null };

describe("settling the first-use date", () => {
  it("F1 stores the calendar date of the moment in the user's zone", async () => {
    for (const [zone, date] of [
      ["America/Los_Angeles", "2027-01-01"],
      ["UTC", "2027-01-02"],
      ["Pacific/Kiritimati", "2027-01-02"],
    ]) {
      const { fake, written } = store(OPEN);
      expect(await settleFirstUsedDate("user-a", fake, dateIn(zone))).toEqual({ kind: "settled" });
      expect(written, zone).toEqual([["user-a", date]]);
    }
  });

  it("F2 stores nothing without a zone", async () => {
    const { fake, written } = store(OPEN);
    expect(await settleFirstUsedDate("user-a", fake, null)).toEqual({ kind: "no_zone" });
    expect(written).toEqual([]);
  });

  it("F3 leaves a stored date alone", async () => {
    const { fake, written } = store({ ...OPEN, firstUsedDate: "2027-01-02" });
    expect(await settleFirstUsedDate("user-a", fake, dateIn("America/Los_Angeles"))).toEqual({
      kind: "settled",
    });
    expect(written).toEqual([]);
    // Another request settled it in between.
    expect(
      await settleFirstUsedDate("user-a", store(OPEN, "already_fixed").fake, dateIn("UTC"))
    ).toEqual({ kind: "settled" });
  });

  it("F4 says when the user has no record, with or without a zone", async () => {
    expect(await settleFirstUsedDate("user-a", store(null).fake, null)).toEqual({ kind: "missing" });
    expect(
      await settleFirstUsedDate("user-a", store(OPEN, "missing").fake, dateIn("UTC"))
    ).toEqual({ kind: "missing" });
  });

  it("F5 never sends a date the table refuses, and never throws", async () => {
    for (const dateOf of [() => null, () => "2027-01-04", () => "2026-12-31", () => "not a date"]) {
      const { fake, written } = store(OPEN);
      expect(await settleFirstUsedDate("user-a", fake, dateOf)).toEqual({
        kind: "failed",
        code: "bad_date",
      });
      expect(written).toEqual([]);
    }
    const throwing = {
      read: async () => {
        throw new Error("x");
      },
    } as unknown as FirstUseStore;
    expect(await settleFirstUsedDate("user-a", throwing, null)).toEqual({
      kind: "failed",
      code: "throw",
    });
  });

  it("F6 the store filters by the user, passes the time limit on, and answers a code only", async () => {
    const signal = new AbortController().signal;
    const seen: unknown[] = [];
    let answer: unknown;
    const limited = {
      abortSignal: async (given: AbortSignal) => {
        seen.push(given === signal);
        return answer;
      },
    };
    const client = {
      from: (table: string) => ({
        select: () => ({
          eq: (column: string, value: unknown) => {
            seen.push(table, column, value);
            return limited;
          },
        }),
      }),
      rpc: (fn: string, args: unknown) => {
        seen.push(fn, args);
        return limited;
      },
    } as any;
    const real = makeFirstUseStore(client, signal);

    answer = { data: [{ first_used_at: MOMENT, first_used_date: null }], error: null };
    expect(await real.read("user-a")).toEqual({ ok: true, row: OPEN });
    answer = { data: "fixed", error: null };
    expect(await real.fixDate("user-a", "2027-01-01")).toEqual({ ok: true, word: "fixed" });
    expect(seen).toEqual([
      "user_first_use",
      "user_id",
      "user-a",
      true,
      "user_first_use_fix_date",
      { p_user_id: "user-a", p_date: "2027-01-01" },
      true,
    ]);

    answer = {
      data: null,
      error: { code: "23514", message: "SECRET", details: `(user-a, ${MOMENT})`, hint: "SECRET" },
    };
    expect(await real.read("user-a")).toEqual({ ok: false, code: "23514" });
    expect(await real.fixDate("user-a", "2027-01-01")).toEqual({ ok: false, code: "23514" });
  });

  it("F7 stores a date one day before and one day after the UTC date", async () => {
    // At this moment three calendar dates are in use on earth.
    const row = { firstUsedAt: "2027-01-02T10:30:00+00:00", firstUsedDate: null };
    for (const [zone, date] of [
      ["Pacific/Pago_Pago", "2027-01-01"],
      ["UTC", "2027-01-02"],
      ["Pacific/Kiritimati", "2027-01-03"],
    ]) {
      const { fake, written } = store(row);
      expect(await settleFirstUsedDate("user-a", fake, dateIn(zone)), zone).toEqual({
        kind: "settled",
      });
      expect(written, zone).toEqual([["user-a", date]]);
    }
  });
});
