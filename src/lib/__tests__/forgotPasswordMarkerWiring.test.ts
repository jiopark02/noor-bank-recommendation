import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe of /forgot-password: after a successful password update, and
 * before runPasswordReset's global sign-out, the first-password mark is
 * removed with the recovery session's token. The page is not rendered here;
 * the order relative to the sign-out comes from runPasswordReset, which calls
 * `update` before it signs out (passwordReset.test.ts runs it).
 *
 * Comments are removed and whitespace collapsed, as in the other page probes.
 *
 * Mutations and the test each one turns red:
 *   the mark removed even when the update failed        -> FM1
 *   the update's result replaced by the removal's        -> FM2
 *   the removal's outcome changing the reset's outcome   -> FM2
 *   the token read from a fresh session read             -> FM3
 *   the removal called anywhere but after the update     -> FM4
 */

const CODE = readFileSync(
  fileURLToPath(new URL("../../app/forgot-password/page.tsx", import.meta.url)),
  "utf8"
)
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1")
  .replace(/\s+/g, " ");

function count(needle: string): number {
  return CODE.split(needle).length - 1;
}

describe("forgot-password page: first-password mark", () => {
  it("FM1 the mark is removed only when the update returned no error", () => {
    expect(CODE).toContain(
      "update: async () => { const updated = await client.auth.updateUser({ password: newPassword }); if (!updated.error) { await clearPasswordMarker(recoveryAccessToken, {"
    );
  });

  it("FM2 the update's own result is returned, and the removal's outcome is not used", () => {
    const start = CODE.indexOf("update: async () => {");
    const end = CODE.indexOf("signOut: (scope) =>", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const update = CODE.slice(start, end);
    expect(update).toMatch(/return updated; \},\s*$/);
    expect(update).not.toMatch(/=\s*await clearPasswordMarker/);
    expect(update.split("return ").length - 1).toBe(1);
  });

  it("FM3 the token is the one verifyOtp returned, and the page never reads the session itself", () => {
    expect(CODE).toContain(
      'verify: async () => { const verified = await client.auth.verifyOtp({ type: "recovery", token_hash: tokenHash }); recoveryAccessToken = verified.data?.session?.access_token ?? null; return verified; },'
    );
    expect(CODE).not.toContain("getSession(");
    expect(CODE).not.toContain("readSession(");
  });

  it("FM4 the removal is called once, inside the update", () => {
    expect(count("clearPasswordMarker(")).toBe(1);
    const call = CODE.indexOf("clearPasswordMarker(");
    expect(call).toBeGreaterThan(CODE.indexOf("update: async () => {"));
    expect(call).toBeLessThan(CODE.indexOf("signOut: (scope) =>"));
  });
});
