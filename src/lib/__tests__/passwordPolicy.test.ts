import { describe, it, expect } from "vitest";
import {
  checkPasswordForServer,
  PASSWORD_MAX_BYTES,
  utf8ByteLength,
} from "../passwordPolicy";
import { validatePassword } from "../validation";

/**
 * checkPasswordForServer, executed.
 *
 * Mutations and the test each one turns red:
 *   the typeof check removed                -> PP1
 *   the byte ceiling removed                -> PP2
 *   the ceiling counted in characters       -> PP3
 *   one character rule dropped              -> PP4
 *   the rule drifting from validatePassword -> PP5
 */

const GOOD = "Abcdef1!";

describe("checkPasswordForServer", () => {
  it("PP0 a password meeting every rule passes and is returned unchanged", () => {
    expect(checkPasswordForServer(GOOD)).toEqual({ ok: true, password: GOOD });
  });

  it.each([undefined, null, 12345678, {}, ["Abcdef1!"], true])(
    "PP1 a value that is not a string (%j) is refused",
    (value) => {
      expect(checkPasswordForServer(value)).toEqual({ ok: false, reason: "not_string" });
    }
  );

  it("PP2 a password over the byte ceiling is refused, one at it passes", () => {
    const atLimit = GOOD + "a".repeat(PASSWORD_MAX_BYTES - GOOD.length);
    expect(utf8ByteLength(atLimit)).toBe(72);
    expect(checkPasswordForServer(atLimit).ok).toBe(true);
    expect(checkPasswordForServer(atLimit + "a")).toEqual({ ok: false, reason: "too_long" });
  });

  it("PP3 the ceiling counts UTF-8 bytes, not characters", () => {
    // "é" is two bytes. 8 + 32 * 2 = 72 bytes in 40 characters passes;
    // one more "é" is 74 bytes in 41 characters and is refused.
    const at72 = GOOD + "é".repeat(32);
    expect(at72.length).toBe(40);
    expect(utf8ByteLength(at72)).toBe(72);
    expect(checkPasswordForServer(at72).ok).toBe(true);
    const over = at72 + "é";
    expect(over.length).toBeLessThan(PASSWORD_MAX_BYTES);
    expect(checkPasswordForServer(over)).toEqual({ ok: false, reason: "too_long" });
  });

  it.each([
    ["Abcde1!", "seven characters"],
    ["abcdef1!", "no uppercase"],
    ["ABCDEF1!", "no lowercase"],
    ["Abcdefg!", "no digit"],
    ["Abcdefg1", "no symbol"],
  ])("PP4 %s (%s) is refused by the character rules", (password) => {
    expect(checkPasswordForServer(password)).toEqual({ ok: false, reason: "policy" });
  });

  it("PP5 within the ceiling, the rule is exactly validatePassword's", () => {
    const samples = [GOOD, "Abcde1!", "abcdef1!", "Pässwörd1!", "Zz9~zzzz", "        Aa1!"];
    for (const sample of samples) {
      expect(checkPasswordForServer(sample).ok).toBe(validatePassword(sample).isValid);
    }
  });
});
