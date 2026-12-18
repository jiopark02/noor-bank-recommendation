import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  checkPasswordForServer,
  passwordLimitNotice,
  PASSWORD_TOO_LONG_NOTICE,
  utf8ByteLength,
} from "../passwordPolicy";

/**
 * The byte ceiling on the password reset screen.
 *
 * RB1-RB4 execute passwordLimitNotice and checkPasswordForServer, which
 * decide whether the reset screen opens its submit button and whether it
 * shows the notice. RB5-RB7 are source probes of the reset screen and the
 * first-password screen: neither page is rendered here (no DOM), so what the
 * screen shows is a live check.
 *
 * Comments are removed as in forgotPasswordPageWiring.test.ts; whitespace is
 * collapsed.
 */

function code(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");
}

const RESET = code("../../app/forgot-password/page.tsx");
const SURVEY = code("../../app/survey/page.tsx");

const GOOD = "Abcdef1!";

describe("reset password: byte ceiling", () => {
  it("RB1 the notice is the fixed sentence", () => {
    expect(PASSWORD_TOO_LONG_NOTICE).toBe(
      "Use at most 72 bytes. Some characters, like emoji, count as more than one."
    );
  });

  it("RB2 73 ASCII characters are refused and get the notice", () => {
    const over = GOOD + "a".repeat(65);
    expect(over.length).toBe(73);
    expect(utf8ByteLength(over)).toBe(73);
    expect(checkPasswordForServer(over).ok).toBe(false);
    expect(passwordLimitNotice(over)).toBe(PASSWORD_TOO_LONG_NOTICE);
  });

  it("RB3 multi-byte characters over 72 bytes in at most 72 characters are refused and get the notice", () => {
    const accents = GOOD + "é".repeat(33);
    expect(accents.length).toBeLessThanOrEqual(72);
    expect(utf8ByteLength(accents)).toBe(74);
    expect(checkPasswordForServer(accents).ok).toBe(false);
    expect(passwordLimitNotice(accents)).toBe(PASSWORD_TOO_LONG_NOTICE);

    // An emoji is four bytes and two UTF-16 units.
    const emoji = GOOD + "\u{1F600}".repeat(17);
    expect(emoji.length).toBeLessThanOrEqual(72);
    expect(utf8ByteLength(emoji)).toBe(76);
    expect(checkPasswordForServer(emoji).ok).toBe(false);
    expect(passwordLimitNotice(emoji)).toBe(PASSWORD_TOO_LONG_NOTICE);
  });

  it("RB4 exactly 72 bytes passes with no notice, ASCII or multi-byte", () => {
    const ascii = GOOD + "a".repeat(64);
    const emoji = GOOD + "\u{1F600}".repeat(16);
    for (const atLimit of [ascii, emoji]) {
      expect(utf8ByteLength(atLimit)).toBe(72);
      expect(checkPasswordForServer(atLimit).ok).toBe(true);
      expect(passwordLimitNotice(atLimit)).toBeNull();
    }
    // A password refused only by the character rules gets no byte notice.
    expect(passwordLimitNotice("short")).toBeNull();
    expect(passwordLimitNotice("")).toBeNull();
  });

  it("RB5 the reset screen gates its submit on checkPasswordForServer and shows the notice", () => {
    expect(RESET).toContain(
      'import { checkPasswordForServer, passwordLimitNotice } from "@/lib/passwordPolicy";'
    );
    expect(RESET).toContain("const passwordReady = checkPasswordForServer(newPassword).ok;");
    expect(RESET).toContain("const passwordTooLongNotice = passwordLimitNotice(newPassword);");
    expect(RESET).toMatch(/disabled=\{ isLoading \|\| !passwordReady \|\| !passwordsMatch \|\| !recoveryReady \}/);
    expect(RESET).toContain("if (!passwordReady) {");
    expect(RESET).toContain("{passwordTooLongNotice && (");
    expect(RESET).toContain("{passwordTooLongNotice} </p>");
    expect(RESET).not.toContain("!passwordValidation.isValid");
  });

  it("RB6 the reset screen and the first-password screen judge the ceiling through the same function", () => {
    expect(SURVEY).toContain('import { checkPasswordForServer } from "@/lib/passwordPolicy";');
    expect(SURVEY).toContain("checkPasswordForServer(data.password).ok && passwordsMatch;");
    expect(RESET).toContain("checkPasswordForServer(newPassword).ok");
  });

  it("RB7 neither screen keeps a ceiling or a byte count of its own", () => {
    for (const page of [RESET, SURVEY]) {
      expect(page).not.toMatch(/\b72\b/);
      expect(page).not.toContain("TextEncoder");
      expect(page).not.toContain("utf8ByteLength");
      expect(page).not.toContain("PASSWORD_MAX_BYTES");
    }
  });
});
