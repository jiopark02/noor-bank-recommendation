import { describe, expect, it } from "vitest";
import * as depositAccounts from "../depositAccounts";
import * as residence from "../residence";
import {
  RESIDENCE_STATE_PATTERN,
  SUPPORTED_RESIDENCE_STATES,
} from "../depositAccounts";
import { US_STATES, isUsStateCode, parseResidenceBody } from "../residence";

/**
 * The application's list of residence states, executed.
 *
 * Mutations and the test each one turns red:
 *   B1  a territory or another code added to the list, a state or the
 *       District of Columbia left out, or a code listed twice
 *   B2  a served state that is not in the list
 *   B3  isUsStateCode answering by form, or by any case or spacing
 *   B4  depositAccounts.ts defining its own stored-form check instead of
 *       passing on residence.ts's
 */

const EXPECTED = [
  "AK", "AL", "AR", "AZ", "CA", "CO", "CT", "DC", "DE", "FL", "GA", "HI", "IA", "ID", "IL", "IN",
  "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE", "NH", "NJ",
  "NM", "NV", "NY", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VA", "VT", "WA",
  "WI", "WV", "WY",
];

describe("US_STATES", () => {
  it("B1 is the fifty states and the District of Columbia, each once, each of the stored form", () => {
    const codes = US_STATES.map((s) => s.code);
    expect(codes.slice().sort()).toEqual(EXPECTED);
    expect(new Set(codes).size).toBe(codes.length);
    for (const s of US_STATES) {
      expect(s.code).toMatch(RESIDENCE_STATE_PATTERN);
      expect(s.name.trim().length, s.code).toBeGreaterThan(0);
    }
    expect(new Set(US_STATES.map((s) => s.name)).size).toBe(US_STATES.length);
    for (const territory of ["PR", "GU", "VI", "AS", "MP", "UM"]) {
      expect(codes, territory).not.toContain(territory);
    }
  });

  it("B2 every state the deposit account evaluation serves is in the list", () => {
    for (const code of SUPPORTED_RESIDENCE_STATES) expect(isUsStateCode(code), code).toBe(true);
  });

  it("B3 a code counts only exactly as listed", () => {
    for (const code of EXPECTED) expect(isUsStateCode(code), code).toBe(true);
    for (const value of ["ca", "Ca", " CA", "CA ", "XX", "PR", "California", "", undefined, 6, ["CA"]]) {
      expect(isUsStateCode(value), JSON.stringify(value)).toBe(false);
      expect(parseResidenceBody({ state: value }), JSON.stringify(value)).toBeNull();
    }
    expect(parseResidenceBody({ state: null })).toEqual({ state: null });
    expect(parseResidenceBody({ state: "CA" })).toEqual({ state: "CA" });
  });
});

describe("the stored form has one definition", () => {
  it("B4 depositAccounts.ts passes on residence.ts's pattern and check, the same objects", () => {
    expect(depositAccounts.RESIDENCE_STATE_PATTERN).toBe(residence.RESIDENCE_STATE_PATTERN);
    expect(depositAccounts.isResidenceState).toBe(residence.isResidenceState);
  });
});
