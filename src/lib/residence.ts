/**
 * The residence state a user can store: its stored form, what is offered,
 * what a request may ask for, and the one decision of a write. Pure: no
 * client, no clock, no storage and no import of another module's values, so
 * the server and the screens share it. depositAccounts.ts re-exports the
 * stored form for the server. The residence state field's modules
 * (residenceClient.ts and ResidenceStateField.tsx) take it from here: a test
 * follows their value imports and fails if they reach depositAccounts.ts. No
 * other browser module is checked.
 *
 * The list is the application's own and is checked here, on the server. The
 * users table's check, where its migration is applied, holds only the form,
 * two capital letters: a last line of defence, not the list.
 */

/**
 * The form of a stored residence state, which the deposit account engine also
 * accepts: two ASCII capital letters and nothing else. The users table's
 * check in its migration (users_residence_state_format) carries the same
 * pattern; tests hold that file and the engine's own check to this one. It
 * is a form, not a list of states.
 */
export const RESIDENCE_STATE_PATTERN = /^[A-Z]{2}$/;

export function isResidenceState(value: unknown): value is string {
  return typeof value === "string" && RESIDENCE_STATE_PATTERN.test(value);
}

/** The fifty states and the District of Columbia, by their two-letter code. */
export const US_STATES: ReadonlyArray<{ code: string; name: string }> = [
  { code: "AL", name: "Alabama" },
  { code: "AK", name: "Alaska" },
  { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" },
  { code: "CA", name: "California" },
  { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" },
  { code: "DE", name: "Delaware" },
  { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" },
  { code: "GA", name: "Georgia" },
  { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" },
  { code: "IL", name: "Illinois" },
  { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" },
  { code: "KS", name: "Kansas" },
  { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" },
  { code: "ME", name: "Maine" },
  { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" },
  { code: "MI", name: "Michigan" },
  { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" },
  { code: "MO", name: "Missouri" },
  { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" },
  { code: "NV", name: "Nevada" },
  { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" },
  { code: "NM", name: "New Mexico" },
  { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" },
  { code: "ND", name: "North Dakota" },
  { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" },
  { code: "OR", name: "Oregon" },
  { code: "PA", name: "Pennsylvania" },
  { code: "RI", name: "Rhode Island" },
  { code: "SC", name: "South Carolina" },
  { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" },
  { code: "TX", name: "Texas" },
  { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" },
  { code: "VA", name: "Virginia" },
  { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" },
  { code: "WI", name: "Wisconsin" },
  { code: "WY", name: "Wyoming" },
];

/** Whether a value is a code in US_STATES, exactly as listed. */
export function isUsStateCode(value: unknown): value is string {
  if (!isResidenceState(value)) return false;
  for (let i = 0; i < US_STATES.length; i++) {
    if (US_STATES[i].code === value) return true;
  }
  return false;
}

// ---- writing the residence state ------------------------------------------------

/** The most bytes a request that sets the residence state may carry. */
export const RESIDENCE_BODY_MAX_BYTES = 1024;

export const RESIDENCE_CODES = {
  REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
  RESIDENCE_INVALID_REQUEST: "RESIDENCE_INVALID_REQUEST",
  RESIDENCE_NO_PROFILE: "RESIDENCE_NO_PROFILE",
  RESIDENCE_UNAVAILABLE: "RESIDENCE_UNAVAILABLE",
  SERVER_ERROR: "SERVER_ERROR",
} as const;

export type ResidenceCode = (typeof RESIDENCE_CODES)[keyof typeof RESIDENCE_CODES];

export const RESIDENCE_MESSAGES: Record<ResidenceCode, string> = {
  REQUEST_TOO_LARGE: "That request is too large.",
  RESIDENCE_INVALID_REQUEST: "That isn't a state we can save.",
  RESIDENCE_NO_PROFILE: "Your profile isn't set up yet. Please sign out and sign in again.",
  RESIDENCE_UNAVAILABLE: "We couldn't load your state right now.",
  SERVER_ERROR: "We couldn't save that just now. Please try again.",
};

export type ResidenceResult = { status: number; body: Record<string, unknown> };

export function residenceFailure(status: number, code: ResidenceCode): ResidenceResult {
  return { status, body: { error: RESIDENCE_MESSAGES[code], code } };
}

/**
 * What a write answered: how many rows it changed, or a code for the log.
 */
export type ResidenceStoreAnswer = { ok: true; rows: number } | { ok: false; code: string };

/** The one write, for the id it is given and for no other. */
export interface ResidenceStore {
  write(userId: string, state: string | null, updatedAt: string): Promise<ResidenceStoreAnswer>;
}

/**
 * Every way a request to the residence route can end, as its log line names
 * it:
 *   read                 the stored state was read
 *   saved, cleared       the write changed the user's row
 *   invalid, too_large   the request was refused for what it sent
 *   no_profile           the user has no row to write to; nothing was written
 *   read_failed          the read failed or found a value of another form
 *   failed               a write was attempted and is not known to have been made
 */
export type ResidenceOutcome =
  | "read"
  | "saved"
  | "cleared"
  | "invalid"
  | "too_large"
  | "no_profile"
  | "read_failed"
  | "failed";

/**
 * Called once per request with how it ended and, for a failure, a code. It is
 * never given the state or the user's id, so neither can reach a log line.
 */
export type ResidenceLog = (outcome: ResidenceOutcome, code?: string) => void;

/**
 * What a request body asks for: a state to store, or `null` to clear it.
 * null (the JavaScript value, as the function's answer) means the body asks
 * for neither and is refused.
 *
 * Only `state` is read. It must be the body's own key, and either null or a
 * code in US_STATES as listed: lower case, spaces, a name, or a code of the
 * right form that is not in the list is refused, not corrected. Every other
 * key is ignored, so a body cannot name a user or a time.
 */
export function parseResidenceBody(body: unknown): { state: string | null } | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  if (!Object.prototype.hasOwnProperty.call(body, "state")) return null;
  const value: unknown = (body as { state?: unknown }).state;
  if (value === null) return { state: null };
  if (!isUsStateCode(value)) return null;
  return { state: value };
}

/**
 * Sets the verified user's residence state, or clears it.
 *
 * @param userId  The verified token's user id, and nothing from the body.
 * @param body    The parsed request body (parseResidenceBody decides).
 * @param now     The moment this write puts in updated_at itself.
 * A refused body is 400 and writes nothing. A write that changed no row is
 * 409: the user has no profile row yet, and nothing was written. A write that
 * fails, or answers anything but one row, is 500: the caller is never told a
 * state was saved when that is not known.
 */
export async function setResidenceState(
  userId: string,
  body: unknown,
  store: ResidenceStore,
  log: ResidenceLog,
  now: () => string
): Promise<ResidenceResult> {
  const asked = parseResidenceBody(body);
  if (asked === null) {
    log("invalid");
    return residenceFailure(400, RESIDENCE_CODES.RESIDENCE_INVALID_REQUEST);
  }
  let answer: ResidenceStoreAnswer;
  try {
    answer = await store.write(userId, asked.state, now());
  } catch {
    answer = { ok: false, code: "throw" };
  }
  if (!answer.ok) {
    log("failed", answer.code);
    return residenceFailure(500, RESIDENCE_CODES.SERVER_ERROR);
  }
  if (answer.rows === 0) {
    log("no_profile");
    return residenceFailure(409, RESIDENCE_CODES.RESIDENCE_NO_PROFILE);
  }
  // The write filters on one user's id; any count but one is not an answer
  // it can report as saved.
  if (answer.rows !== 1) {
    log("failed", "bad_answer");
    return residenceFailure(500, RESIDENCE_CODES.SERVER_ERROR);
  }
  log(asked.state === null ? "cleared" : "saved");
  return { status: 200, body: { ok: true } };
}
