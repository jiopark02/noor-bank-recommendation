// =============================================================================
// The steps of removing a bank from the money screen. Pure, so the rules are
// executed by tests rather than read from page source:
//   - A removal request goes out only from the confirm step, and only for
//     the bank being confirmed: the confirm step takes no bank of its own, so
//     no control can send a request for a bank that was not asked about.
//   - While a removal runs, nothing else starts: asking about another bank,
//     cancelling and confirming again all leave the steps as they are, and
//     the screen locks its other bank controls on removeLocked.
//   - A removal that did not answer as done is checked against the list read
//     again: a bank no longer listed was removed after all, and the screen
//     says so, by name, instead of keeping the failure sentence. One the
//     screen stopped waiting for is never called failed: it may still finish.
// =============================================================================

/**
 *   idle       - no removal asked for
 *   confirming - the user asked to remove this bank; waiting for Confirm
 *   removing   - the removal request for this bank is running
 */
export type RemoveFlow =
  | { kind: "idle" }
  | { kind: "confirming"; itemId: string }
  | { kind: "removing"; itemId: string };

export const REMOVE_IDLE: RemoveFlow = { kind: "idle" };

/** Ask to remove a bank: the confirm step for it. Nothing changes while a removal runs. */
export function removeFlowAsk(flow: RemoveFlow, itemId: string): RemoveFlow {
  return flow.kind === "removing" ? flow : { kind: "confirming", itemId };
}

/** Leave the confirm step. A running removal is not cancelled. */
export function removeFlowCancel(flow: RemoveFlow): RemoveFlow {
  return flow.kind === "removing" ? flow : REMOVE_IDLE;
}

/**
 * Confirm the bank being asked about. `request` is the one bank to send a
 * removal request for, or null when there is none to send: nothing was being
 * confirmed, or a removal already runs.
 */
export function removeFlowConfirm(flow: RemoveFlow): { next: RemoveFlow; request: string | null } {
  if (flow.kind !== "confirming") return { next: flow, request: null };
  return { next: { kind: "removing", itemId: flow.itemId }, request: flow.itemId };
}

/** The removal ended, whatever its answer. */
export function removeFlowDone(): RemoveFlow {
  return REMOVE_IDLE;
}

/** True while a removal runs: every other bank control is locked. */
export function removeLocked(flow: RemoveFlow): boolean {
  return flow.kind === "removing";
}

/**
 * Said when a removal that did not answer as done turns out to have gone
 * through, and the removed bank has no name to give.
 */
export const BANK_REMOVED = "This bank was removed.";

/**
 * Said when the screen stopped waiting for a removal (its limit ran out) and
 * the bank cannot be shown to be gone: the route may still finish it, so it
 * is not called a failure. The screen does not read the list again by itself
 * after this, so the sentence asks only for what the user can do: leave the
 * screen and come back, which reads the list again when the screen mounts.
 */
export const REMOVE_STILL_RUNNING =
  "This is taking longer than usual. Leave this screen and come back in a few minutes to see whether it finished.";

/**
 * "Chase was removed.", naming the bank the user confirmed; BANK_REMOVED when
 * it has no name (null, not a string, or blank).
 */
export function bankRemovedLine(institutionName: unknown): string {
  return typeof institutionName === "string" && institutionName.trim() !== ""
    ? `${institutionName.trim()} was removed.`
    : BANK_REMOVED;
}

/** What the removal request itself reported, beside the list read again. */
export interface RemoveFailureContext {
  /** The confirmed bank's name, taken from its row before the request went out. */
  institutionName?: unknown;
  /** True when the screen's limit cut the request off before any answer was read. */
  timedOut?: boolean;
}

/**
 * The line about a removal that did not answer as done. This is the one place
 * that decides it. `relisted` is the connection list read again after it:
 * null when that read failed. A request that ended without an answer may
 * still have gone through on the server, so:
 *   - the list read again holds no row for the bank: it was removed, say so,
 *     with its name (bankRemovedLine);
 *   - otherwise (the bank is still listed, the list could not be read, or a
 *     row in it has no item id to compare), a request the screen's limit cut
 *     off may still finish: REMOVE_STILL_RUNNING, never a failure;
 *   - otherwise the server answered, and its sentence (or the fallback) stays.
 * The answer comes only from the list passed in, never from what the screen
 * last drew. A caller tells "removed" from the other lines by comparing with
 * bankRemovedLine of the same name.
 */
export function removeFailureNotice(
  itemId: string,
  failureMessage: string | null,
  relisted: ReadonlyArray<unknown> | null,
  context: RemoveFailureContext = {}
): string | null {
  const notGone = context.timedOut === true ? REMOVE_STILL_RUNNING : failureMessage;
  if (relisted === null) return notGone;
  let readable = true;
  let listed = false;
  for (let i = 0; i < relisted.length; i++) {
    const row = relisted[i];
    const rowItemId =
      row !== null && typeof row === "object" ? (row as { itemId?: unknown }).itemId : undefined;
    if (typeof rowItemId !== "string") readable = false;
    else if (rowItemId === itemId) listed = true;
  }
  if (listed || !readable) return notGone;
  return bankRemovedLine(context.institutionName);
}

/**
 * The name of the bank `itemId` in the list the screen drew, read before its
 * removal goes out (the row goes with the removal). null when it is not
 * listed or has no name.
 */
export function removedBankName(
  connections: ReadonlyArray<{ itemId: string; institutionName?: unknown }>,
  itemId: string
): string | null {
  for (let i = 0; i < connections.length; i++) {
    if (connections[i].itemId !== itemId) continue;
    const name = connections[i].institutionName;
    return typeof name === "string" && name.trim() !== "" ? name : null;
  }
  return null;
}

/** The bank in the confirm step or being removed, for its row's controls. */
export function removeFlowItem(flow: RemoveFlow): string | null {
  return flow.kind === "idle" ? null : flow.itemId;
}
