import type { SessionReadResult } from "@/lib/supabase-browser";
import type { FetchStringHeaders } from "@/lib/supabaseAuthHeaders";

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

/**
 * Reads the session through the given reader and decides. A reader that
 * rejects holds as well, so the caller never sends on a failed read.
 */
export async function resolveChatRequestAuth(
  read: () => Promise<SessionReadResult>
): Promise<ChatRequestAuth> {
  let result: SessionReadResult;
  try {
    result = await read();
  } catch {
    return HOLD;
  }
  return decideChatRequestAuth(result);
}

export type ChatHistoryOutcome =
  | { kind: "loaded"; rows: unknown[] }
  | { kind: "failed"; message: string };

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
 * 200 with an empty array, so a failure is never drawn as one.
 */
export async function readChatHistory(
  fetchHistory: () => Promise<{ status: number; body: () => Promise<unknown> }>
): Promise<ChatHistoryOutcome> {
  try {
    const response = await fetchHistory();
    if (response.status !== 200) {
      return HISTORY_FAILED;
    }
    const body = await response.body();
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return HISTORY_FAILED;
    }
    const rows = (body as { messages?: unknown }).messages;
    if (!Array.isArray(rows)) {
      return HISTORY_FAILED;
    }
    return { kind: "loaded", rows };
  } catch {
    return HISTORY_FAILED;
  }
}
