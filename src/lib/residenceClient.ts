import type { SessionReadResult } from "./supabase-browser";
import { isResidenceState } from "./depositAccounts";
import { US_STATES, isUsStateCode } from "./residence";
import { householdCall, isOk, type HouseholdHttp } from "./householdClient";
import { withFetchTimeout } from "./screenFetchTimeout";

/**
 * The residence state field on the settings screen: what it offers, which
 * option shows as chosen, whether there is anything to save, the one request
 * that reads and the one that saves, and how a save ended. The screen only
 * lays these out. Client-safe: no server module is imported here, and nothing
 * here reads or writes browser storage.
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
 * not confirm and reads the stored value again.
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
 * How a save ended, as far as the field can know:
 *   saved    the server answered 2xx: the state is stored
 *   refused  the server answered 4xx: the request was turned away before any
 *            write, so the stored state is unchanged
 *   unknown  everything else: no answer was read, or a 5xx or another
 *            status. The state may or may not have been stored.
 */
export type ResidenceSaveOutcome = "saved" | "refused" | "unknown";

/**
 * Saves the state: one PUT with the session's access token and `state` only
 * (`null` clears it). With no session nothing is sent. Never throws; the
 * outcome is read from the status alone.
 */
export async function saveResidence(
  read: () => Promise<SessionReadResult>,
  http: HouseholdHttp,
  state: string | null,
  timeoutMs: number = RESIDENCE_FETCH_TIMEOUT_MS
): Promise<ResidenceSaveOutcome> {
  try {
    const session = await read();
    const outcome = await withFetchTimeout(timeoutMs, (signal) =>
      householdCall(session, http, RESIDENCE_PATH, "PUT", { state }, signal)
    );
    if (outcome.kind !== "answer") return "unknown";
    const status = outcome.status;
    if (status >= 200 && status <= 299) return "saved";
    if (status >= 400 && status <= 499) return "refused";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * What follows a save: whether the stored value is read again, and the
 * sentence to show. After an unknown outcome it is read again, since what
 * the server now holds is the only way the field can show whether it changed.
 */
export function afterResidenceSave(outcome: ResidenceSaveOutcome): { reload: boolean; notice: string } {
  if (outcome === "saved") return { reload: false, notice: RESIDENCE_UI.saved };
  if (outcome === "refused") return { reload: false, notice: RESIDENCE_UI.refused };
  return { reload: true, notice: RESIDENCE_UI.unconfirmed };
}
