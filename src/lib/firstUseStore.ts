import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase";
import { settleFirstUsedDate, type FirstUseOutcome, type FirstUseStore } from "@/lib/firstUse";

/**
 * The first-use record of one user over a service-role client (table and
 * function of 20261231120000_user_entered_values.sql; whether it is applied is
 * live state). The id is the verified token's.
 *
 * A failure carries a code only; an error's message, details and hint are
 * never read. Never throws.
 */

type QueryAnswer = { data: unknown; error: unknown };

/** The longest the two calls together may hold a summary back. */
const FIRST_USE_TIMEOUT_MS = 3000;

const SAFE_CODE = /^[A-Za-z0-9_]{1,32}$/;

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return SAFE_CODE.test(code) ? code : "invalid";
  }
  return "none";
}

export function makeFirstUseStore(
  client: Pick<SupabaseClient, "from" | "rpc">,
  signal: AbortSignal
): FirstUseStore {
  return {
    async read(userId) {
      try {
        const { data, error } = (await client
          .from("user_first_use")
          .select("first_used_at,first_used_date")
          .eq("user_id", userId)
          .abortSignal(signal)) as QueryAnswer;
        if (error) return { ok: false, code: errorCode(error) };
        if (!Array.isArray(data) || data.length > 1) return { ok: false, code: "bad_answer" };
        if (data.length === 0) return { ok: true, row: null };
        const row = data[0] as { first_used_at?: unknown; first_used_date?: unknown };
        const at = row.first_used_at;
        const date = row.first_used_date;
        if (typeof at !== "string" || (date !== null && typeof date !== "string")) {
          return { ok: false, code: "bad_row" };
        }
        return { ok: true, row: { firstUsedAt: at, firstUsedDate: date } };
      } catch {
        return { ok: false, code: "throw" };
      }
    },
    async fixDate(userId, date) {
      try {
        const { data, error } = (await client
          .rpc("user_first_use_fix_date", { p_user_id: userId, p_date: date })
          .abortSignal(signal)) as QueryAnswer;
        if (error) return { ok: false, code: errorCode(error) };
        if (data === "fixed" || data === "already_fixed" || data === "missing") {
          return { ok: true, word: data };
        }
        return { ok: false, code: "bad_answer" };
      } catch {
        return { ok: false, code: "throw" };
      }
    },
  };
}

/** settleFirstUsedDate over the server's service-role client. Never throws. */
export async function settleFirstUsedDateForUser(
  userId: string,
  dateOf: ((moment: string) => string | null) | null
): Promise<FirstUseOutcome> {
  let store: FirstUseStore;
  try {
    store = makeFirstUseStore(createAdminClient(), AbortSignal.timeout(FIRST_USE_TIMEOUT_MS));
  } catch {
    return { kind: "failed", code: "client_unavailable" };
  }
  return settleFirstUsedDate(userId, store, dateOf);
}
