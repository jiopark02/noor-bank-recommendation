import type { SupabaseClient } from "@supabase/supabase-js";
import type { ResidenceStore, ResidenceStoreAnswer } from "@/lib/residence";

/**
 * The one write of the residence state, over a service-role client: an
 * update of public.users for the id it is given, which a caller takes from
 * the verified token and from nothing else. It sets residence_state and
 * updated_at and no other column, and names updated_at itself rather than
 * relying on a trigger.
 *
 * An update, never an upsert: a user with no row gets none from here (an
 * update that matches nothing changes nothing), and the answer says how many
 * rows changed so the caller can tell that apart from a write that was made.
 *
 * A failure carries a code for the log only: the PostgREST or SQLSTATE code,
 * or a fixed word. No error message is read. Never throws.
 */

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

export function makeResidenceStore(client: Pick<SupabaseClient, "from">): ResidenceStore {
  return {
    async write(userId, state, updatedAt): Promise<ResidenceStoreAnswer> {
      let answer: QueryAnswer;
      try {
        answer = (await client
          .from("users")
          .update({ residence_state: state, updated_at: updatedAt })
          .eq("id", userId)
          .select("id")) as QueryAnswer;
      } catch {
        return { ok: false, code: "throw" };
      }
      if (answer.error) return { ok: false, code: errorCode(answer.error) };
      if (!Array.isArray(answer.data)) return { ok: false, code: "bad_answer" };
      return { ok: true, rows: answer.data.length };
    },
  };
}
