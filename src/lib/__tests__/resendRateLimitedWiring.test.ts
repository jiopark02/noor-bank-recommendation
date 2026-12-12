import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { AUTH_COPY } from "../authErrorCopy";
import { PRELOGIN_LIMIT_MESSAGE } from "../preloginRateLimit";

/**
 * Source probe of the three screens that post to
 * /api/auth/resend-confirmation. A 429 from the route (the per-network
 * limit) shows AUTH_COPY.RESEND_RATE_LIMITED, whose text is the route's own
 * refusal message; every other answer keeps the fixed notices the screens'
 * own wiring tests hold. The check sits inside each resend handler, after the
 * fetch and before the general notice. The shared AUTH_COPY.RATE_LIMITED,
 * which other screens show, is left as it was.
 *
 * Mutations and the test each one turns red:
 *   the 429 branch removed from any screen                 -> RL14
 *   the 429 branch showing another notice, or not returning -> RL14
 *   the 429 branch moved after the general notice          -> RL14
 *   the shared RATE_LIMITED text changed                   -> RL14
 *   the screen copy and the route's message drifting apart  -> RL15
 *   a screen, or the copy module, importing the server
 *   limit module (node:crypto in the client bundle)        -> RL16
 */

const GENERAL = "setResendNotice(res.ok ? AUTH_COPY.RESEND_SENT : AUTH_COPY.RESEND_FAILED);";
const BRANCH =
  "if (res.status === 429) { setResendNotice(AUTH_COPY.RESEND_RATE_LIMITED); return; }";

const SCREENS: Array<[string, string, string, string]> = [
  ["login", "../../app/login/page.tsx", "const handleResendConfirmation = async", "const isFormValid"],
  ["auth callback", "../../app/auth/callback/page.tsx", "const handleResend = async", "if (retryMessage) {"],
  ["survey", "../../app/survey/page.tsx", "const handleResendConfirmation = async", "if (passwordSet) {"],
];

function read(file: string): string {
  return readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
}

/** The handler's text, line comments removed and whitespace collapsed. */
function handler(file: string, start: string, end: string): string {
  const source = read(file);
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
  it("RL14 the notice is the resend limit copy; the shared rate-limit copy is unchanged", () => {
    expect(AUTH_COPY.RESEND_RATE_LIMITED).toBe(
      "Too many attempts from this network. Please wait a while and try again."
    );
    expect(AUTH_COPY.RATE_LIMITED).toBe("Too many attempts. Please wait a moment and try again.");
  });

  it.each(SCREENS)("RL14 %s: a 429 shows RESEND_RATE_LIMITED and returns, before the general notice", (_name, file, start, end) => {
    const text = handler(file, start, end);
    const fetchAt = text.indexOf('fetch("/api/auth/resend-confirmation", {');
    const branchAt = text.indexOf(BRANCH);
    const generalAt = text.indexOf(GENERAL);
    expect(fetchAt).toBeGreaterThan(-1);
    expect(branchAt).toBeGreaterThan(fetchAt);
    expect(generalAt).toBeGreaterThan(branchAt);
    expect(text.split("res.status === 429").length - 1).toBe(1);
    expect(text.split("AUTH_COPY.RESEND_RATE_LIMITED").length - 1).toBe(1);
    expect(text.split("AUTH_COPY.RATE_LIMITED").length - 1).toBe(0);
  });

  it("RL15 the screen copy is exactly the route's refusal message", () => {
    expect(AUTH_COPY.RESEND_RATE_LIMITED).toBe(PRELOGIN_LIMIT_MESSAGE);
  });

  it.each([
    ...SCREENS.map(([name, file]) => [name, file] as [string, string]),
    ["auth copy", "../authErrorCopy.ts"] as [string, string],
  ])("RL16 %s does not import the server limit module", (_name, file) => {
    expect(read(file)).not.toContain("preloginRateLimit");
  });
});
