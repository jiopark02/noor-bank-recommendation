import type { SessionReadResult } from "./supabase-browser";
import {
  RESIDENCE_MESSAGES,
  US_STATES,
  isResidenceState,
  isUsStateCode,
} from "./residence";
import { householdCall, isOk, type HouseholdHttp } from "./householdClient";
import { withFetchTimeout } from "./screenFetchTimeout";

/**
 * The residence state field on the settings screen: what it offers, which
 * option shows as chosen, whether there is anything to save, the one request
 * that reads and the one that saves, and how a save ended. The screen only
 * lays these out. Meant to be client-safe: a test follows the static value
 * imports from this file and from the field, through every module under src,
 * and fails if they reach one of the server modules or packages it names. It
 * does not see a dynamic import() or a server module it does not name.
 * Nothing here reads or writes browser storage.
 *
 * A stored value the field does not offer (a code of the stored form that is
 * not in US_STATES) is shown as itself and stays chosen until the user picks
 * something else: it is never shown as "Not set", and nothing is sent until
 * the user changes the choice.
 */

export const RESIDENCE_PATH = "/api/account/residence";

/**
 * How long the field waits for either request. The route reads or writes one
 * row and calls no other provider. A save cut off at this limit is not called
 * a failure: the server may still have stored it, so the field says it could
 * not confirm and reads the stored value again (ResidenceSaveOutcome,
 * "unknown").
 */
export const RESIDENCE_FETCH_TIMEOUT_MS = 15_000;

/** The select's value for "nothing stored". No state code is empty. */
export const NOT_SET_VALUE = "";

export const RESIDENCE_UI = {
  section: "Where you live",
  label: "State of residence",
  notSet: "Not set",
  save: "Save",
  saving: "Saving…",
  loading: "Loading…",
  loadFailed: "We couldn't load your state right now.",
  retry: "Try again",
  saved: "Saved.",
  refused: "We couldn't save that state.",
  signedOut: "Your session has ended. Please sign in again.",
  noProfile: RESIDENCE_MESSAGES.RESIDENCE_NO_PROFILE,
  notSaved: "We couldn't save that just now. Please try again.",
  unconfirmed: "We couldn't confirm that was saved.",
  unlisted: (code: string) => `${code} (not in our list)`,
} as const;

export type ResidenceOption = { value: string; label: string };

/**
 * The select's options: "Not set", then the stored value when it is of the
 * stored form but not in US_STATES, then every listed state by name.
 */
export function residenceOptions(stored: string | null): ResidenceOption[] {
  const options: ResidenceOption[] = [{ value: NOT_SET_VALUE, label: RESIDENCE_UI.notSet }];
  if (stored !== null && !isUsStateCode(stored)) {
    options.push({ value: stored, label: RESIDENCE_UI.unlisted(stored) });
  }
  for (let i = 0; i < US_STATES.length; i++) {
    options.push({ value: US_STATES[i].code, label: US_STATES[i].name });
  }
  return options;
}

/** The option shown as chosen for a stored value: the value itself, or "Not set" for none. */
export function selectValueFor(stored: string | null): string {
  return stored === null ? NOT_SET_VALUE : stored;
}

/**
 * What the Save button would send for the option chosen now, or nothing.
 * Nothing when the choice is the stored value, and nothing for a choice that
 * is neither "Not set" nor a listed state (the stored unlisted value is the
 * only such option, and choosing it changes nothing).
 */
export function residenceToSend(
  stored: string | null,
  selected: string
): { send: false } | { send: true; state: string | null } {
  if (selected === selectValueFor(stored)) return { send: false };
  if (selected === NOT_SET_VALUE) return { send: true, state: null };
  if (isUsStateCode(selected)) return { send: true, state: selected };
  return { send: false };
}

export type ResidenceLoad = { kind: "ready"; state: string | null } | { kind: "unavailable" };

/**
 * Reads the stored state. Only a 2xx answer whose `state` is null or of the
 * stored form is "ready"; anything else (no session, no answer, a timeout, a
 * refusal, a 5xx, a body of another shape) is "unavailable", never "nothing
 * stored". Never rejects.
 */
export async function loadResidence(
  read: () => Promise<SessionReadResult>,
  http: HouseholdHttp,
  timeoutMs: number = RESIDENCE_FETCH_TIMEOUT_MS
): Promise<ResidenceLoad> {
  try {
    const session = await read();
    const outcome = await withFetchTimeout(timeoutMs, (signal) =>
      householdCall(session, http, RESIDENCE_PATH, "GET", undefined, signal)
    );
    if (!isOk(outcome)) return { kind: "unavailable" };
    if (!Object.prototype.hasOwnProperty.call(outcome.body, "state")) return { kind: "unavailable" };
    const state: unknown = outcome.body.state;
    if (state === null) return { kind: "ready", state: null };
    if (isResidenceState(state)) return { kind: "ready", state };
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

/**
 * The codes of a 503 the route gives before it writes anything: its
 * authentication could not be completed on our side (authRefusalResponse).
 * Such an answer says the state was not stored. A test holds these to what
 * authRefusalResponse answers.
 */
export const RESIDENCE_NOT_WRITTEN_503_CODES: ReadonlyArray<string> = [
  "ADMIN_UNCONFIGURED",
  "AUTH_UNAVAILABLE",
];

/**
 * How a save ended, as far as the field can know:
 *   saved       the server answered 2xx: the state is stored
 *   signed_out  the session has ended: the server answered 401, or the session
 *               read found no session, so nothing was sent; nothing was
 *               written either way
 *   no_profile  409: the user has no profile row yet; nothing was written
 *   refused     any other 4xx: turned away before any write
 *   not_saved   certainly not stored: no request went out because the session
 *               could not be confirmed (the read failed or gave no usable
 *               answer), or a 503 whose code says the route stopped before
 *               any write
 *   unknown     everything else: no answer was read (a timeout or the
 *               network), or another 5xx or status. The state may or may
 *               not have been stored.
 */
export type ResidenceSaveOutcome =
  | "saved"
  | "signed_out"
  | "no_profile"
  | "refused"
  | "not_saved"
  | "unknown";

/**
 * Saves the state: one PUT with the session's access token and `state` only
 * (`null` clears it). With no session nothing is sent. Never throws. The
 * outcome is read from the status, and for a 503 from its code too; no other
 * part of the answer is read.
 */
export async function saveResidence(
  read: () => Promise<SessionReadResult>,
  http: HouseholdHttp,
  state: string | null,
  timeoutMs: number = RESIDENCE_FETCH_TIMEOUT_MS
): Promise<ResidenceSaveOutcome> {
  let session: SessionReadResult;
  try {
    session = await read();
  } catch {
    // The session could not be read, so nothing was sent.
    return "not_saved";
  }
  try {
    const outcome = await withFetchTimeout(timeoutMs, (signal) =>
      householdCall(session, http, RESIDENCE_PATH, "PUT", { state }, signal)
    );
    if (outcome.kind === "session") return outcome.reason === "ended" ? "signed_out" : "not_saved";
    if (outcome.kind !== "answer") return "unknown";
    const status = outcome.status;
    if (status >= 200 && status <= 299) return "saved";
    if (status === 401) return "signed_out";
    if (status === 409) return "no_profile";
    if (status >= 400 && status <= 499) return "refused";
    const code = outcome.body.code;
    if (status === 503 && typeof code === "string" && RESIDENCE_NOT_WRITTEN_503_CODES.indexOf(code) >= 0) {
      return "not_saved";
    }
    return "unknown";
  } catch {
    // The request may have gone out before the throw.
    return "unknown";
  }
}

/**
 * What follows a save: whether the stored value is read again, and the
 * sentence to show; every outcome but "saved" is shown as a failure. Only an
 * unknown outcome reads again, since what the server now holds is then the
 * only way the field can show whether it changed; after every other outcome
 * the stored value is known (saved) or known to be unchanged. The read's
 * answer then decides the sentence (afterResidenceReload).
 */
export function afterResidenceSave(outcome: ResidenceSaveOutcome): { reload: boolean; notice: string } {
  switch (outcome) {
    case "saved":
      return { reload: false, notice: RESIDENCE_UI.saved };
    case "signed_out":
      return { reload: false, notice: RESIDENCE_UI.signedOut };
    case "no_profile":
      return { reload: false, notice: RESIDENCE_UI.noProfile };
    case "refused":
      return { reload: false, notice: RESIDENCE_UI.refused };
    case "not_saved":
      return { reload: false, notice: RESIDENCE_UI.notSaved };
    case "unknown":
      return { reload: true, notice: RESIDENCE_UI.unconfirmed };
    default: {
      // An outcome added without an answer here fails to compile.
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

/**
 * The sentence after a save whose outcome was unknown, once the stored value
 * was read again. `sent` is the state the save sent (null for clearing).
 * Confirmed only when the read answered and the stored value is now exactly
 * what was sent; a failed read, or any other stored value, keeps the
 * not-confirmed sentence, since the field still cannot say the save landed.
 */
export function afterResidenceReload(
  sent: string | null,
  reread: ResidenceLoad
): { confirmed: boolean; notice: string } {
  if (reread.kind === "ready" && reread.state === sent) {
    return { confirmed: true, notice: RESIDENCE_UI.saved };
  }
  return { confirmed: false, notice: RESIDENCE_UI.unconfirmed };
}
