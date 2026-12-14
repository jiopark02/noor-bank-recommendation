/**
 * The settings a user can choose for the finance engine. This module is pure:
 * no client, no clock, no storage, so the server and the screens share it.
 */

/**
 * The largest safety floor a user can store, in cents.
 *
 * The engine adds the floor to other amounts and refuses an answer outside the
 * safe integer range. With the floor at most this value, the floor's own share
 * of that range stays small: an answer leaves the range only when the amounts
 * the floor is added to are already within this value of the range's end. It
 * is no guarantee on its own, since those other amounts carry no limit.
 *
 * The table's check holds the same value, and the value fits the column's
 * integer type.
 */
export const CUSHION_FLOOR_MAX_CENTS = 1_000_000_000;

/**
 * What a user chose for the engine, as it is stored:
 *   default - nothing is stored, so the engine's own default applies
 *   user    - a safety floor in cents, and when it was last set (the stored
 *             timestamp, as the database wrote it)
 */
export type EngineSetting =
  | { kind: "default" }
  | { kind: "user"; cushionFloorCents: number; updatedAt: string };

/** Whether a value is a safety floor the table accepts: whole cents, 0 to the limit. */
export function isFloorCents(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= CUSHION_FLOOR_MAX_CENTS
  );
}

// ---- writing the safety floor ---------------------------------------------------

/** The most bytes a request that sets the safety floor may carry. */
export const SAFETY_FLOOR_BODY_MAX_BYTES = 4096;

export const SAFETY_FLOOR_CODES = {
  ADMIN_UNCONFIGURED: "ADMIN_UNCONFIGURED",
  AUTH_UNAVAILABLE: "AUTH_UNAVAILABLE",
  REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
  FLOOR_INVALID_REQUEST: "FLOOR_INVALID_REQUEST",
  SERVER_ERROR: "SERVER_ERROR",
} as const;

export type SafetyFloorCode = (typeof SAFETY_FLOOR_CODES)[keyof typeof SAFETY_FLOOR_CODES];

export const SAFETY_FLOOR_MESSAGES: Record<SafetyFloorCode, string> = {
  ADMIN_UNCONFIGURED: "This isn't available right now. Please try again later.",
  AUTH_UNAVAILABLE: "This isn't available right now. Please try again later.",
  REQUEST_TOO_LARGE: "That request is too large.",
  FLOOR_INVALID_REQUEST: "That isn't an amount we can use as a safety floor.",
  SERVER_ERROR: "We couldn't save that just now. Please try again.",
};

export type SafetyFloorResult = { status: number; body: Record<string, unknown> };

export function safetyFloorFailure(status: number, code: SafetyFloorCode): SafetyFloorResult {
  return { status, body: { error: SAFETY_FLOOR_MESSAGES[code], code } };
}

/** What a write answered: the function's word, or a code for the log. */
export type SafetyFloorStoreAnswer = { ok: true; value: string } | { ok: false; code: string };

/** The two writes, each for the id it is given and for no other. */
export interface SafetyFloorStore {
  set(userId: string, floorCents: number): Promise<SafetyFloorStoreAnswer>;
  clear(userId: string): Promise<SafetyFloorStoreAnswer>;
}

/**
 * Every way a request that sets the safety floor can end, as its log line
 * names it:
 *   saved, reset        the write was made
 *   invalid, too_large  the request was refused for what it sent
 *   auth_unavailable, consent_unavailable, admin_unconfigured
 *                       the request was refused for what is not available
 *   failed              a write was attempted and is not known to have been made
 *
 * These are the server's words, for its log. The screen does not see them: it
 * reads how a save ended from the status alone (FloorSaveOutcome in
 * safetyFloorClient.ts), where only a 4xx is a refusal and every 5xx is an
 * outcome it cannot confirm. So auth_unavailable, consent_unavailable and
 * admin_unconfigured, refused here before any write but answered 503, are
 * among the outcomes the screen treats as not confirmed, together with failed.
 */
export type SafetyFloorOutcome =
  | "saved"
  | "reset"
  | "invalid"
  | "too_large"
  | "auth_unavailable"
  | "consent_unavailable"
  | "admin_unconfigured"
  | "failed";

/**
 * Called once per request with how it ended and, for a failure, a code. It is
 * never given the amount or the user's id, so neither can reach a log line.
 */
export type SafetyFloorLog = (outcome: SafetyFloorOutcome, code?: string) => void;

/**
 * What a request body asks for: a floor to store, or `null` to go back to the
 * engine's default. null (the JavaScript value, as the function's answer)
 * means the body asks for neither and is refused.
 *
 * Only `floorCents` is read. It must be the body's own key, and either null
 * or a number the table accepts: a string, a fraction, a negative number or
 * one over the limit is refused, not rounded or clamped. Every other key is
 * ignored, so a body cannot name a user, a source or a date.
 */
export function parseSafetyFloorBody(body: unknown): { floorCents: number | null } | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  if (!Object.prototype.hasOwnProperty.call(body, "floorCents")) return null;
  const value: unknown = (body as { floorCents?: unknown }).floorCents;
  if (value === null) return { floorCents: null };
  if (!isFloorCents(value)) return null;
  return { floorCents: value };
}

/**
 * Sets the verified user's safety floor, or deletes it.
 *
 * @param userId  The verified token's user id, and nothing from the body.
 * @param body    The parsed request body (parseSafetyFloorBody decides).
 * A refused body is 400 and writes nothing. A write that fails, or answers
 * anything but its own word, is 500: the caller is never told a floor was
 * saved when that is not known.
 */
export async function setSafetyFloor(
  userId: string,
  body: unknown,
  store: SafetyFloorStore,
  log: SafetyFloorLog
): Promise<SafetyFloorResult> {
  const asked = parseSafetyFloorBody(body);
  if (asked === null) {
    log("invalid");
    return safetyFloorFailure(400, SAFETY_FLOOR_CODES.FLOOR_INVALID_REQUEST);
  }
  const clearing = asked.floorCents === null;
  let answer: SafetyFloorStoreAnswer;
  try {
    answer =
      asked.floorCents === null
        ? await store.clear(userId)
        : await store.set(userId, asked.floorCents);
  } catch {
    answer = { ok: false, code: "throw" };
  }
  if (!answer.ok) {
    log("failed", answer.code);
    return safetyFloorFailure(500, SAFETY_FLOOR_CODES.SERVER_ERROR);
  }
  if (answer.value !== (clearing ? "cleared" : "saved")) {
    log("failed", "bad_answer");
    return safetyFloorFailure(500, SAFETY_FLOOR_CODES.SERVER_ERROR);
  }
  log(clearing ? "reset" : "saved");
  return { status: 200, body: { ok: true } };
}
