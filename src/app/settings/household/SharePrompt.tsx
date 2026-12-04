"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { HOUSEHOLD_UI } from "@/lib/householdCopy";
import {
  afterShareAnswer,
  answerShare,
  browserHouseholdHttp,
  createLatestOnly,
  loadSharing,
  shareNoticeFor,
  sharePromptLines,
  sharingSettingsLines,
  type ShareNotice,
  type SharingData,
} from "@/lib/householdClient";

/**
 * Asks once per bank connection and person whether to share that bank with
 * the other member of the household. It reads GET /api/household/sharing and
 * answers through PUT on the same path (src/lib/householdClient.ts), holds its
 * own state, and takes refreshKey, which a screen changes to make it read
 * again (after a new bank is connected, say), and `framed`. Every screen but
 * the dashboard leaves `framed` out and gets the prompt's own frame (border,
 * padding and the space under it); the dashboard's household card, which is
 * already framed, passes false and the prompt draws its lines with no frame of
 * its own. Nothing else differs between the two.
 *
 * It never holds up the screen it is on: while loading, when the load fails,
 * and when there is nothing to ask, it renders nothing but a notice. A refusal
 * to reload on (the bank or the other member is gone, the household changed)
 * reads the view again and keeps that answer's sentence as a notice about the
 * bank it was about; any other failure keeps the question and says "Try
 * again" (afterShareAnswer). sharePromptLines decides where the notice goes:
 * under the question while it is about that bank, otherwise on a line of its
 * own naming the bank. A refreshKey change clears the notice; the read after
 * an answer does not. Only the latest load is applied (createLatestOnly), so a
 * load started before refreshKey changed cannot overwrite the newer one. It
 * shows no amounts, writes nothing to browser storage and never signs anyone
 * out.
 */
/** The prompt's own frame, on every screen that does not frame it already. */
const PROMPT_FRAMED = "w-full mb-4 font-ui rounded-ui-lg border border-ui-line p-4";
/** Inside a frame drawn by the screen: no border, padding or space under it. */
const PROMPT_UNFRAMED = "w-full font-ui";

export default function SharePrompt({
  refreshKey,
  framed = true,
}: {
  refreshKey: number;
  framed?: boolean;
}) {
  const [data, setData] = useState<SharingData | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<ShareNotice | null>(null);
  const mountedRef = useRef(true);
  const latestRef = useRef(createLatestOnly());

  const load = useCallback(async () => {
    const isLatest = latestRef.current.begin();
    const next = await loadSharing(
      () => readSession(undefined, "household-mount"),
      browserHouseholdHttp
    );
    if (!mountedRef.current || !isLatest()) return;
    setData(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    setNotice(null);
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load, refreshKey]);

  const lines = sharePromptLines(data, notice);
  const view = lines.view;
  if (view.kind === "none" && lines.alone === null) return null;

  const answer = async (itemId: string, institutionName: string, shared: boolean) => {
    setSaving(true);
    setNotice(null);
    const outcome = await answerShare(
      () => readSession(undefined, "household-mount"),
      browserHouseholdHttp,
      itemId,
      shared
    );
    if (!mountedRef.current) return;
    setSaving(false);
    const step = afterShareAnswer(outcome);
    setNotice(shareNoticeFor(step, itemId, institutionName));
    if (step.reload) await load();
  };

  return (
    <div className={framed ? PROMPT_FRAMED : PROMPT_UNFRAMED}>
      {lines.alone && (
        <NoticeLine className={view.kind === "ask" ? "mb-3" : ""}>{lines.alone}</NoticeLine>
      )}
      {view.kind === "ask" && (
        <>
          <p className="text-[15px] text-ui-ink">
            {HOUSEHOLD_UI.shareQuestion(view.institutionName, view.partnerFirstName)}
          </p>
          <p className="text-[13px] mt-2 text-ui-muted">
            {HOUSEHOLD_UI.shareExplainer(view.partnerFirstName)}
          </p>
          {lines.underQuestion && (
            <NoticeLine className="mt-2">{lines.underQuestion}</NoticeLine>
          )}
          <div className="flex gap-3 mt-4">
            <button
              type="button"
              onClick={() => answer(view.itemId, view.institutionName, false)}
              disabled={saving}
              className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink disabled:opacity-40"
            >
              {HOUSEHOLD_UI.notNow}
            </button>
            <button
              type="button"
              onClick={() => answer(view.itemId, view.institutionName, true)}
              disabled={saving}
              className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
            >
              {saving ? HOUSEHOLD_UI.shareSaving : HOUSEHOLD_UI.shareButton}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A sentence about a bank the last answer could not change: ink text after a
 * small status dot, never coloured text.
 */
function NoticeLine({ className, children }: { className: string; children: string }) {
  return (
    <p className={`flex items-start gap-2 text-[13px] text-ui-ink ${className}`}>
      <span aria-hidden="true" className="mt-[5px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
      <span>{children}</span>
    </p>
  );
}

/**
 * The household screen's list of the caller's banks, each with whether it is
 * shared with the other member and a button to change it. Same reads and
 * writes as SharePrompt; takes only refreshKey. It renders nothing while
 * loading and when there is no other member, and one line when the load
 * failed. A notice from an answer names its bank and is drawn in every one of
 * those cases (sharingSettingsLines); a refreshKey change clears it.
 */
export function SharingSettings({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<SharingData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [savingItem, setSavingItem] = useState<string | null>(null);
  const [notice, setNotice] = useState<ShareNotice | null>(null);
  const mountedRef = useRef(true);
  const latestRef = useRef(createLatestOnly());

  const load = useCallback(async () => {
    const isLatest = latestRef.current.begin();
    const next = await loadSharing(
      () => readSession(undefined, "household-mount"),
      browserHouseholdHttp
    );
    if (!mountedRef.current || !isLatest()) return;
    setData(next);
    setLoaded(true);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    setNotice(null);
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load, refreshKey]);

  const lines = sharingSettingsLines(loaded, data, notice);
  if (lines.body === "nothing" && lines.notice === null) return null;

  const noticeLine = lines.notice && (
    <NoticeLine className="mt-3">{lines.notice}</NoticeLine>
  );

  if (lines.body !== "list" || data === null) {
    return (
      <div className="mt-4 font-ui">
        {lines.body === "unavailable" && (
          <p className="text-[13px] text-ui-muted">
            {HOUSEHOLD_UI.sharingUnavailable}
          </p>
        )}
        {noticeLine}
      </div>
    );
  }

  const toggle = async (itemId: string, institutionName: string, shared: boolean) => {
    setSavingItem(itemId);
    setNotice(null);
    const outcome = await answerShare(
      () => readSession(undefined, "household-mount"),
      browserHouseholdHttp,
      itemId,
      shared
    );
    if (!mountedRef.current) return;
    setSavingItem(null);
    const step = afterShareAnswer(outcome);
    setNotice(shareNoticeFor(step, itemId, institutionName));
    if (step.reload) await load();
  };

  return (
    <div className="mt-4 font-ui rounded-ui-lg border border-ui-line p-4">
      <h2 className="font-display text-[20px] text-ui-ink">{HOUSEHOLD_UI.sharingSection}</h2>
      <p className="text-[13px] mt-1 text-ui-muted">
        {HOUSEHOLD_UI.sharingNote(data.partnerFirstName)}
      </p>
      {data.connections.length === 0 && (
        <p className="text-[13px] mt-3 text-ui-muted">
          {HOUSEHOLD_UI.sharingNoBanks}
        </p>
      )}
      <div className="mt-2">
        {data.connections.map((connection) => (
          <div
            key={connection.itemId}
            className="flex items-center justify-between gap-3 py-3 border-b border-ui-line last:border-b-0"
          >
            <div className="min-w-0">
              <p className="text-[15px] text-ui-ink break-words">{connection.institutionName || "—"}</p>
              <p className="text-[13px] text-ui-muted">
                {connection.shared ? HOUSEHOLD_UI.sharedLabel : HOUSEHOLD_UI.notSharedLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => toggle(connection.itemId, connection.institutionName, !connection.shared)}
              disabled={savingItem !== null}
              className="min-h-[44px] shrink-0 px-4 rounded-ui-lg bg-ui-surface text-[14px] text-ui-ink disabled:opacity-40"
            >
              {savingItem === connection.itemId
                ? HOUSEHOLD_UI.shareSaving
                : connection.shared
                  ? HOUSEHOLD_UI.stopSharing
                  : HOUSEHOLD_UI.shareButton}
            </button>
          </div>
        ))}
      </div>
      {noticeLine}
    </div>
  );
}
