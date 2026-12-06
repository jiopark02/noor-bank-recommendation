"use client";

import { useEffect, useRef, useState } from "react";
import { readSession } from "@/lib/supabase-browser";
import { browserHouseholdHttp } from "@/lib/householdClient";
import type { FloorInUse } from "@/lib/bankSummaryView";
import {
  SAFETY_FLOOR_OPTIONS,
  SAFETY_FLOOR_UI,
  currentFloorChoice,
  floorNeedsConfirm,
  floorRequestFor,
  saveSafetyFloor,
  type FloorChoice,
} from "@/lib/safetyFloorClient";

/**
 * The choice of safety floor, drawn under the breakdown's "Safety floor"
 * line. The option in use comes from the floor the figure was computed with
 * (currentFloorChoice). Choosing a preset or the default saves at once;
 * Custom opens a field for an amount in dollars. When the floor chosen is
 * more than the spendable cash, it asks once before saving. After a save it
 * calls `onSaved`, which reads the summary again; a failed save keeps the
 * choice as it was and says so in one sentence.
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
  onSaved: () => void;
}) {
  const inUse = currentFloorChoice(floor);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState("");
  const [pending, setPending] = useState<{ floorCents: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async (floorCents: number | null) => {
    setSaving(true);
    setNotice(null);
    setPending(null);
    const result = await saveSafetyFloor(
      // The dashboard's own label for a session read: the set of labels is
      // closed, and this read is made on that screen.
      () => readSession(undefined, "dashboard-mount"),
      browserHouseholdHttp,
      floorCents
    );
    if (!mountedRef.current) return;
    setSaving(false);
    if (result.ok) {
      onSaved();
    } else {
      setNotice(result.message);
    }
  };

  const ask = (choice: FloorChoice) => {
    const request = floorRequestFor(choice, customText);
    if (request.kind === "refuse") {
      setPending(null);
      setNotice(request.message);
      return;
    }
    setNotice(null);
    if (floorNeedsConfirm(request.inUseCents, spendableCents)) {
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

      {notice !== null && (
        <p className="mt-2 flex items-start gap-2 text-[13px] text-ui-ink" role="status">
          <span aria-hidden="true" className="mt-[5px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
          <span>{notice}</span>
        </p>
      )}
    </div>
  );
}
