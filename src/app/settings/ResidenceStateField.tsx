"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import {
  RESIDENCE_UI,
  afterResidenceReload,
  afterResidenceSave,
  loadResidence,
  residenceOptions,
  residenceToSend,
  saveResidence,
  selectValueFor,
  type ResidenceLoad,
} from "@/lib/residenceClient";

/**
 * The residence state field on the settings screen. The stored value is read
 * once on mount; until that read answers nothing can be chosen, and when it
 * fails the field shows one line and a way to try again instead of a choice,
 * so a value it never saw is not offered for overwriting.
 *
 * The option shown as chosen is the stored value (selectValueFor), including
 * a stored code the list does not offer, which is shown as itself. Save sends
 * only when the choice differs from the stored value (residenceToSend). How a
 * save ended, the sentence it shows and whether the stored value is read
 * again are decided in residenceClient.ts (ResidenceSaveOutcome,
 * afterResidenceSave): only a save whose outcome is unknown reads it again,
 * and that read decides the sentence (afterResidenceReload): "Saved." when the
 * stored value is now what was sent, the not-confirmed sentence otherwise.
 *
 * The visible label names the select only while the select is drawn; while
 * the value loads or cannot be read, the same words are plain text.
 *
 * Every decision is in residenceClient.ts; this file lays them out. It writes
 * nothing to browser storage.
 */
export default function ResidenceStateField() {
  const [view, setView] = useState<"loading" | "failed" | "ready">("loading");
  const [stored, setStored] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>(selectValueFor(null));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);

  // Answers what it read, for a caller that decides from it; null when the
  // field was taken off the screen before the answer.
  const reload = useCallback(async (): Promise<ResidenceLoad | null> => {
    setView("loading");
    const result = await loadResidence(
      () => readSession(undefined, "settings-mount"),
      browserHouseholdHttp
    );
    if (!mountedRef.current) return null;
    if (result.kind === "ready") {
      setStored(result.state);
      setSelected(selectValueFor(result.state));
      setView("ready");
    } else {
      setView("failed");
    }
    return result;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    return () => {
      mountedRef.current = false;
    };
  }, [reload]);

  const request = residenceToSend(stored, selected);

  const save = async () => {
    if (savingRef.current || !request.send) return;
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    const outcome = await saveResidence(
      () => readSession(undefined, "settings-mount"),
      browserHouseholdHttp,
      request.state
    );
    const next = afterResidenceSave(outcome);
    savingRef.current = false;
    if (!mountedRef.current) return;
    if (outcome === "saved") {
      setStored(request.state);
      setSelected(selectValueFor(request.state));
    }
    setSaving(false);
    setNotice({ text: next.notice, failed: outcome !== "saved" });
    if (!next.reload) return;
    const sent = request.state;
    const reread = await reload();
    if (reread === null) return;
    const after = afterResidenceReload(sent, reread);
    setNotice({ text: after.notice, failed: !after.confirmed });
  };

  return (
    <div className="px-4 py-3 font-ui">
      {view === "ready" ? (
        <label htmlFor="residence-state" className="block text-[15px] text-ui-ink">
          {RESIDENCE_UI.label}
        </label>
      ) : (
        <p className="text-[15px] text-ui-ink">{RESIDENCE_UI.label}</p>
      )}

      {view === "loading" && (
        <p className="mt-2 text-[13px] text-ui-muted" role="status">
          {RESIDENCE_UI.loading}
        </p>
      )}

      {view === "failed" && (
        <div className="mt-2">
          <p className="text-[13px] text-ui-muted">{RESIDENCE_UI.loadFailed}</p>
          <button
            type="button"
            onClick={() => void reload()}
            className="mt-2 min-h-[44px] text-[14px] text-ui-ink underline underline-offset-2"
          >
            {RESIDENCE_UI.retry}
          </button>
        </div>
      )}

      {view === "ready" && (
        <div className="mt-2 flex items-center gap-2">
          <select
            id="residence-state"
            value={selected}
            disabled={saving}
            onChange={(event) => {
              setSelected(event.target.value);
              setNotice(null);
            }}
            className="min-h-[44px] flex-1 rounded-ui-sm border border-ui-line bg-white px-3 text-[15px] text-ui-ink disabled:opacity-40"
          >
            {residenceOptions(stored).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={saving || !request.send}
            onClick={() => void save()}
            className="min-h-[44px] rounded-ui-lg bg-ui-ink px-4 text-[14px] text-white disabled:opacity-40"
          >
            {saving ? RESIDENCE_UI.saving : RESIDENCE_UI.save}
          </button>
        </div>
      )}

      {notice !== null && (
        <p className="mt-2 flex items-start gap-2 text-[13px] text-ui-ink" role="status">
          {notice.failed && (
            <span aria-hidden="true" className="mt-[5px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
          )}
          <span>{notice.text}</span>
        </p>
      )}
    </div>
  );
}
