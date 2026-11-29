import { validateEmail } from "./validation";
import { buildConfirmationLink } from "./emailConfirmation";
import type { ConfirmationClaim } from "./confirmationSendLimit";
import type { AuthUserLookup } from "./authUserLookup";
import { hasPasswordUnsetMark } from "./passwordSet";

/**
 * The first step of an email signup: the address only. Every branch, none of
 * the IO. POST /api/survey runs it when the request carries no Authorization
 * header; the resend-confirmation route shares sendConfirmationToUnconfirmed.
 * emailSignup.test.ts runs each branch with injected fakes.
 *
 * The request carries an address and nothing else that is read: no password,
 * no name, no survey answer. Whoever sends it, the owner of the address
 * chooses all of those after opening the link this sends (the signed-in
 * branch of /survey, then POST /api/auth/set-password).
 *
 * BEFORE THE RESPONSE (checkSignupRequest)
 *   1. Signups paused: 403, before the address is read.
 *   2. An address that is missing, not a string, or fails the same format
 *      check the survey page uses: 400.
 *   3. Anything else: the same 200 body, whatever happens next. The route
 *      sends it and runs step two after the response (next/server `after`),
 *      so neither the body, the status nor the time says whether the address
 *      has an account.
 *
 * AFTER THE RESPONSE (runSignupStepOne). The address is looked up among Auth
 * users (lookupAuthUserByEmail); no public.users or survey_responses row is
 * read or written here.
 *   none         One admin call creates the user unconfirmed, with a random
 *                password and app_metadata password_unset: true, the mark of
 *                an account whose password the owner has not chosen. The user
 *                and its mark exist together or not at all, so a run cut off
 *                at any point leaves no unmarked user behind. Then the send is
 *                claimed and, only when claimed, generateLink makes the token
 *                that is sent. A creation refused because the address already
 *                exists ends the run with nothing sent. It has two causes.
 *                Another request created the user first: the next request
 *                for the address finds that user and takes its branch. Or a
 *                sign-in identity of another account (an external sign-in)
 *                holds the address: the lookup keeps answering none, so every
 *                later request for it ends here too and nothing is ever sent.
 *   unconfirmed  sendConfirmationToUnconfirmed: a new link for an unconfirmed
 *                user that carries the mark. A user without it was created by
 *                an earlier version of this flow with a password the requester
 *                chose; nothing is sent to it.
 *   confirmed    the send is claimed and, when claimed, an email saying the
 *                address already has an account, with the sign-in and
 *                password-reset links. No token is made.
 *   lookup error nothing is sent.
 *
 * TOKEN ORDER
 * The token that is emailed is always one generateLink made AFTER its claim
 * passed. Every generateLink call replaces an unconfirmed user's token, so a
 * call made before the claim, by a request the claim then holds, would kill
 * the link the user already has and send nothing in its place. A held or
 * failed claim therefore makes no token at all. Creating a user makes no
 * token either, so a request that runs alongside another for the same new
 * address cannot replace the link the other one sent.
 *
 * LOGGING
 * One line per request after the response: `[signup-step1] branch=<branch>
 * outcome=<outcome>`, plus `code=<code>` when an error carried one. Never the
 * address, a name, a password or a user id. The level follows the outcome
 * (mailLogLevel): info when the run did what it should or there is evidence
 * nothing was owed, warn when nothing failed but the address got no email and
 * nothing shows it had one, error for every other outcome.
 */

export const SIGNUP_PAUSED_MESSAGE =
  "New signups are temporarily paused. Please join the waitlist and we'll email you when signups reopen.";
const EMAIL_INVALID_MESSAGE = "Please enter a valid email address";
/** Answered by the route's signed-in path for an empty first name. */
export const NAME_REQUIRED_MESSAGE = "First name is required";
export const SIGNUP_ACCEPTED_MESSAGE =
  "Check your email. We've sent a message to this address with the next step.";

export type SignupResult = {
  status: number;
  body: Record<string, unknown>;
};

export type SignupRequestCheck =
  | { kind: "respond"; result: SignupResult }
  | { kind: "proceed"; email: string; result: SignupResult };

/** The one body every accepted request gets. */
export function signupAccepted(): SignupResult {
  return { status: 200, body: { success: true, message: SIGNUP_ACCEPTED_MESSAGE } };
}

/** The address, trimmed and lower-cased, or null when it fails the format check. */
export function normalizeSignupEmail(raw: unknown): string | null {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email || !validateEmail(email).isValid) return null;
  return email;
}

/**
 * Everything decided before the response. The pause gate comes first, so a
 * paused signup answers 403 whatever it sends.
 */
export function checkSignupRequest(
  body: Record<string, unknown>,
  isSignupDisabled: () => boolean
): SignupRequestCheck {
  if (isSignupDisabled()) {
    return {
      kind: "respond",
      result: { status: 403, body: { success: false, message: SIGNUP_PAUSED_MESSAGE } },
    };
  }
  const email = normalizeSignupEmail(body.email);
  if (!email) {
    return {
      kind: "respond",
      result: { status: 400, body: { success: false, message: EMAIL_INVALID_MESSAGE } },
    };
  }
  return { kind: "proceed", email, result: signupAccepted() };
}

export type SignupAuthUser = {
  email: string | null;
  emailConfirmed: boolean;
  appMetadata: Record<string, unknown>;
  userMetadata: Record<string, unknown>;
};

export type GenerateSignupLinkArgs = {
  email: string;
  password: string;
  data: Record<string, unknown>;
};

/** What sending a confirmation link needs: the first step and the resend route. */
export type ConfirmationMailDeps = {
  /** lookupAuthUserByEmail bound to the service-role rpc. */
  lookup: (email: string) => Promise<AuthUserLookup>;
  /**
   * auth.admin.getUserById, read-only. A user that does not exist is
   * { user: null, error: null }; any other failure is an error.
   */
  getAuthUser: (userId: string) => Promise<{ user: SignupAuthUser | null; error: unknown }>;
  /**
   * auth.admin.generateLink type signup. userId or hashedToken null with
   * error null still counts as a failure. Every call replaces an unconfirmed
   * user's token (see TOKEN ORDER).
   */
  generateSignupLink: (
    args: GenerateSignupLinkArgs
  ) => Promise<{ userId: string | null; hashedToken: string | null; error: unknown }>;
  /** claimConfirmationSend bound to the service-role rpc. */
  claimConfirmationSend: (userId: string) => Promise<ConfirmationClaim>;
  sendConfirmationEmail: (email: string, link: string) => Promise<boolean>;
  /**
   * A password nobody knows, a new one on each call: generateLink's required
   * argument, and in the first signup step also the password a new user is
   * created with (createMarkedUser).
   */
  randomPassword: () => string;
  /** Base of the confirmation link. */
  appUrl: string;
  /** Defaults to defaultMailLog. Injected so tests stay quiet. */
  log?: MailLog;
};

export type MailLogLevel = "info" | "warn" | "error";

export type MailLog = (line: string, level: MailLogLevel) => void;

/**
 * info: the run did what it should, or there is evidence nothing was owed
 * (a held claim means a recent send to that user).
 */
const INFO_OUTCOMES = ["sent", "held", "nothing_to_send", "auth_confirmed", "no_auth_user"];

/**
 * warn: nothing failed, but the address got no email and nothing shows that
 * it had one: the address is held elsewhere (exists_on_create), or the user
 * predates the first-password mark (legacy_unmarked).
 */
const WARN_OUTCOMES = ["exists_on_create", "legacy_unmarked"];

/** The level of an outcome's line. An outcome in neither list is an error. */
export function mailLogLevel(outcome: string): MailLogLevel {
  if (INFO_OUTCOMES.indexOf(outcome) !== -1) return "info";
  if (WARN_OUTCOMES.indexOf(outcome) !== -1) return "warn";
  return "error";
}

/** Writes the line through the console method of its level. */
export function defaultMailLog(line: string, level: MailLogLevel): void {
  if (level === "info") console.info(line);
  else if (level === "warn") console.warn(line);
  else console.error(line);
}

export type CreateMarkedUserArgs = {
  email: string;
  password: string;
};

/** What the first step needs on top: creating a user and the account-exists email. */
export type SignupMailDeps = ConfirmationMailDeps & {
  /**
   * The admin user creation: an unconfirmed user with this password and
   * app_metadata { password_unset: true }, in one call, sending no email.
   * userId null with error null still counts as a failure.
   */
  createMarkedUser: (
    args: CreateMarkedUserArgs
  ) => Promise<{ userId: string | null; error: unknown }>;
  sendAccountExistsEmail: (email: string) => Promise<boolean>;
};

export type MailOutcome = {
  outcome: string;
  /** Set only when an error carried a code. */
  code?: string;
};

/** The admin API's answer when the address already belongs to a user. */
const EMAIL_EXISTS_CODE = "email_exists";

export function codeOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as Record<string, unknown>).code;
    if (typeof code === "string" && /^[\w.-]{1,64}$/.test(code)) return code;
  }
  return "none";
}

/** Sends one email through `send`; a throw counts as not sent. */
async function trySend(send: () => Promise<boolean>): Promise<MailOutcome> {
  try {
    return { outcome: (await send()) ? "sent" : "send_failed" };
  } catch (error) {
    return { outcome: "send_failed", code: codeOf(error) };
  }
}

/** The claim's answer as an outcome, or null when the send may go out. */
function claimRefusal(claim: ConfirmationClaim): MailOutcome | null {
  if (claim === "claimed") return null;
  return { outcome: claim === "held" ? "held" : "claim_error" };
}

/**
 * Claims, makes the token only once claimed, checks the user it belongs to,
 * and sends it. Used by every branch that sends a confirmation link.
 */
async function claimLinkAndSend(
  email: string,
  userId: string,
  data: Record<string, unknown>,
  deps: ConfirmationMailDeps
): Promise<MailOutcome> {
  const refusal = claimRefusal(await deps.claimConfirmationSend(userId));
  if (refusal) return refusal;

  const link = await deps.generateSignupLink({
    email,
    password: deps.randomPassword(),
    data,
  });
  if (link.error || !link.userId || !link.hashedToken) {
    return link.error
      ? { outcome: "link_error", code: codeOf(link.error) }
      : { outcome: "link_error" };
  }
  if (link.userId !== userId) return { outcome: "link_id_mismatch" };

  const token = link.hashedToken;
  return trySend(() =>
    deps.sendConfirmationEmail(email, buildConfirmationLink(deps.appUrl, token))
  );
}

/**
 * A new confirmation link for an unconfirmed user found by address. The Auth
 * user is read first: a failed read, no user, a user under another address, a
 * user confirmed in the meantime, or one without the first-password mark gets
 * nothing. The metadata passed to generateLink is the user's own, because
 * generateLink overwrites user_metadata with whatever `data` it is given.
 */
export async function sendConfirmationToUnconfirmed(
  email: string,
  userId: string,
  deps: ConfirmationMailDeps
): Promise<MailOutcome> {
  const auth = await deps.getAuthUser(userId);
  if (auth.error) return { outcome: "auth_read_error", code: codeOf(auth.error) };
  if (!auth.user) return { outcome: "no_auth_user" };
  // generateLink is keyed by address: a user under another one could lead it
  // to a different (or a new) Auth user.
  if ((auth.user.email ?? "").trim().toLowerCase() !== email) {
    return { outcome: "email_mismatch" };
  }
  if (auth.user.emailConfirmed) return { outcome: "auth_confirmed" };
  if (!hasPasswordUnsetMark(auth.user.appMetadata)) return { outcome: "legacy_unmarked" };

  return claimLinkAndSend(email, userId, auth.user.userMetadata, deps);
}

async function createAndSend(email: string, deps: SignupMailDeps): Promise<MailOutcome> {
  // The user is created with its mark; no token is made here.
  const created = await deps.createMarkedUser({
    email,
    password: deps.randomPassword(),
  });
  if (created.error) {
    if (codeOf(created.error) === EMAIL_EXISTS_CODE) return { outcome: "exists_on_create" };
    return { outcome: "create_error", code: codeOf(created.error) };
  }
  if (!created.userId) return { outcome: "create_error" };

  return claimLinkAndSend(email, created.userId, {}, deps);
}

async function sendAccountExists(
  email: string,
  userId: string,
  deps: SignupMailDeps
): Promise<MailOutcome> {
  const refusal = claimRefusal(await deps.claimConfirmationSend(userId));
  if (refusal) return refusal;
  return trySend(() => deps.sendAccountExistsEmail(email));
}

/** Writes one line, at the level of its outcome. */
export function emitMailLine(
  prefix: string,
  branch: string,
  result: MailOutcome,
  log: MailLog
): void {
  let line = prefix + " branch=" + branch + " outcome=" + result.outcome;
  if (result.code !== undefined) line += " code=" + result.code;
  log(line, mailLogLevel(result.outcome));
}

/**
 * Everything after the response. Never throws: the route runs it after the
 * answer has gone, where a throw would reach no one.
 */
export async function runSignupStepOne(email: string, deps: SignupMailDeps): Promise<void> {
  const log = deps.log ?? defaultMailLog;
  let branch = "unknown";
  let result: MailOutcome;
  try {
    const found = await deps.lookup(email);
    if (found.kind === "error") {
      result = { outcome: "lookup_error" };
    } else if (found.kind === "none") {
      branch = "none";
      result = await createAndSend(email, deps);
    } else if (!found.confirmed) {
      branch = "unconfirmed";
      result = await sendConfirmationToUnconfirmed(email, found.userId, deps);
    } else {
      branch = "confirmed";
      result = await sendAccountExists(email, found.userId, deps);
    }
  } catch (error) {
    result = { outcome: "threw", code: codeOf(error) };
  }
  try {
    emitMailLine("[signup-step1]", branch, result, log);
  } catch {
    // A failing logger must not turn into an unhandled rejection after the
    // response.
  }
}
