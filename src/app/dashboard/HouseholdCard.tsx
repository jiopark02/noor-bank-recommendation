"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import SharePrompt from "@/app/settings/household/SharePrompt";
import SharedAccounts from "./SharedAccounts";
import { readSession } from "@/lib/supabase-browser";
import { HOUSEHOLD_UI } from "@/lib/householdCopy";
import {
  browserHouseholdHttp,
  householdRowView,
  loadHouseholdCard,
  type HouseholdCardView,
} from "@/lib/householdClient";

/**
 * The dashboard's household block, in the same line-bordered frame and under
 * the same kind of title as the blocks above it: who is in the caller's
 * household, the
 * Manager's open invite, and one link to the household screen, where
 * inviting and leaving happen. It reads GET /api/household through
 * loadHouseholdCard (src/lib/householdClient.ts) and nothing else, holds its
 * own state, and takes no props, so its load, failure or delay reaches no
 * other block. What the row says is householdRowView's. This file shows no
 * amounts itself, never signs anyone out, and writes nothing to browser
 * storage: a session that has ended shows the row as unavailable, and the
 * page decides about the session. Inside it, when the household has two
 * people, SharePrompt makes its own request to GET /api/household/sharing
 * and asks whether to share a bank with the other member; it renders nothing
 * until there is a question, and inside this frame it draws none of its own
 * (framed={false}). SharedAccounts makes its own request to GET
 * /api/household/shared-accounts and shows, folded into one line, the
 * accounts the other member shares with the caller; it renders nothing when
 * nothing is shared. Each sits in a wrapper that only spaces it from what is
 * above; a wrapper whose child rendered nothing is empty, and the frame's
 * `[&>div:empty]:hidden` hides it, so it leaves no space. The row and the
 * pending invite are never empty, so only those wrappers can be hidden.
 */
export default function HouseholdCard() {
  const [view, setView] = useState<HouseholdCardView>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    void loadHouseholdCard(
      () => readSession(undefined, "dashboard-mount"),
      browserHouseholdHttp
    ).then((next) => {
      if (!cancelled) setView(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const row = householdRowView(view);

  return (
    <div className="w-full rounded-ui-lg border border-ui-line px-4 py-4 font-ui [&>div:empty]:hidden">
      <h2 className="font-display text-[20px] text-ui-ink">{HOUSEHOLD_UI.title}</h2>

      {(row.kind === "loading" || row.kind === "unavailable") && (
        <p role={row.kind === "loading" ? "status" : undefined} className="mt-2 text-[15px] text-ui-muted">
          {row.line}
        </p>
      )}

      {(row.kind === "alone" || row.kind === "pair") && (
        <div className="mt-1 flex min-h-[44px] items-center justify-between gap-3">
          <p className="text-[15px] text-ui-ink">{row.line}</p>
          <Link
            href={row.link.href}
            className={
              row.kind === "alone" && row.pending === null
                ? "inline-flex min-h-[44px] shrink-0 items-center rounded-ui-lg bg-ui-ink px-4 text-[15px] text-white"
                : "inline-flex min-h-[44px] shrink-0 items-center text-[15px] text-ui-ink underline underline-offset-2"
            }
          >
            {row.link.label}
          </Link>
        </div>
      )}

      {row.kind === "alone" && row.pending !== null && (
        <div className="mt-1">
          <p className="text-[14px] text-ui-ink">{row.pending.line}</p>
          <p className="text-[13px] text-ui-muted">
            {HOUSEHOLD_UI.expiresPrefix} {new Date(row.pending.expiresAt).toLocaleString()}
          </p>
        </div>
      )}

      {view.kind === "ready" && (
        <>
          {!view.showInviteLink && (
            <div className="mt-4">
              <SharePrompt refreshKey={0} framed={false} />
            </div>
          )}

          {!view.showInviteLink && (
            <div className="mt-4">
              <SharedAccounts />
            </div>
          )}
        </>
      )}
    </div>
  );
}
