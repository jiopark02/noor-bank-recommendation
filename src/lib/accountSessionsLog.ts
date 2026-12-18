import { logByOutcome, ordinaryLine, outcomesWithoutReason } from "./outcomeLogLevel";

/**
 * The logger of POST /api/account/sessions/sign-out-others. Kept apart from
 * accountSessions.ts, which has no imports so the settings screen can read its
 * copy. Signing the other sessions out is an info line; every other line is a
 * failure (a missing service-role key, an unreachable auth server, a failed
 * sign-out) and stays a warning.
 */
const isOrdinarySessionsLine = ordinaryLine(outcomesWithoutReason(["signed_out_others"]));

export function accountSessionsLog(line: string): void {
  logByOutcome(line, isOrdinarySessionsLine, (l) => console.warn(l));
}
