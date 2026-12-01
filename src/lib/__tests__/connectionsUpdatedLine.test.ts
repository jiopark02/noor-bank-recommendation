import { describe, it, expect } from "vitest";
import {
  UPDATE_TIME_UNKNOWN,
  connectionsUpdatedLine,
  formatInstantDay,
  instantMillis,
  type ScreenSummaryResponse,
} from "../bankSummaryView";

/**
 * The one line saying how fresh the figures are, from each bank's last
 * update in the summary. Every test is named after the property it holds;
 * the mutation that breaks it is written next to it.
 */

type Connection = ScreenSummaryResponse["connections"][number];

function bank(
  name: string | null,
  lastSuccessfulUpdate: string | null,
  status: Connection["status"] = "ok"
): Connection {
  return { itemId: `item-${name ?? "unnamed"}`, institutionName: name, status, lastSuccessfulUpdate };
}

describe("connectionsUpdatedLine", () => {
  // T5 — mutation: the newest update chosen instead of the oldest.
  it("names the bank with the oldest update, whatever the order", () => {
    const chase = bank("Chase", "2026-11-24T15:00:00Z");
    const amex = bank("Amex", "2026-11-27T15:00:00Z");
    expect(connectionsUpdatedLine([chase, amex], "UTC")).toBe("Chase updated Nov 24");
    expect(connectionsUpdatedLine([amex, chase], "UTC")).toBe("Chase updated Nov 24");
  });

  it("says only the day when every bank updated on the same day", () => {
    const line = connectionsUpdatedLine(
      [bank("Chase", "2026-11-27T01:00:00Z"), bank("Amex", "2026-11-27T22:00:00Z")],
      "UTC"
    );
    expect(line).toBe("Updated Nov 27");
  });

  it("names a bank with no name as Your bank, and the first of two equal oldest", () => {
    expect(
      connectionsUpdatedLine(
        [bank(null, "2026-11-24T15:00:00Z"), bank("Amex", "2026-11-27T15:00:00Z")],
        "UTC"
      )
    ).toBe("Your bank updated Nov 24");
    expect(
      connectionsUpdatedLine(
        [
          bank("Chase", "2026-11-24T15:00:00Z"),
          bank("Citi", "2026-11-24T15:00:00Z"),
          bank("Amex", "2026-11-27T15:00:00Z"),
        ],
        "UTC"
      )
    ).toBe("Chase updated Nov 24");
  });

  // T6 — mutation: the time zone ignored (the UTC calendar always used).
  it("reads the day on the calendar of the zone the request carried", () => {
    const late = [bank("Chase", "2026-11-27T02:30:00Z")];
    expect(connectionsUpdatedLine(late, "America/Los_Angeles")).toBe("Updated Nov 26");
    expect(connectionsUpdatedLine(late, "Asia/Seoul")).toBe("Updated Nov 27");
    expect(connectionsUpdatedLine(late, "UTC")).toBe("Updated Nov 27");
  });

  it("decides 'the same day' on that calendar too", () => {
    // 23:00 and 07:00 UTC on two UTC days are one day in Los Angeles.
    const banks = [bank("Chase", "2026-11-26T23:00:00Z"), bank("Amex", "2026-11-27T07:00:00Z")];
    expect(connectionsUpdatedLine(banks, "America/Los_Angeles")).toBe("Updated Nov 26");
    expect(connectionsUpdatedLine(banks, "UTC")).toBe("Chase updated Nov 26");
  });

  it("falls back to the UTC calendar for no zone, or one the browser does not know", () => {
    const late = [bank("Chase", "2026-11-27T02:30:00Z")];
    expect(connectionsUpdatedLine(late, null)).toBe("Updated Nov 27");
    expect(connectionsUpdatedLine(late, "Not/AZone")).toBe("Updated Nov 27");
  });

  // T7 — mutation: the date part of the string read as written, the zone dropped.
  it("reads Z and an offset that name the same moment as the same moment", () => {
    const banks = [
      bank("Chase", "2026-11-26T18:30:00-08:00"),
      bank("Amex", "2026-11-27T02:30:00Z"),
    ];
    expect(connectionsUpdatedLine(banks, "America/Los_Angeles")).toBe("Updated Nov 26");
    expect(connectionsUpdatedLine(banks, "UTC")).toBe("Updated Nov 27");
    // An offset ahead of UTC that puts the moment on the day before in UTC.
    expect(connectionsUpdatedLine([bank("Chase", "2026-11-27T05:00:00+09:00")], "UTC")).toBe(
      "Updated Nov 26"
    );
  });

  // T8 — mutation: a bank read with no update skipped.
  it("says the update is not known when a bank that was read sent none", () => {
    expect(
      connectionsUpdatedLine([bank("Chase", "2026-11-27T15:00:00Z"), bank("Amex", null)], "UTC")
    ).toBe(UPDATE_TIME_UNKNOWN);
    // F2 — mutation: the sentence names a cause again (the bank's).
    expect(UPDATE_TIME_UNKNOWN).toBe("We don't have an update time for every bank.");
    expect(UPDATE_TIME_UNKNOWN).not.toMatch(/sent|haven't/);
    // A value that is not an instant is no better than none.
    expect(connectionsUpdatedLine([bank("Chase", "Nov 27")], "UTC")).toBe(UPDATE_TIME_UNKNOWN);
  });

  it("does not count banks that were not read", () => {
    expect(
      connectionsUpdatedLine(
        [bank("Chase", "2026-11-27T15:00:00Z"), bank("Amex", null, "login_required")],
        "UTC"
      )
    ).toBe("Updated Nov 27");
    expect(
      connectionsUpdatedLine(
        [bank("Chase", "2026-11-27T15:00:00Z"), bank("Amex", "2026-11-20T15:00:00Z", "failed")],
        "UTC"
      )
    ).toBe("Updated Nov 27");
  });

  it("has no line when no bank was read", () => {
    expect(connectionsUpdatedLine([], "UTC")).toBeNull();
    expect(connectionsUpdatedLine([bank("Chase", null, "failed")], "UTC")).toBeNull();
  });
});

describe("instantMillis and formatInstantDay", () => {
  it("reads the engine's instants, fractions of any length included", () => {
    const base = Date.UTC(2026, 10, 27, 2, 30, 0);
    expect(instantMillis("2026-11-27T02:30:00Z")).toBe(base);
    expect(instantMillis("2026-11-27T02:30:00.5Z")).toBe(base + 500);
    expect(instantMillis("2026-11-27T02:30:00.123456Z")).toBe(base + 123);
    expect(instantMillis("2026-11-26T18:30:00-08:00")).toBe(base);
    expect(instantMillis("2026-11-27T08:00:00+05:30")).toBe(base);
  });

  it("refuses anything that is not such an instant", () => {
    for (const value of [
      "",
      "2026-11-27",
      "2026-11-27T02:30Z",
      "2026-11-27T02:30:00",
      "2026-11-27 02:30:00Z",
      "2026-02-30T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-11-27T24:00:00Z",
      "2026-11-27T02:60:00Z",
      "2026-11-27T02:30:00+24:00",
      "0099-11-27T02:30:00Z",
    ]) {
      expect(instantMillis(value), value).toBeNull();
    }
  });

  it("formats the day as Mon D, and nothing for a value that is not an instant", () => {
    expect(formatInstantDay("2026-11-03T12:00:00Z", "UTC")).toBe("Nov 3");
    expect(formatInstantDay("2026-11-27T02:30:00Z", "America/Los_Angeles")).toBe("Nov 26");
    expect(formatInstantDay("not a date", "UTC")).toBeNull();
  });
});
