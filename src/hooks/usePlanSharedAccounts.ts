import { useEffect, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import { loadSharedAccounts } from "@/lib/sharedAccountsClient";
import type { SharedLoad } from "@/app/plan/planSheet";

/**
 * The plan screen's one read of the accounts other household members share
 * with the signed-in user, through the dashboard list's loader. It runs once
 * when the screen mounts, beside the summary read and apart from it: its
 * answer only decides whether the scope choice is drawn and what the second
 * scope adds, and a failed or slow read holds back nothing else. An answer
 * that arrives after the screen has gone is dropped. Nothing is written to
 * browser storage or logged.
 */
export function usePlanSharedAccounts(): SharedLoad {
  const [shared, setShared] = useState<SharedLoad>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    void loadSharedAccounts(() => readSession(undefined, "plan-mount"), browserHouseholdHttp).then((owners) => {
      if (!cancelled) setShared({ kind: "loaded", owners });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return shared;
}
