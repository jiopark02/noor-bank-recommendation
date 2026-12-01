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
//     says so instead of keeping the failure sentence.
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

/** Said when a removal that did not answer as done turns out to have gone through. */
export const BANK_REMOVED = "This bank was removed.";

/**
 * The line under the bank list after a removal that did not answer as done.
 * `relisted` is the connection list read again after it: null when that read
 * failed. A request that ended without an answer may still have gone through
 * on the server, so:
 *   - the list read again holds no row for the bank: it was removed, say so;
 *   - the bank is still listed, or the list could not be read, or a row in it
 *     has no item id to compare: the server's (or the fallback) sentence stays.
 * The answer comes only from the list passed in, never from what the screen
 * last drew.
 */
export function removeFailureNotice(
  itemId: string,
  failureMessage: string | null,
  relisted: ReadonlyArray<unknown> | null
): string | null {
  if (relisted === null) return failureMessage;
  let readable = true;
  let listed = false;
  for (let i = 0; i < relisted.length; i++) {
    const row = relisted[i];
    const rowItemId =
      row !== null && typeof row === "object" ? (row as { itemId?: unknown }).itemId : undefined;
    if (typeof rowItemId !== "string") readable = false;
    else if (rowItemId === itemId) listed = true;
  }
  if (listed || !readable) return failureMessage;
  return BANK_REMOVED;
}

/** The bank in the confirm step or being removed, for its row's controls. */
export function removeFlowItem(flow: RemoveFlow): string | null {
  return flow.kind === "idle" ? null : flow.itemId;
}
