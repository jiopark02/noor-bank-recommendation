import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdminRole } from "@/lib/adminRole";
import {
  OPS_SWITCH_KEYS,
  isOpsSwitchKey,
  parseSwitchRows,
  type OpsSwitchKey,
} from "@/lib/opsSwitches";

/**
 * The monitoring room's side of the operating switches: what a press must
 * carry, the call that records it, and the reads that fill the panel. Every
 * function here runs on the server with the service-role client.
 *
 * Who pressed (the user id and the role) is passed in by the route from the
 * verified token and admin_users, never from the request body.
 */

export const REASON_MIN_LENGTH = 5;
export const REASON_MAX_LENGTH = 500;

/** How many presses the panel shows. */
export const RECENT_EVENTS_LIMIT = 50;

/** Characters as the database counts them: a surrogate pair is one. */
function characterCount(value: string): number {
  return value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "_").length;
}

/**
 * The reason as it is stored (trimmed), or null when it is not a string or is
 * outside REASON_MIN_LENGTH to REASON_MAX_LENGTH characters once trimmed.
 */
export function normalizeReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const length = characterCount(trimmed);
  return length >= REASON_MIN_LENGTH && length <= REASON_MAX_LENGTH ? trimmed : null;
}

export type SwitchPress = { key: OpsSwitchKey; stopped: boolean; reason: string };

export type PressParse =
  | { ok: true; press: SwitchPress }
  | { ok: false; error: "INVALID_KEY" | "INVALID_STOPPED" | "INVALID_REASON" };

/** A request body as a press. Fields outside key, stopped and reason are ignored. */
export function parsePress(body: unknown): PressParse {
  const fields =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  if (!isOpsSwitchKey(fields.key)) return { ok: false, error: "INVALID_KEY" };
  if (typeof fields.stopped !== "boolean") return { ok: false, error: "INVALID_STOPPED" };
  const reason = normalizeReason(fields.reason);
  if (reason === null) return { ok: false, error: "INVALID_REASON" };
  return { ok: true, press: { key: fields.key, stopped: fields.stopped, reason } };
}

export const PRESS_ERROR_MESSAGES: Record<
  Exclude<PressParse, { ok: true }>["error"],
  string
> = {
  INVALID_KEY: "Unknown switch.",
  INVALID_STOPPED: "Enter stop or resume.",
  INVALID_REASON: "Enter a reason of 5 to 500 characters.",
};

/** Records the press and changes the switch, in one database call. */
export async function pressSwitch(
  client: SupabaseClient,
  press: SwitchPress,
  actor: { userId: string; role: AdminRole }
): Promise<boolean> {
  const { error } = await client.rpc("ops_switch_set", {
    p_key: press.key,
    p_stopped: press.stopped,
    p_reason: press.reason,
    p_actor: actor.userId,
    p_actor_role: actor.role,
  });
  return !error;
}

export type SwitchView = { key: OpsSwitchKey; stopped: boolean; updated_at: string };

/** One press as the panel shows it: no user id, only the role. */
export type EventView = {
  switch_key: OpsSwitchKey;
  stopped: boolean;
  reason: string;
  actor_role: string;
  created_at: string;
};

export type SwitchPanel = { switches: SwitchView[]; events: EventView[] };

function asEvent(row: unknown): EventView | null {
  if (row === null || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (
    !isOpsSwitchKey(r.switch_key) ||
    typeof r.stopped !== "boolean" ||
    typeof r.reason !== "string" ||
    typeof r.actor_role !== "string" ||
    typeof r.created_at !== "string"
  ) {
    return null;
  }
  return {
    switch_key: r.switch_key,
    stopped: r.stopped,
    reason: r.reason,
    actor_role: r.actor_role,
    created_at: r.created_at,
  };
}

/**
 * The state of every switch and the most recent presses, read straight from
 * the tables (never from the instance's cache, so the panel shows what is
 * stored). Null when either read fails or an answer has an unexpected shape.
 */
export async function readSwitchPanel(client: SupabaseClient): Promise<SwitchPanel | null> {
  const switchesRead = await client
    .from("ops_switches")
    .select("key, stopped, updated_at");
  if (switchesRead.error) return null;
  const rows = switchesRead.data as unknown;
  // The same shape rule as the cache: every key once, a boolean for each.
  if (parseSwitchRows(rows) === null) return null;

  const eventsRead = await client
    .from("ops_switch_events")
    .select("switch_key, stopped, reason, actor_role, created_at")
    .order("created_at", { ascending: false })
    .limit(RECENT_EVENTS_LIMIT);
  if (eventsRead.error || !Array.isArray(eventsRead.data)) return null;

  const events: EventView[] = [];
  for (const row of eventsRead.data as unknown[]) {
    const event = asEvent(row);
    if (event === null) return null;
    events.push(event);
  }

  const byKey: Record<string, SwitchView> = {};
  for (const row of rows as Array<Record<string, unknown>>) {
    byKey[row.key as string] = {
      key: row.key as OpsSwitchKey,
      stopped: row.stopped as boolean,
      updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
    };
  }
  return { switches: OPS_SWITCH_KEYS.map((key) => byKey[key]), events };
}
