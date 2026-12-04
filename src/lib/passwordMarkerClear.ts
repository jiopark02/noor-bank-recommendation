/**
 * The browser side of POST /api/auth/clear-password-marker, called by the
 * password reset screen after the new password is written and before the
 * recovery session ends.
 *
 * That session is the only one this call can use, and it ends right after, so
 * a passing network failure would leave the mark for good. One more attempt is
 * made, only when the first got no answer, ran past its time limit, or got a
 * 5xx; a 4xx is not retried, since the same request would be refused again.
 * Each attempt is cut off after MARKER_CLEAR_ATTEMPT_TIMEOUT_MS.
 *
 * It never throws and never changes the reset's outcome: the password has
 * already changed. A failure writes one line naming its cause (a status, a
 * timeout, a network failure, no token), never the token.
 */

export const MARKER_CLEAR_PATH = "/api/auth/clear-password-marker";
export const MARKER_CLEAR_ATTEMPT_TIMEOUT_MS = 5000;

export type MarkerClearFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; signal: AbortSignal }
) => Promise<{ status: number }>;

export type MarkerClearDeps = {
  fetch: MarkerClearFetch;
  /** Defaults to MARKER_CLEAR_ATTEMPT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Defaults to console.warn. */
  log?: (line: string) => void;
};

export type MarkerClearOutcome = "cleared" | "failed";

type Attempt =
  | { kind: "answered"; status: number }
  | { kind: "timeout" }
  | { kind: "network" };

async function attempt(accessToken: string, deps: MarkerClearDeps): Promise<Attempt> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deps.timeoutMs ?? MARKER_CLEAR_ATTEMPT_TIMEOUT_MS);
  try {
    const response = await deps.fetch(MARKER_CLEAR_PATH, {
      method: "POST",
      headers: { Authorization: "Bearer " + accessToken },
      signal: controller.signal,
    });
    return { kind: "answered", status: response.status };
  } catch {
    return timedOut ? { kind: "timeout" } : { kind: "network" };
  } finally {
    clearTimeout(timer);
  }
}

function isSuccess(result: Attempt): boolean {
  return result.kind === "answered" && result.status >= 200 && result.status < 300;
}

function isWorthRetrying(result: Attempt): boolean {
  if (result.kind !== "answered") return true;
  return result.status >= 500;
}

function causeOf(result: Attempt): string {
  return result.kind === "answered" ? "status_" + result.status : result.kind;
}

export async function clearPasswordMarker(
  accessToken: string | null,
  deps: MarkerClearDeps
): Promise<MarkerClearOutcome> {
  const log = deps.log ?? ((line: string) => console.warn(line));
  if (!accessToken) {
    log("[password-marker] outcome=failed cause=no_token");
    return "failed";
  }

  let result = await attempt(accessToken, deps);
  if (isSuccess(result)) return "cleared";
  if (isWorthRetrying(result)) {
    result = await attempt(accessToken, deps);
    if (isSuccess(result)) return "cleared";
  }
  log("[password-marker] outcome=failed cause=" + causeOf(result));
  return "failed";
}
