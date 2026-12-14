/**
 * How the dashboard's read of the money figures treats what it already shows,
 * and what it does with an answer. Pure: no state, no clock, no request. The
 * page holds the state and the request; this module decides, so the decisions
 * are executed by tests without a screen.
 *
 * Two modes:
 *   loud  - the first read of a visit and every read the page starts itself.
 *           What was shown is dropped first, so nothing from an earlier read
 *           is drawn while this one runs or after it fails.
 *   quiet - a read made to bring the figures up to date after something on
 *           the screen changed them (a saved safety floor). What is shown
 *           stays until the new answer replaces it, so the screen keeps its
 *           place; "quiet" is about the loading state only.
 */
export type MoneyLoadMode = "loud" | "quiet";

/** What a read does before its request: whether what is shown is dropped first. */
export function moneyLoadStart(mode: MoneyLoadMode): { dropPrevious: boolean } {
  return { dropPrevious: mode === "loud" };
}

/**
 * How one read ended:
 *   loaded         the summary answered and its figures could be read
 *   no_connection  the summary answered that the user has no active bank
 *   failed         anything else; `message` is what a loud read shows
 */
export type MoneyLoadResult =
  | { kind: "loaded" }
  | { kind: "no_connection" }
  | { kind: "failed"; message: string };

/**
 * What the page does with a read's result:
 *   ignore         a later read was started since: nothing of this one is used
 *   replace        the new figures replace what is shown
 *   no_connection  the no-bank state replaces what is shown
 *   screen_error   the whole money area becomes the failed state
 *   keep_previous  what is shown stays exactly as it is
 * `figuresCurrent` tells the caller that asked for the read whether the screen
 * now follows the latest state: false only when the read failed. A read that
 * was superseded counts as current, since the later read answers for the
 * screen.
 */
export type MoneyLoadStep =
  | { kind: "ignore"; figuresCurrent: true }
  | { kind: "replace"; figuresCurrent: true }
  | { kind: "no_connection"; figuresCurrent: true }
  | { kind: "screen_error"; message: string; figuresCurrent: false }
  | { kind: "keep_previous"; figuresCurrent: false };

/**
 * Decides what a result does to the screen.
 *
 * Only the answer of the read started last is used: an earlier read that
 * answers late changes nothing, whatever it says and whatever its mode.
 * An answer that could be read is shown the same way in both modes, a change
 * in a bank's state included, and so is the answer that no bank is connected.
 * Only a failure differs: a loud read becomes the failed state, a quiet one
 * leaves what is shown untouched and never raises the screen-wide error.
 */
export function moneyLoadStep(
  mode: MoneyLoadMode,
  isLatest: boolean,
  result: MoneyLoadResult
): MoneyLoadStep {
  if (!isLatest) return { kind: "ignore", figuresCurrent: true };
  if (result.kind === "loaded") return { kind: "replace", figuresCurrent: true };
  if (result.kind === "no_connection") return { kind: "no_connection", figuresCurrent: true };
  if (mode === "quiet") return { kind: "keep_previous", figuresCurrent: false };
  return { kind: "screen_error", message: result.message, figuresCurrent: false };
}
