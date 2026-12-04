"use client";

import { useEffect, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import {
  loadSharedAccounts,
  sharedAccountsView,
  type SharedAccountsView,
} from "@/lib/sharedAccountsClient";

/**
 * The accounts and balances other household members share with the caller,
 * inside the dashboard's household row. It makes its own request to GET
 * /api/household/shared-accounts, holds its own state and takes no props, so
 * its load or failure reaches nothing else on the row. What it shows is
 * decided in src/lib/sharedAccountsClient.ts.
 *
 * While loading, and when nothing is shared with the caller, it renders
 * nothing. A failed load shows one sentence. Otherwise the list is folded
 * into one line with no amount, which opens it. A bank that could not be
 * read, or that was read and has no account, shows a sentence under its
 * name. It shows no total, writes nothing to browser storage and never signs
 * anyone out.
 */
export default function SharedAccounts() {
  const [view, setView] = useState<SharedAccountsView>({ kind: "loading" });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadSharedAccounts(
      () => readSession(undefined, "dashboard-mount"),
      browserHouseholdHttp
    ).then((owners) => {
      if (!cancelled) setView(sharedAccountsView(owners));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (view.kind === "loading" || view.kind === "nothing") return null;

  if (view.kind === "unavailable") {
    return <p className="text-[14px] text-ui-muted">{view.text}</p>;
  }

  return (
    <section aria-label={view.title}>
      <button
        type="button"
        onClick={() => setOpen((was) => !was)}
        aria-expanded={open}
        className="flex w-full min-h-[44px] items-center justify-between gap-3 text-left text-[15px] text-ui-ink"
      >
        <span>{view.folded}</span>
        <svg
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </button>
      {open &&
        view.owners.map((owner) => (
          <div key={owner.key} className="mt-2">
            <p className="text-[13px] text-ui-muted">{owner.owner}</p>
            {owner.banks.map((bank) => (
              <div key={bank.key} className="mt-2">
                <p className="text-[14px] text-ui-ink">{bank.bank}</p>
                {bank.unreadable !== null && (
                  <p className="text-[14px] text-ui-muted">{bank.unreadable}</p>
                )}
                {bank.empty !== null && (
                  <p className="text-[14px] text-ui-muted">{bank.empty}</p>
                )}
                {bank.accounts.map((account) => (
                  <div key={account.key} className="flex items-start justify-between py-1">
                    <div className="min-w-0">
                      <p className="truncate text-[14px] text-ui-ink">{account.name}</p>
                      <p className="text-[13px] text-ui-muted">{account.detail}</p>
                    </div>
                    <div className="ml-3 shrink-0 text-right">
                      <p className="text-[14px] text-ui-ink ui-amount">{account.current}</p>
                      <p className="text-[13px] text-ui-muted">{account.available}</p>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
    </section>
  );
}
