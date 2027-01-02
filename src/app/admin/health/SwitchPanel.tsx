"use client";

import { useState } from "react";
import { REASON_MAX_LENGTH, REASON_MIN_LENGTH } from "@/lib/opsSwitchAdmin";
import { OPS_SWITCH_KEYS, type OpsSwitchKey } from "@/lib/opsSwitches";

// The operating switches: stop or resume a part of the app, with a reason
// that is recorded. The page loads the data; this component presses. Whether a
// press is allowed is decided by the API (requireAdmin), not here.

export type SwitchRow = { key: OpsSwitchKey; stopped: boolean; updated_at: string };

export type SwitchEvent = {
  switch_key: OpsSwitchKey;
  stopped: boolean;
  reason: string;
  actor_role: string;
  created_at: string;
};

export type SwitchPanelData = { switches: SwitchRow[]; events: SwitchEvent[] };

const LABELS: Record<OpsSwitchKey, string> = {
  app: "Whole app (maintenance)",
  signup_email: "Email signup",
  chat: "Chat",
  bank_connect: "Bank connection (new links)",
  cron_summarize: "Cron: summarize",
  cron_extract_facts: "Cron: extract-facts",
  cron_prune: "Cron: prune",
};

const REASON_ERROR = "Enter a reason of 5 to 500 characters.";
const SAVE_ERROR = "Couldn't save the change. The switch was not changed.";

// Characters as the database counts them (a surrogate pair is one).
function characterCount(value: string): number {
  return value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "_").length;
}

function reasonIsValid(value: string): boolean {
  const length = characterCount(value.trim());
  return length >= REASON_MIN_LENGTH && length <= REASON_MAX_LENGTH;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export default function SwitchPanel({
  data,
  press,
}: {
  data: SwitchPanelData;
  /** Sends one press; true when it was saved. The page reloads the data. */
  press: (key: OpsSwitchKey, stopped: boolean, reason: string) => Promise<boolean>;
}) {
  const [reasons, setReasons] = useState<Partial<Record<OpsSwitchKey, string>>>({});
  const [busy, setBusy] = useState<OpsSwitchKey | null>(null);
  const [errors, setErrors] = useState<Partial<Record<OpsSwitchKey, string>>>({});

  const stateOf = (key: OpsSwitchKey): boolean =>
    data.switches.some((row) => row.key === key && row.stopped);

  async function submit(key: OpsSwitchKey) {
    const reason = reasons[key] ?? "";
    if (!reasonIsValid(reason)) {
      setErrors((prev) => ({ ...prev, [key]: REASON_ERROR }));
      return;
    }
    setBusy(key);
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    const saved = await press(key, !stateOf(key), reason.trim());
    setBusy(null);
    if (saved) {
      setReasons((prev) => ({ ...prev, [key]: "" }));
    } else {
      setErrors((prev) => ({ ...prev, [key]: SAVE_ERROR }));
    }
  }

  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold text-gray-700">Switches</h2>
      <p className="mb-3 text-xs text-gray-500">Takes effect within about 15 seconds.</p>
      <div className="space-y-3">
        {OPS_SWITCH_KEYS.map((key) => {
          const stopped = stateOf(key);
          const reason = reasons[key] ?? "";
          const valid = reasonIsValid(reason);
          return (
            <div
              key={key}
              className={`rounded-lg border p-4 ${
                stopped ? "border-red-200 bg-red-50" : "border-gray-200 bg-white"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-gray-900">{LABELS[key]}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    stopped ? "bg-red-100 text-red-800" : "bg-green-100 text-green-800"
                  }`}
                >
                  {stopped ? "Stopped" : "Running"}
                </span>
              </div>
              {key === "signup_email" && (
                <p className="mt-1 text-xs text-gray-500">
                  Google sign-in still creates new accounts.
                </p>
              )}
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={reason}
                  maxLength={REASON_MAX_LENGTH * 2}
                  onChange={(e) => setReasons((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder="Reason (required)"
                  aria-label={`Reason for ${LABELS[key]}`}
                  className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  disabled={busy !== null || !valid}
                  onClick={() => submit(key)}
                  className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
                >
                  {stopped ? "Resume" : "Stop"}
                </button>
              </div>
              {errors[key] && <p className="mt-2 text-xs text-red-700">{errors[key]}</p>}
            </div>
          );
        })}
      </div>

      <h3 className="mb-2 mt-6 text-sm font-semibold text-gray-700">Recent changes</h3>
      {data.events.length === 0 ? (
        <p className="text-sm text-gray-500">No changes recorded yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Switch</th>
                <th className="px-3 py-2 font-medium">Change</th>
                <th className="px-3 py-2 font-medium">By</th>
                <th className="px-3 py-2 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-gray-700">
              {data.events.map((event, index) => (
                <tr key={`${event.created_at}-${index}`}>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">
                    {formatTime(event.created_at)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-gray-900">
                    {LABELS[event.switch_key]}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {event.stopped ? "Stopped" : "Resumed"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">{event.actor_role}</td>
                  <td className="px-3 py-2 text-gray-700">{event.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
