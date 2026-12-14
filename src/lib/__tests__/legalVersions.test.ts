import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  CONSENT_ITEMS,
  LEGAL_DOCUMENT_BY_ITEM,
  LEGAL_VERSIONS,
  canonicalLegalText,
  type ConsentItem,
} from "@/lib/legalVersions";

/**
 * The version constants in legalVersions.ts follow the document text.
 *
 * T1 computes the sha256 of each document's canonical text and compares it
 * with the constant, so a text change that leaves the version unchanged fails
 * here. T2 holds every version ever released, by item, in the order released:
 * the current version must be the last entry, and no name or hash may repeat
 * within an item. A released entry is never edited or removed, so giving an
 * old name a new hash fails too.
 *
 * What these cannot catch: the text, the constant and this list all replaced
 * in one change under a new name with the old entry rewritten. Only review and
 * the history show that.
 *
 * Mutations and the test each one turns red:
 *   M1  one word changed in a document body, constants unchanged -> T1
 *   M2  a version's hash replaced while its name stays the same  -> T2
 */

const RELEASED_VERSIONS: Record<ConsentItem, Array<{ name: string; sha256: string }>> = {
  terms: [
    {
      name: "2026-01",
      sha256: "36e41e51068c19f9b0847f6cf46c0f309be38b2c07b0b56b4f3a12392f3faf9f",
    },
  ],
  privacy: [
    {
      name: "2026-01",
      sha256: "0bffebb6f09781f721b46723cb4832c5b3e51264eea7739e5805e75ddf8ca672",
    },
  ],
};

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("legal document versions", () => {
  it.each(CONSENT_ITEMS.slice())("T1 %s: the version's hash is the hash of the text", (item) => {
    const text = canonicalLegalText(LEGAL_DOCUMENT_BY_ITEM[item]);
    expect(text.length).toBeGreaterThan(0);
    expect(
      LEGAL_VERSIONS[item].sha256,
      `${item}: the text changed. Give it a new version name and this hash in legalVersions.ts, and add that version to RELEASED_VERSIONS here.`
    ).toBe(sha256(text));
  });

  it.each(CONSENT_ITEMS.slice())(
    "T2 %s: the current version is the last released one, and names and hashes are unique",
    (item) => {
      const released = RELEASED_VERSIONS[item];
      expect(released.length).toBeGreaterThan(0);
      expect(released[released.length - 1]).toEqual(LEGAL_VERSIONS[item]);
      const names = released.map((v) => v.name);
      const hashes = released.map((v) => v.sha256);
      expect(new Set(names).size).toBe(names.length);
      expect(new Set(hashes).size).toBe(hashes.length);
      for (const v of released) {
        expect(v.name.length).toBeGreaterThan(0);
        expect(v.name.length).toBeLessThanOrEqual(64);
        expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  );

  it("every item has a document and a version, and the item names fit the table's check", () => {
    expect(Object.keys(LEGAL_VERSIONS).sort()).toEqual(CONSENT_ITEMS.slice().sort());
    expect(Object.keys(LEGAL_DOCUMENT_BY_ITEM).sort()).toEqual(CONSENT_ITEMS.slice().sort());
    for (const item of CONSENT_ITEMS) {
      expect(item).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
    }
  });
});
