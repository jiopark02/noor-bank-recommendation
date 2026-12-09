import { useEffect, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import { loadSharedAccounts } from "@/lib/sharedAccountsClient";
import type { SharedLoad } from "@/app/plan/planSheet";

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
 */
export function usePlanSharedAccounts(active: boolean): SharedLoad {
  const [shared, setShared] = useState<SharedLoad>({ kind: "loading" });

  useEffect(() => {
    if (!active) {
      setShared({ kind: "loading" });
      return;
    }
    let cancelled = false;
    void loadSharedAccounts(() => readSession(undefined, "plan-mount"), browserHouseholdHttp).then((owners) => {
      if (!cancelled) setShared({ kind: "loaded", owners });
    });
    return () => {
      cancelled = true;
    };
  }, [active]);

  return shared;
}
