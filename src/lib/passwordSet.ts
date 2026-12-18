import { checkPasswordForServer } from "./passwordPolicy";
import { logByOutcome, ordinaryLine, outcomesWithoutReason } from "./outcomeLogLevel";

/**
 * POST /api/auth/set-password — the first password of an account created by
 * an email signup, set after the address was confirmed. Every branch, none of
 * the IO: the route verifies the bearer token, reads the body under a byte
 * limit, builds the real dependencies and serializes the result.
 * passwordSet.test.ts runs each branch with injected fakes.
 *
 * WHO MAY USE IT
 * Only an account whose app_metadata carries password_unset === true. An
 * email signup writes that mark when it creates the Auth user; nothing a user
 * can call writes app_metadata, so the mark cannot be set from a browser. The
 * mark is read from the Auth server (getAuthUser), not from the token, whose
 * copy of app_metadata dates from when the session was issued.
 *
 * ORDER
 *   1. The body's password checked against the server rule
 *      (checkPasswordForServer): 400 PASSWORD_INVALID, nothing read.
 *   2. The Auth user read. A failed read is 503; a missing user, or one
 *      without the mark, is 409 PASSWORD_ALREADY_SET and nothing is written.
 *   3. One updateUser call carrying the password and, in the same call,
 *      app_metadata { password_unset: null }. The Auth server merges
 *      app_metadata key by key and removes a key set to null, so no other key
 *      is sent: sending back what was read could overwrite a change the Auth
 *      server made in between. A weak_password refusal (a password found in a
 *      breach, for instance) is 400 WEAK_PASSWORD; any other failure is 502.
 *
 * Writing a password through the admin API ends every session of the user,
 * the requesting one included; the screen signs this device out and sends the
 * user to sign in with the new password.
 *
 * LOGGING
 * One line per request that reaches step 1: `[set-password] outcome=<name>`,
 * plus `code=<code>` when an error carried one. Never the password, the
 * address or the user id.
 */

export const PASSWORD_SET_CODES = {
  PASSWORD_INVALID: "PASSWORD_INVALID",
  PASSWORD_ALREADY_SET: "PASSWORD_ALREADY_SET",
  WEAK_PASSWORD: "WEAK_PASSWORD",
  PASSWORD_SET_UNAVAILABLE: "PASSWORD_SET_UNAVAILABLE",
  PASSWORD_SET_FAILED: "PASSWORD_SET_FAILED",
} as const;

export const PASSWORD_SET_MESSAGES = {
  PASSWORD_INVALID:
    "Please choose a password of at least 8 characters with an uppercase letter, a lowercase letter, a number and a symbol.",
  PASSWORD_ALREADY_SET: "A password is already set for this account.",
  WEAK_PASSWORD: "Please choose a stronger password.",
  PASSWORD_SET_UNAVAILABLE: "We couldn't set your password right now. Please try again.",
  PASSWORD_SET_FAILED: "We couldn't set your password. Please try again.",
} as const;

export type PasswordSetAuthUser = {
  appMetadata: Record<string, unknown>;
};

export type PasswordSetUpdate = {
  password: string;
  app_metadata: { password_unset: null };
};

export type PasswordSetDeps = {
  /**
   * auth.admin.getUserById, read-only. A user that does not exist is
   * { user: null, error: null }; any other failure is an error.
   */
  getAuthUser: (
    userId: string
  ) => Promise<{ user: PasswordSetAuthUser | null; error: unknown }>;
  /** The admin update of the user, injected by the route. */
  updateUser: (userId: string, attributes: PasswordSetUpdate) => Promise<{ error: unknown }>;
  /** Defaults to console.warn. */
  log?: (line: string) => void;
};

export type PasswordSetResult = {
  status: number;
  body: Record<string, unknown>;
};

/**
 * The outcomes that are ordinary answers: the password was set, or refused
 * for a reason about the request (a password the policy or the auth server
 * does not accept, an account whose first password is already set). The
 * auth server's refusal of a weak password carries its code, the only code
 * such a line may carry and still be ordinary.
 */
export const PASSWORD_SET_ORDINARY_OUTCOMES = [
  "set",
  "invalid_not_string",
  "invalid_too_long",
  "invalid_policy",
  "weak_password",
  "no_mark",
] as const;

const isOrdinaryPasswordSetLine = ordinaryLine({
  ...outcomesWithoutReason(PASSWORD_SET_ORDINARY_OUTCOMES),
  weak_password: { code: ["weak_password"] },
});

/**
 * The route's logger: an ordinary outcome's line to console.info, every other
 * line (a failed or thrown read or write, a missing service-role key, an
 * unreachable auth server) to console.warn.
 */
export function passwordSetLog(line: string): void {
  logByOutcome(line, isOrdinaryPasswordSetLine, (l) => console.warn(l));
}

function codeOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as Record<string, unknown>).code;
    if (typeof code === "string" && /^[\w.-]{1,64}$/.test(code)) return code;
  }
  return "none";
}

function refusal(
  status: number,
  code: keyof typeof PASSWORD_SET_CODES
): PasswordSetResult {
  return {
    status,
    body: { error: PASSWORD_SET_MESSAGES[code], code: PASSWORD_SET_CODES[code] },
  };
}

/** True only for the mark an email signup writes; any other value is no mark. */
export function hasPasswordUnsetMark(appMetadata: unknown): boolean {
  return (
    typeof appMetadata === "object" &&
    appMetadata !== null &&
    (appMetadata as Record<string, unknown>).password_unset === true
  );
}

export async function setInitialPassword(
  userId: string,
  body: unknown,
  deps: PasswordSetDeps
): Promise<PasswordSetResult> {
  const log = deps.log ?? ((line: string) => console.warn(line));
  const emit = (outcome: string, error?: unknown): void => {
    let line = "[set-password] outcome=" + outcome;
    if (error !== undefined) line += " code=" + codeOf(error);
    log(line);
  };

  const raw =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).password
      : undefined;
  const check = checkPasswordForServer(raw);
  if (!check.ok) {
    emit("invalid_" + check.reason);
    return refusal(400, "PASSWORD_INVALID");
  }

  let read: { user: PasswordSetAuthUser | null; error: unknown };
  try {
    read = await deps.getAuthUser(userId);
  } catch (error) {
    emit("read_threw", error);
    return refusal(503, "PASSWORD_SET_UNAVAILABLE");
  }
  if (read.error) {
    emit("read_failed", read.error);
    return refusal(503, "PASSWORD_SET_UNAVAILABLE");
  }
  if (!read.user || !hasPasswordUnsetMark(read.user.appMetadata)) {
    emit(read.user ? "no_mark" : "no_user");
    return refusal(409, "PASSWORD_ALREADY_SET");
  }

  let written: { error: unknown };
  try {
    written = await deps.updateUser(userId, {
      password: check.password,
      app_metadata: { password_unset: null },
    });
  } catch (error) {
    emit("write_threw", error);
    return refusal(502, "PASSWORD_SET_FAILED");
  }
  if (written.error) {
    if (codeOf(written.error) === "weak_password") {
      emit("weak_password", written.error);
      return refusal(400, "WEAK_PASSWORD");
    }
    emit("write_failed", written.error);
    return refusal(502, "PASSWORD_SET_FAILED");
  }

  emit("set");
  return { status: 200, body: { status: "password_set" } };
}
