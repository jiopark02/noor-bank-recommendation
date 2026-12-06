import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase";
import { isFloorCents, type EngineSetting } from "@/lib/engineSettings";

/**
 * The stored engine settings of one user, read through a service-role client
 * from the table migration 20261206120000_user_engine_settings.sql creates
 * (whether it is applied is live state).
 *
 * The read filters on the id it is given, which a caller takes from the
 * verified token and from nothing else.
 *
 * A read has three answers and keeps them apart: nothing is stored (the
 * engine's own default applies), a floor is stored, or the read failed. A
 * failed read is never answered as "nothing stored": a caller that computed
 * with the default then would show a figure the user did not choose. A row
 * whose floor is not a value the table accepts, or that carries no timestamp,
 * is a failed read too.
 *
 * A failure carries a code for the log only: the PostgREST or SQLSTATE code,
 * or a fixed word. No error message is read.
 */

export type EngineSettingRead =
  | { ok: true; setting: EngineSetting }
  | { ok: false; code: string };

type QueryAnswer = { data: unknown; error: unknown };

/** Codes are letters, digits and underscores; anything else is "invalid". */
const SAFE_CODE = /^[A-Za-z0-9_]{1,32}$/;

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return SAFE_CODE.test(code) ? code : "invalid";
  }
  return "none";
}

/**
 * Reads the user's stored setting. `signal`, when given, cancels the query.
 * Never throws.
 */
export async function readEngineSetting(
  client: Pick<SupabaseClient, "from">,
  userId: string,
  signal?: AbortSignal
): Promise<EngineSettingRead> {
  let answer: QueryAnswer;
  try {
    const query = client
      .from("user_engine_settings")
      .select("cushion_floor_cents,updated_at")
      .eq("user_id", userId);
    answer = (await (signal === undefined ? query : query.abortSignal(signal))) as QueryAnswer;
  } catch {
    return { ok: false, code: "throw" };
  }
  if (answer.error) return { ok: false, code: errorCode(answer.error) };
  if (!Array.isArray(answer.data)) return { ok: false, code: "bad_answer" };
  if (answer.data.length === 0) return { ok: true, setting: { kind: "default" } };
  // user_id is the table's primary key, so a second row cannot be the user's.
  if (answer.data.length !== 1) return { ok: false, code: "bad_answer" };
  const row: unknown = answer.data[0];
  if (typeof row !== "object" || row === null) return { ok: false, code: "bad_row" };
  const cents: unknown = (row as { cushion_floor_cents?: unknown }).cushion_floor_cents;
  const updatedAt: unknown = (row as { updated_at?: unknown }).updated_at;
  if (!isFloorCents(cents)) return { ok: false, code: "bad_row" };
  if (typeof updatedAt !== "string" || updatedAt === "") return { ok: false, code: "bad_row" };
  return { ok: true, setting: { kind: "user", cushionFloorCents: cents, updatedAt } };
}

/**
 * The same read over the server's service-role client. A client that cannot
 * be made (the service-role key is not configured) is a failed read.
 */
export async function readEngineSettingForUser(
  userId: string,
  signal?: AbortSignal
): Promise<EngineSettingRead> {
  let client: Pick<SupabaseClient, "from">;
  try {
    client = createServerClient();
  } catch {
    return { ok: false, code: "client_unavailable" };
  }
  return readEngineSetting(client, userId, signal);
}
