import { useCallback, useEffect, useState } from "react";
import { buildJsonAuthorizedHeaders } from "@/lib/supabaseAuthHeaders";
import { getSupabaseBearerHeaders } from "@/lib/supabase-browser";
import { browserTimeZone, createRequestGate } from "@/lib/bankSummaryView";
import {
  BANK_SCREEN_FETCH_TIMEOUT_MS,
  withFetchTimeout,
} from "@/lib/screenFetchTimeout";
import { planSummaryAnswer, type PlanSummaryAnswer } from "@/lib/planView";

/**
 *   loading - no answer yet
 *   none    - the user has no active bank connection
 *   failed  - the summary could not be read; offer a retry
 *   loaded  - an answer arrived, for a request that carried `timeZone`
 */
export type PlanSummaryState =
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "failed" }
  | (Extract<PlanSummaryAnswer, { kind: "loaded" }> & { timeZone: string | null });

/**
 * The plan screen's one read of the finance summary, for the signed-in user
 * only. The request carries the session's bearer token and the browser's time
 * zone, nothing else; the same zone is kept with the answer, so the screen's
 * dates are read on the calendar the server counted in. It runs under the
 * bank screens' limit, its body read
 * included, so an answer that never comes ends as a failure. Only the latest
 * request writes state: an earlier one that answers late, or one that answers
 * after the screen has gone, is dropped. Nothing is written to browser
 * storage or logged.
 */
export function usePlanSummary(): { state: PlanSummaryState; retry: () => void } {
  const [state, setState] = useState<PlanSummaryState>({ kind: "loading" });
  const [requestGate] = useState(createRequestGate);

  const load = useCallback(async () => {
    const token = requestGate.begin();
    let next: PlanSummaryState;
    try {
      const headers = buildJsonAuthorizedHeaders(await getSupabaseBearerHeaders());
      const timeZone = browserTimeZone();
      const answer = await withFetchTimeout(
        BANK_SCREEN_FETCH_TIMEOUT_MS,
        async (signal) => {
          const response = await fetch("/api/finance/summary", {
            method: "POST",
            headers,
            body: JSON.stringify({ timeZone }),
            signal,
          });
          const body: unknown = await response.json().catch(() => null);
          return planSummaryAnswer(response.ok, body);
        }
      );
      next = answer.kind === "loaded" ? { ...answer, timeZone } : answer;
    } catch {
      next = { kind: "failed" };
    }
    if (!requestGate.isCurrent(token)) return;
    setState(next);
  }, [requestGate]);

  useEffect(() => {
    load();
    // A request still running when the screen goes answers into nothing.
    return () => {
      requestGate.begin();
    };
  }, [load, requestGate]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    load();
  }, [load]);

  return { state, retry };
}
