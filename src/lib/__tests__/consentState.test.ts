import { describe, it, expect } from "vitest";
import {
  consentRowsReader,
  decideConsent,
  readConsent,
  type ConsentRowsQuery,
} from "@/lib/consentState";
import { CONSENT_ITEMS, LEGAL_VERSIONS } from "@/lib/legalVersions";

/**
 * The one decision every reader of public.user_consents takes, executed.
 *
 * Mutations and the test each one turns red:
 *   M3  decideConsent asking for some item instead of every item     -> T3
 *   M4  a failed, thrown, timed-out or odd-shaped read made "current" -> T4
 *       (or "missing")
 *   M26 a stored row's version name compared as well as its hash     -> T26
 */

const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";

function currentRow(item: (typeof CONSENT_ITEMS)[number]) {
  return {
    item,
    version_name: LEGAL_VERSIONS[item].name,
    content_sha256: LEGAL_VERSIONS[item].sha256,
  };
}

const ALL_CURRENT = CONSENT_ITEMS.map(currentRow);

describe("decideConsent", () => {
  it("T3 is current only when every item has a row at its current version", () => {
    expect(CONSENT_ITEMS.length).toBeGreaterThan(1);
    expect(decideConsent(ALL_CURRENT)).toBe("current");
    expect(decideConsent([])).toBe("missing");
    for (const item of CONSENT_ITEMS) {
      // Every item but this one.
      expect(decideConsent(ALL_CURRENT.filter((row) => row.item !== item)), item).toBe("missing");
      // This one at another hash. (Another name with the same hash is T26.)
      const others = ALL_CURRENT.filter((row) => row.item !== item);
      expect(
        decideConsent(others.concat([{ ...currentRow(item), content_sha256: "0".repeat(64) }])),
        `${item} hash`
      ).toBe("missing");
    }
    // Extra rows for older versions do not matter.
    expect(
      decideConsent(ALL_CURRENT.concat([{ item: "terms", version_name: "older", content_sha256: "1".repeat(64) }]))
    ).toBe("current");
    // Rows that are not objects are ignored, not trusted.
    expect(decideConsent([null, "terms", 1] as unknown[])).toBe("missing");
  });

  it("T26 a row counts by its item and text: another name with the current hash is current", async () => {
    // The table's key holds no name, so a row stored under an earlier name for
    // the same text is never replaced; it must still count.
    for (const item of CONSENT_ITEMS) {
      const others = ALL_CURRENT.filter((row) => row.item !== item);
      const renamed = others.concat([{ ...currentRow(item), version_name: "earlier-name" }]);
      expect(decideConsent(renamed), `${item} name`).toBe("current");
      expect(await readConsent(async () => ({ data: renamed, error: null }), USER_ID), item).toBe(
        "current"
      );
    }
    const allRenamed = ALL_CURRENT.map((row) => ({ ...row, version_name: "earlier-name" }));
    expect(decideConsent(allRenamed)).toBe("current");
    // The hash still decides: a row with the current name and another hash is not.
    const wrongHash = ALL_CURRENT.map((row) => ({ ...row, content_sha256: "2".repeat(64) }));
    expect(decideConsent(wrongHash)).toBe("missing");
  });
});

describe("readConsent", () => {
  const answering = (data: unknown, error: unknown = null): ConsentRowsQuery =>
    async () => ({ data, error });

  it("reads the rows of the given user and decides on them", async () => {
    const seen: string[] = [];
    const query: ConsentRowsQuery = async (id) => {
      seen.push(id);
      return { data: ALL_CURRENT, error: null };
    };
    expect(await readConsent(query, USER_ID)).toBe("current");
    expect(await readConsent(answering([]), USER_ID)).toBe("missing");
    expect(seen).toEqual([USER_ID]);
  });

  it("T4 a read that fails, throws, times out or answers no array is unavailable", async () => {
    expect(await readConsent(answering(ALL_CURRENT, { code: "42P01" }), USER_ID)).toBe("unavailable");
    expect(await readConsent(answering(null, { code: "PGRST301" }), USER_ID)).toBe("unavailable");
    expect(
      await readConsent(async () => {
        throw new Error("network");
      }, USER_ID)
    ).toBe("unavailable");
    expect(
      await readConsent(() => {
        throw new Error("sync throw");
      }, USER_ID)
    ).toBe("unavailable");
    expect(await readConsent(() => new Promise(() => {}), USER_ID, 20)).toBe("unavailable");
    expect(await readConsent(answering(null), USER_ID)).toBe("unavailable");
    expect(await readConsent(answering({ item: "terms" }), USER_ID)).toBe("unavailable");
  });
});

describe("consentRowsReader", () => {
  it("selects the three columns of user_consents for exactly that user", async () => {
    const calls: unknown[] = [];
    const client = {
      from: (table: string) => {
        calls.push(["from", table]);
        return {
          select: (columns: string) => {
            calls.push(["select", columns]);
            return {
              eq: async (column: string, value: string) => {
                calls.push(["eq", column, value]);
                return { data: [], error: null };
              },
            };
          },
        };
      },
    };
    await consentRowsReader(client as never)(USER_ID);
    expect(calls).toEqual([
      ["from", "user_consents"],
      ["select", "item, version_name, content_sha256"],
      ["eq", "user_id", USER_ID],
    ]);
  });
});
