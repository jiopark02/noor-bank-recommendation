import { useCallback, useEffect, useRef, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import { loadSharedAccounts } from "@/lib/sharedAccountsClient";
import type { SharedLoad } from "@/app/plan/planSheet";

/**
 * Wraps `start` so that a call while an earlier read is still running starts
 * nothing. Returns whether this call started a read.
 */
export function oneReadAtATime(start: () => Promise<void>): () => boolean {
  let running = false;
  return () => {
    if (running) return false;
    running = true;
    void start().then(
      () => {
        running = false;
      },
      () => {
        running = false;
      }
    );
    return true;
  };
}

/**
 * The plan screen's read of the accounts other household members share with
 * the signed-in user, through the dashboard list's loader.
 *
 * It reads only while `active` is true: the screen passes true only while
 * its summary answer is loaded, so nothing is read while the summary loads,
 * after it failed, or when the user has no bank. Each time `active` turns
 * true it reads once; the summary's retry passes through loading, so a retry
 * reads the shared accounts again too. While inactive the answer is reset to
 * loading, so an answer from an earlier load is never shown beside a new
 * summary. An answer that arrives after `active` has turned false, or after
 * the screen has gone, is dropped. Its answer only decides whether the scope
 * choice is drawn and what the second scope adds; a failed or slow read holds
 * back nothing else. Nothing is written to browser storage or logged.
 *
 * `retry` reads the shared accounts again, and nothing else: it starts a read
 * only while `active` is true and no read of the same run is running, and
 * the answer goes back to loading until the new read answers.
 */
export function usePlanSharedAccounts(active: boolean): { shared: SharedLoad; retry: () => void } {
  const [shared, setShared] = useState<SharedLoad>({ kind: "loading" });
  // The current run's retry; replaced each time the read starts, and a retry
  // of a run that has ended starts nothing.
  const retryRun = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!active) {
      setShared({ kind: "loading" });
      return;
    }
    let cancelled = false;
    const read = oneReadAtATime(() =>
      loadSharedAccounts(() => readSession(undefined, "plan-mount"), browserHouseholdHttp).then((owners) => {
        if (!cancelled) setShared({ kind: "loaded", owners });
      })
    );
    read();
    retryRun.current = () => {
      if (!cancelled && read()) setShared({ kind: "loading" });
    };
    return () => {
      cancelled = true;
    };
  }, [active]);

  const retry = useCallback(() => retryRun.current(), []);

  return { shared, retry };
}
