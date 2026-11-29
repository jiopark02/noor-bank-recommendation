import { randomBytes } from "crypto";
import { PASSWORD_SYMBOLS } from "./validation";
import {
  codeOf,
  defaultMailLog,
  emitMailLine,
  normalizeSignupEmail,
  sendConfirmationToUnconfirmed,
  type ConfirmationMailDeps,
  type MailOutcome,
} from "./emailSignup";

/**
 * POST /api/auth/resend-confirmation — every branch, none of the IO. The
 * route gates on SIGNUP_DISABLED before it reads anything, reads the body
 * under a byte limit, gates on the admin client being configured, answers,
 * and runs runResendConfirmation after the response (next/server `after`).
 * resendConfirmation.test.ts runs each branch with injected fakes.
 *
 * The request carries an address and nothing else that is read. It is
 * unauthenticated by design: the callers are the sign-in page (an unconfirmed
 * account), the callback's expired-link screen and the survey's check-your-
 * email panel, none of which has a session.
 *
 * BEFORE THE RESPONSE (checkResendRequest): a missing or malformed address is
 * 400; anything else is the same 200 body, so neither the body, the status
 * nor the time says whether an account exists, is confirmed, or was mailed.
 *
 * AFTER THE RESPONSE (runResendConfirmation): the address is looked up among
 * Auth users. No user, or a confirmed one: nothing is done; this route never
 * creates an account and never sends the account-exists email. An unconfirmed
 * one: sendConfirmationToUnconfirmed (emailSignup.ts), which sends only to a
 * user that carries the first-password mark, and only when the send claim
 * passes. A failed lookup sends nothing.
 *
 * LOGGING
 * One line per request after the response: `[resend-confirmation]
 * branch=<branch> outcome=<outcome>`, plus `code=<code>` when an error
 * carried one. Never the address. The level follows the outcome, by the same
 * rule as the signup step's line (mailLogLevel, emailSignup.ts).
 */

export const RESEND_MAX_BODY_BYTES = 4096;

export const RESEND_ACCEPTED_MESSAGE =
  "If this email belongs to an account that still needs confirming, we've sent a new confirmation link. Please check your inbox.";
const EMAIL_INVALID_MESSAGE = "Please enter a valid email address";

export type ResendResult = { status: number; body: Record<string, unknown> };

export type ResendRequestCheck =
  | { kind: "respond"; result: ResendResult }
  | { kind: "proceed"; email: string; result: ResendResult };

export function resendAccepted(): ResendResult {
  return { status: 200, body: { success: true, message: RESEND_ACCEPTED_MESSAGE } };
}

export function checkResendRequest(body: unknown): ResendRequestCheck {
  const raw =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>).email
      : undefined;
  const email = normalizeSignupEmail(raw);
  if (!email) {
    return {
      kind: "respond",
      result: { status: 400, body: { success: false, message: EMAIL_INVALID_MESSAGE } },
    };
  }
  return { kind: "proceed", email, result: resendAccepted() };
}

/** Everything after the response. Never throws. */
export async function runResendConfirmation(
  email: string,
  deps: ConfirmationMailDeps
): Promise<void> {
  const log = deps.log ?? defaultMailLog;
  let branch = "unknown";
  let result: MailOutcome;
  try {
    const found = await deps.lookup(email);
    if (found.kind === "error") {
      result = { outcome: "lookup_error" };
    } else if (found.kind === "none") {
      branch = "none";
      result = { outcome: "nothing_to_send" };
    } else if (found.confirmed) {
      branch = "confirmed";
      result = { outcome: "nothing_to_send" };
    } else {
      branch = "unconfirmed";
      result = await sendConfirmationToUnconfirmed(email, found.userId, deps);
    }
  } catch (error) {
    result = { outcome: "threw", code: codeOf(error) };
  }
  try {
    emitMailLine("[resend-confirmation]", branch, result, log);
  } catch {
    // A failing logger must not turn into an unhandled rejection after the
    // response.
  }
}

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";

function pick(alphabet: string, byte: number): string {
  return alphabet.charAt(byte % alphabet.length);
}

/**
 * A password nobody knows, for generateLink's required argument. It meets the
 * signup policy (validatePassword) by construction, with one character from
 * each class, so a strength check on it cannot refuse the call. 48 random
 * base64url characters carry the entropy; the modulo bias of the four class
 * characters does not matter beside them. The signup route uses it for a new
 * user too: the owner chooses the real password after confirming.
 */
export function generatePlaceholderPassword(): string {
  const bytes = randomBytes(40);
  return (
    pick(UPPER, bytes[0]) +
    pick(LOWER, bytes[1]) +
    pick(DIGITS, bytes[2]) +
    pick(PASSWORD_SYMBOLS, bytes[3]) +
    bytes.subarray(4).toString("base64").replace(/[^A-Za-z0-9]/g, "x")
  );
}
