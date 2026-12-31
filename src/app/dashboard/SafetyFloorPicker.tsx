"use client";

import { useEffect, useRef, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import type { FloorInUse } from "@/lib/bankSummaryView";
import {
  SAFETY_FLOOR_OPTIONS,
  SAFETY_FLOOR_UI,
  currentFloorChoice,
  floorChangeNeedsConfirm,
  afterFloorRefetch,
  afterFloorSave,
  floorRequestFor,
  saveSafetyFloor,
  type FloorChoice,
} from "@/lib/safetyFloorClient";

/**
 * The choice of safety floor, drawn under the status card's "Safety floor"
 * line, with the rest of the breakdown or alone when nothing is free to spend.
 * `spendableCents` is only compared with, never drawn. The option in use comes
 * from the floor the figure was computed with (currentFloorChoice). Choosing a preset or the default saves at once;
 * Custom opens a field for an amount in dollars. When the floor chosen is
 * higher than the floor in use and more than the spendable cash, it asks once
 * before saving; lowering it or keeping the same amount saves at once.
 *
 * A save ends one of three ways (safetyFloorClient.ts). Saved: `onSaved` is
 * asked for a quiet read of the figures, which keeps the card and this choice
 * where they are, and answers whether the figures are now up to date; when
 * they are not, one sentence says the floor is saved and the amounts are not
 * yet updated. Refused (the server turned the request away with a 4xx, before
 * any write): one sentence, and nothing is read. Unknown (no answer was read,
 * or the server answered with a 5xx, which can follow a write that was made):
 * one sentence says it could not be confirmed, and the figures are read again
 * all the same, so the screen shows what the server now holds. The choice
 * stays disabled from the save until that read has ended.
 *
 * Every decision is in safetyFloorClient.ts; this file lays them out. It
 * formats no amount, writes nothing to browser storage and never signs anyone
 * out.
 */
export default function SafetyFloorPicker({
  floor,
  spendableCents,
  onSaved,
}: {
  floor: FloorInUse;
  spendableCents: number;
  onSaved: (mode: "quiet") => Promise<boolean>;
}) {
  const inUse = currentFloorChoice(floor);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState("");
  const [pending, setPending] = useState<{ floorCents: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async (floorCents: number | null) => {
    // One save at a time: a second press before the buttons are drawn
    // disabled sends nothing.
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    setPending(null);
    const outcome = await saveSafetyFloor(
      // The dashboard's own label for a session read: the set of labels is
      // closed, and this read is made on that screen.
      () => readSession(undefined, "dashboard-mount"),
      browserHouseholdHttp,
      floorCents
    );
    const next = afterFloorSave(outcome);
    let notice = next.notice;
    if (mountedRef.current && notice !== null) setNotice(notice);
    if (next.refetch) {
      // The figures are read again without leaving this place, and the
      // choice stays disabled until that read ends: the option shown would
      // otherwise be the new floor beside amounts still computed with the
      // earlier one.
      let figuresCurrent = false;
      try {
        figuresCurrent = await onSaved("quiet");
      } catch {
        figuresCurrent = false;
      }
      notice = afterFloorRefetch(outcome, figuresCurrent);
    }
    savingRef.current = false;
    // The read can take the floor's line, and this with it, off the screen.
    if (!mountedRef.current) return;
    setSaving(false);
    setNotice(notice);
  };

  const ask = (choice: FloorChoice) => {
    const request = floorRequestFor(choice, customText);
    if (request.kind === "refuse") {
      setPending(null);
      setNotice(request.message);
      return;
    }
    setNotice(null);
    if (floorChangeNeedsConfirm(floor.cents, request.inUseCents, spendableCents)) {
      setPending({ floorCents: request.floorCents });
      return;
    }
    void save(request.floorCents);
  };

  const choose = (choice: FloorChoice) => {
    setPending(null);
    setNotice(null);
    if (choice === "custom") {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    if (choice === inUse) return;
    ask(choice);
  };

  const selected: FloorChoice = customOpen ? "custom" : inUse;

  return (
    <div className="mt-2 font-ui">
      <div role="group" aria-label={SAFETY_FLOOR_UI.group} className="flex flex-wrap gap-2">
        {SAFETY_FLOOR_OPTIONS.map((option) => (
          <button
            key={option.choice}
            type="button"
            aria-pressed={selected === option.choice}
            disabled={saving}
            onClick={() => choose(option.choice)}
            className={`min-h-[44px] rounded-ui-lg px-3 text-[13px] disabled:opacity-40 ${
              selected === option.choice ? "bg-ui-ink text-white" : "bg-ui-surface text-ui-ink"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      {customOpen && (
        <div className="mt-2 flex items-end gap-2">
          <label className="flex-1 text-[13px] text-ui-muted">
            {SAFETY_FLOOR_UI.customLabel}
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={customText}
              disabled={saving}
              onChange={(event) => {
                setCustomText(event.target.value);
                setPending(null);
                setNotice(null);
              }}
              className="mt-1 block min-h-[44px] w-full rounded-ui-lg border border-ui-line bg-white px-3 text-[15px] text-ui-ink"
            />
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={() => ask("custom")}
            className="min-h-[44px] rounded-ui-lg bg-ui-ink px-4 text-[14px] text-white disabled:opacity-40"
          >
            {saving ? SAFETY_FLOOR_UI.saving : SAFETY_FLOOR_UI.save}
          </button>
        </div>
      )}

      {pending !== null && (
        <div className="mt-2">
          <p className="text-[13px] text-ui-ink">{SAFETY_FLOOR_UI.confirm}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setPending(null)}
              className="min-h-[44px] flex-1 rounded-ui-lg bg-ui-surface text-[14px] text-ui-ink disabled:opacity-40"
            >
              {SAFETY_FLOOR_UI.cancel}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void save(pending.floorCents)}
              className="min-h-[44px] flex-1 rounded-ui-lg bg-ui-ink text-[14px] text-white disabled:opacity-40"
            >
              {SAFETY_FLOOR_UI.confirmSave}
            </button>
          </div>
        </div>
      )}

      {saving && (
        <p className="mt-2 text-[13px] text-ui-muted" role="status">
          {SAFETY_FLOOR_UI.saving}
        </p>
      )}

      {notice !== null && (
        <p className="mt-2 flex items-start gap-2 text-[13px] text-ui-ink" role="status">
          <span aria-hidden="true" className="mt-[5px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
          <span>{notice}</span>
        </p>
      )}
    </div>
  );
}
