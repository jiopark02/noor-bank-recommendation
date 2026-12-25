// =============================================================================
// How long the bank screens wait for the server. Client-safe: no server
// module is imported here.
//
// The dashboard and the money screen wait on the finance summary and the bank
// connection list, the bank-link buttons wait on a link token (a new
// connection's or a re-link's), and the money screen waits on a bank's
// removal. A request that never answers used to leave the screen on its
// loading state for good. Each of those requests now runs under one limit,
// after which it is aborted and the screen shows the error state it already
// has for a failed request — except a removal: one the limit cut off is not
// called a failure, since the route may still finish it, and the screen says
// it is taking longer than usual.
// =============================================================================

/**
 * The limit for the bank screens' requests to the finance summary, the
 * connection list, the two link-token routes and the removal route, in
 * milliseconds.
 *
 * It must be longer than the sum of the summary route's per-call waits for
 * Plaid's response headers. One connection makes its Plaid calls one after
 * another (the Item, every transactions page up to the adapter's page limit,
 * the recurring streams, the accounts, and the Item again), and the adapter's
 * per-call limit bounds each call's wait for the response headers; connections
 * are read side by side, so their number does not add to it. A connection read
 * again stays inside the same sum: the adapter starts another read only while
 * that read's calls still fit in it (BANK_READ_BUDGET_MS). The one call made
 * beside them, /transactions/sync, starts with the first and is waited for no
 * longer than one call's limit, so it adds nothing. That sum does not bound the
 * route: after the headers a call is limited only per idle gap while its body
 * arrives, and the route's own authentication and database reads have no limit
 * in code, so the margin this value adds over the sum leaves room for them
 * without bounding them. A test holds the relation, so raising the page limit
 * or the per-call limit without raising this turns it red.
 *
 * The connection list makes no Plaid call and has no wait bounded in code, so
 * it uses the same limit rather than a figure of its own. Each link-token route
 * makes one Plaid call, under the Plaid client's default limit, after its own
 * authentication and database reads; it uses the same limit too.
 *
 * The removal route revokes the bank's Item at Plaid with no limit of its own
 * and is allowed to run longer than this, so the screen can stop waiting while
 * the removal still goes through on the server.
 */
export const BANK_SCREEN_FETCH_TIMEOUT_MS = 150_000;

/**
 * Runs `run` with a signal that aborts after `timeoutMs`, and clears the timer
 * however `run` ends.
 *
 * Pass the signal to fetch and read the response body inside `run`: an abort
 * then cuts a body that stops arriving as well as a response that never
 * starts. The rejection is whatever fetch or the body read rejects with; the
 * caller's existing error handling decides what the screen shows.
 */
export async function withFetchTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
