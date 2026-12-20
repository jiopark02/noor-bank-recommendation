import { useCallback, useEffect, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import { browserTimeZone, createRequestGate } from "@/lib/bankSummaryView";
import { loadDepositAccounts, type DepositLoad } from "@/lib/depositAccountsClient";

/**
 * The deposit account screen's one read of the comparison, for the signed-in
 * user only. It reads once when the screen mounts and again only when the
 * user presses the retry button of a failed comparison (a sign-in that could
 * not be confirmed is retried by reloading the page, not through this hook):
 * each read is a full read of the user's
 * banks, so nothing reads on a timer. Only the latest read writes state; an
 * earlier one that answers late, or one that answers after the screen has
 * gone, is dropped. `load` is null while a read runs. Nothing is written to
 * browser storage or logged.
 */
export function useDepositAccounts(): { load: DepositLoad | null; retry: () => void } {
  const [load, setLoad] = useState<DepositLoad | null>(null);
  const [requestGate] = useState(createRequestGate);

  const run = useCallback(async () => {
    const token = requestGate.begin();
    const next = await loadDepositAccounts(
      () => readSession(undefined, "plan-mount"),
      browserHouseholdHttp,
      browserTimeZone()
    );
    if (!requestGate.isCurrent(token)) return;
    setLoad(next);
  }, [requestGate]);

  useEffect(() => {
    void run();
    // A read still running when the screen goes answers into nothing.
    return () => {
      requestGate.begin();
    };
  }, [run, requestGate]);

  const retry = useCallback(() => {
    setLoad(null);
    void run();
  }, [run]);

  return { load, retry };
}
