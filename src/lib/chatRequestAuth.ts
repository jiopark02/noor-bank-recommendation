import type { SessionReadResult } from "@/lib/supabase-browser";
import type { FetchStringHeaders } from "@/lib/supabaseAuthHeaders";
import {
  PROTECTED_SESSION_RETRY,
  retryUntilAnswered,
  shouldRetrySessionRead,
  type RetryPlan,
} from "@/lib/sessionFlow";

/**
 * The chat screen's request decisions, kept free of React and of the browser
 * client so they run in tests. Both chat requests (sending a message and
 * reading the earlier ones) go out only with a session's access token; a read
 * that gives none holds the request and shows a notice. Nothing here signs
 * anyone out: a read that did not answer can come from a valid session, and
 * the page's own mount read is what decides a sign-out.
 */

export const CHAT_SIGN_IN_UNCONFIRMED_MESSAGE =
  "We couldn't confirm your sign-in. Please reload the page and try again.";

export const CHAT_HISTORY_LOAD_FAILED_MESSAGE =
  "We couldn't load your earlier messages. Reload the page to try again.";

export type ChatRequestAuth =
  | { kind: "send"; authorization: FetchStringHeaders }
  | { kind: "hold"; message: string };

const HOLD: ChatRequestAuth = {
  kind: "hold",
  message: CHAT_SIGN_IN_UNCONFIRMED_MESSAGE,
};

/**
 * Only a session carrying an access token sends. No session, a read that did
 * not answer (timed out, errored, client not configured) and a session with
 * no token all hold. The header has the shape the request builders expect,
 * `{ Authorization: "Bearer <token>" }`.
 */
export function decideChatRequestAuth(read: SessionReadResult): ChatRequestAuth {
  if (read.status !== "session") {
    return HOLD;
  }
  const token = read.session.access_token;
  if (typeof token !== "string" || token.length === 0) {
    return HOLD;
  }
  return { kind: "send", authorization: { Authorization: `Bearer ${token}` } };
}

/** How the chat retries a session read that did not answer. */
export type ChatSessionRetry = {
  plan: RetryPlan;
  sleep: (ms: number) => Promise<void>;
  isCancelled: () => boolean;
};

const SINGLE_READ: ChatSessionRetry = {
  plan: { timeoutsMs: [PROTECTED_SESSION_RETRY.timeoutsMs[0]], gapsMs: [] },
  sleep: () => Promise.resolve(),
  isCancelled: () => false,
};

const READ_THREW: SessionReadResult = {
  status: "unavailable",
  reason: "error",
  elapsedMs: 0,
};

/**
 * Reads the session through the given reader and decides. With `retry`, a
 * read that did not answer is asked again under its plan, the way the signed-in
 * pages read on mount; a clean "none" is not retried. A reader that rejects
 * counts as a read that did not answer. When the attempts end without a
 * session, or the caller cancels them, the request holds, so the caller never
 * sends on a failed read. Without `retry` the reader is asked once.
 */
export async function resolveChatRequestAuth(
  read: (timeoutMs: number, attempt: number) => Promise<SessionReadResult>,
  retry: ChatSessionRetry = SINGLE_READ
): Promise<ChatRequestAuth> {
  const safeRead = async (
    timeoutMs: number,
    attempt: number
  ): Promise<SessionReadResult> => {
    try {
      return await read(timeoutMs, attempt);
    } catch {
      return READ_THREW;
    }
  };
  const result = await retryUntilAnswered(
    safeRead,
    shouldRetrySessionRead,
    retry.plan,
    { sleep: retry.sleep, isCancelled: retry.isCancelled }
  );
  return decideChatRequestAuth(result);
}

export type ChatHistoryOutcome =
  | { kind: "loaded"; rows: unknown[] }
  | { kind: "failed"; message: string };

/**
 * Why a history read failed: the HTTP status when it was not 200, a body that
 * was not JSON, a JSON body without a messages array, or a request that never
 * produced a response.
 */
export type ChatHistoryFailure =
  | { kind: "status"; status: number }
  | { kind: "not-json" }
  | { kind: "shape" }
  | { kind: "network" };

const HISTORY_FAILED: ChatHistoryOutcome = {
  kind: "failed",
  message: CHAT_HISTORY_LOAD_FAILED_MESSAGE,
};

/**
 * Reads the earlier messages through `fetchHistory`, which returns the HTTP
 * status and the parsed body (and may throw). Only a 200 whose body carries a
 * `messages` array is loaded; every other status, a body without that array,
 * a body that is not JSON and a request that throws are a failure, on which
 * the caller keeps the messages it already shows. An empty conversation is a
 * 200 with an empty array, so a failure is never drawn as one. `onFailure`
 * is told why, once per failure.
 */
export async function readChatHistory(
  fetchHistory: () => Promise<{ status: number; body: () => Promise<unknown> }>,
  onFailure: (failure: ChatHistoryFailure) => void = () => {}
): Promise<ChatHistoryOutcome> {
  const fail = (failure: ChatHistoryFailure): ChatHistoryOutcome => {
    onFailure(failure);
    return HISTORY_FAILED;
  };
  let response: { status: number; body: () => Promise<unknown> };
  try {
    response = await fetchHistory();
  } catch {
    return fail({ kind: "network" });
  }
  if (response.status !== 200) {
    return fail({ kind: "status", status: response.status });
  }
  let body: unknown;
  try {
    body = await response.body();
  } catch {
    return fail({ kind: "not-json" });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return fail({ kind: "shape" });
  }
  const rows = (body as { messages?: unknown }).messages;
  if (!Array.isArray(rows)) {
    return fail({ kind: "shape" });
  }
  return { kind: "loaded", rows };
}

/**
 * The console line for a failed history read. It names the kind of failure
 * and, for a status, the status code as an integer; it never carries the
 * body, a token or a header.
 */
export function chatHistoryFailureLogLine(failure: ChatHistoryFailure): string {
  if (failure.kind === "status") {
    const status = Number.isInteger(failure.status)
      ? String(failure.status)
      : "invalid";
    return `[chat] history load failed reason=status status=${status}`;
  }
  return `[chat] history load failed reason=${failure.kind}`;
}

/**
 * The list after a history read: the loaded rows, then every message on
 * screen that was not there when the read started (a sent message, its
 * answer, a crisis notice), in their order. Messages that were there at the
 * start are replaced by the loaded rows, and a kept message whose id the
 * loaded rows already carry is not drawn twice.
 */
export function mergeLoadedHistory<T extends { id: string }>(
  loaded: readonly T[],
  current: readonly T[],
  idsAtStart: ReadonlySet<string>
): T[] {
  const loadedIds = new Set(loaded.map((m) => m.id));
  const kept = current.filter(
    (m) => !idsAtStart.has(m.id) && !loadedIds.has(m.id)
  );
  return [...loaded, ...kept];
}

/**
 * Whether a history read's notice may still be shown: only while no send has
 * started since the read began. A send clears the notice row and sets its own,
 * which a late history notice must not replace.
 */
export function historyNoticeStillApplies(
  sendsAtStart: number,
  sendsNow: number
): boolean {
  return sendsAtStart === sendsNow;
}
