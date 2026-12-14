import { describe, it, expect } from "vitest";
import {
  EngineSettingUnusable,
  engineProfileOf,
  resolveToday,
  type UserToday,
} from "../plaidEngineAdapter";
import { CUSHION_FLOOR_MAX_CENTS, type EngineSetting } from "../engineSettings";

/**
 * The profile the engine is given, built from what the user stored
 * (engineProfileOf), executed.
 *
 * Mutations and the test each one turns red:
 *   an unset floor given as a key with no value                    -> P1
 *   the date the floor was set taken in UTC whatever the request's
 *   calendar, or in the zone whatever the request's calendar       -> P2
 *   a date later than today handed over as it is                   -> P3
 *   the stored value changed, or its source given as "default"     -> P2
 *   a floor outside the table's range, or a timestamp that is not
 *   one, read as "nothing stored" or handed over                   -> P4
 */

const UTC_TODAY: UserToday = { today: "2026-12-06", dateBasis: "utc", timeZone: null };
const LA_TODAY: UserToday = {
  today: "2026-12-05",
  dateBasis: "user_time_zone",
  timeZone: "America/Los_Angeles",
};

function stored(updatedAt: string, cents = 50000): EngineSetting {
  return { kind: "user", cushionFloorCents: cents, updatedAt };
}

describe("the engine profile built from a stored setting", () => {
  it("P1 nothing stored gives a profile with no cushion key", () => {
    const profile = engineProfileOf({ kind: "default" }, UTC_TODAY);
    expect(profile).toEqual({});
    expect("cushionFloorCents" in profile).toBe(false);
    expect(Object.keys(profile)).toEqual([]);
  });

  it("P2 a stored floor is the user's, dated on the request's calendar", () => {
    // 02:00 UTC on the 6th is still the 5th in Los Angeles.
    const at = "2026-12-06T02:00:00+00:00";
    expect(engineProfileOf(stored(at), UTC_TODAY)).toEqual({
      cushionFloorCents: { value: 50000, source: "user", asOf: "2026-12-06" },
    });
    expect(engineProfileOf(stored(at), LA_TODAY)).toEqual({
      cushionFloorCents: { value: 50000, source: "user", asOf: "2026-12-05" },
    });
    // The fraction and offset the database writes are read as they are.
    expect(engineProfileOf(stored("2026-11-30T23:59:59.987654+00:00"), UTC_TODAY)).toEqual({
      cushionFloorCents: { value: 50000, source: "user", asOf: "2026-11-30" },
    });
    // The zone resolveToday returns is the zone the date is taken in.
    const now = new Date("2026-12-06T02:30:00Z");
    const today = resolveToday("America/Los_Angeles", now);
    expect(today.today).toBe("2026-12-05");
    expect(engineProfileOf(stored(at), today).cushionFloorCents?.asOf).toBe("2026-12-05");
    // The limits of the range are handed over unchanged.
    expect(engineProfileOf(stored(at, 0), UTC_TODAY).cushionFloorCents?.value).toBe(0);
    expect(engineProfileOf(stored(at, CUSHION_FLOOR_MAX_CENTS), UTC_TODAY).cushionFloorCents?.value).toBe(
      CUSHION_FLOOR_MAX_CENTS
    );
  });

  it("P3 a date later than today is given as today, and an earlier one is kept", () => {
    // Set at 00:30 UTC on the 7th, while the request's UTC date is the 6th.
    expect(engineProfileOf(stored("2026-12-07T00:30:00+00:00"), UTC_TODAY).cushionFloorCents?.asOf).toBe(
      "2026-12-06"
    );
    // Set on the 6th in UTC, which is the 6th in Los Angeles too by 20:00 UTC,
    // while the request's date there is still the 5th.
    expect(engineProfileOf(stored("2026-12-06T20:00:00+00:00"), LA_TODAY).cushionFloorCents?.asOf).toBe(
      "2026-12-05"
    );
    expect(engineProfileOf(stored("2026-12-01T12:00:00+00:00"), UTC_TODAY).cushionFloorCents?.asOf).toBe(
      "2026-12-01"
    );
    expect(engineProfileOf(stored("2026-12-06T12:00:00+00:00"), UTC_TODAY).cushionFloorCents?.asOf).toBe(
      "2026-12-06"
    );
  });

  it("a past date that differs between the two calendars is taken on the request's own", () => {
    // Set at 02:00 UTC on the 11th: the 10th in Los Angeles, the 11th in UTC.
    // Both dates are before either request's today, so neither is limited to it.
    const at = "2026-11-11T02:00:00+00:00";
    // 05:00 UTC on the 12th is the 11th in Los Angeles.
    const now = new Date("2026-11-12T05:00:00Z");
    const zoned = resolveToday("America/Los_Angeles", now);
    expect(zoned.today).toBe("2026-11-11");
    expect(engineProfileOf(stored(at), zoned).cushionFloorCents?.asOf).toBe("2026-11-10");
    const utc: UserToday = { today: "2026-11-12", dateBasis: "utc", timeZone: null };
    expect(engineProfileOf(stored(at), utc).cushionFloorCents?.asOf).toBe("2026-11-11");
  });

  it("P4 a stored value that cannot be used is refused, never read as nothing stored", () => {
    const at = "2026-12-06T02:00:00+00:00";
    const refusedWith = (setting: EngineSetting): string => {
      try {
        engineProfileOf(setting, UTC_TODAY);
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(EngineSettingUnusable);
        return (error as EngineSettingUnusable).code;
      }
      return "not refused";
    };
    expect(refusedWith(stored(at, -1))).toBe("floor_value");
    expect(refusedWith(stored(at, 1.5))).toBe("floor_value");
    expect(refusedWith(stored(at, CUSHION_FLOOR_MAX_CENTS + 1))).toBe("floor_value");
    expect(refusedWith(stored(at, Number.NaN))).toBe("floor_value");
    expect(refusedWith(stored("not a time"))).toBe("updated_at");
    expect(refusedWith(stored(""))).toBe("updated_at");
    expect(refusedWith({ kind: "user", cushionFloorCents: 50000, updatedAt: null as never })).toBe(
      "updated_at"
    );
  });
});
