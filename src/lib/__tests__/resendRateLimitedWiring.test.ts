import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { AUTH_COPY } from "../authErrorCopy";

/**
 * Source probe of the three screens that post to
 * /api/auth/resend-confirmation. A 429 from the route (the per-network
 * limit) shows AUTH_COPY.RATE_LIMITED; every other answer keeps the fixed
 * notices the screens' own wiring tests hold. The check sits inside each
 * resend handler, after the fetch and before the general notice.
 *
 * Mutations and the test each one turns red:
 *   the 429 branch removed from any screen                 -> RL14
 *   the 429 branch showing another notice, or not returning -> RL14
 *   the 429 branch moved after the general notice          -> RL14
 */

const GENERAL = "setResendNotice(res.ok ? AUTH_COPY.RESEND_SENT : AUTH_COPY.RESEND_FAILED);";
const BRANCH =
  "if (res.status === 429) { setResendNotice(AUTH_COPY.RATE_LIMITED); return; }";

const SCREENS: Array<[string, string, string, string]> = [
  ["login", "../../app/login/page.tsx", "const handleResendConfirmation = async", "const isFormValid"],
  ["auth callback", "../../app/auth/callback/page.tsx", "const handleResend = async", "if (retryMessage) {"],
  ["survey", "../../app/survey/page.tsx", "const handleResendConfirmation = async", "if (passwordSet) {"],
];

/** The handler's text, line comments removed and whitespace collapsed. */
function handler(file: string, start: string, end: string): string {
  const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
  const from = source.indexOf(start);
  expect(from, `${start} must be present`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from);
  expect(to, `${end} must follow ${start}`).toBeGreaterThan(from);
  return source
    .slice(from, to)
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ");
}

describe("resend screens: the per-network limit", () => {
  it("RL14 the notice is the shared rate-limit copy", () => {
    expect(AUTH_COPY.RATE_LIMITED).toBe("Too many attempts. Please wait a moment and try again.");
  });

  it.each(SCREENS)("RL14 %s: a 429 shows RATE_LIMITED and returns, before the general notice", (_name, file, start, end) => {
    const text = handler(file, start, end);
    const fetchAt = text.indexOf('fetch("/api/auth/resend-confirmation", {');
    const branchAt = text.indexOf(BRANCH);
    const generalAt = text.indexOf(GENERAL);
    expect(fetchAt).toBeGreaterThan(-1);
    expect(branchAt).toBeGreaterThan(fetchAt);
    expect(generalAt).toBeGreaterThan(branchAt);
    expect(text.split("res.status === 429").length - 1).toBe(1);
    expect(text.split("AUTH_COPY.RATE_LIMITED").length - 1).toBe(1);
  });
});
