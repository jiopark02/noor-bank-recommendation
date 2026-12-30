import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The two shapes of database call the stores of user-entered values make, over
 * a service-role client: one function that answers a word, and one read of a
 * user's rows.
 *
 * A failure carries a code and nothing else. When a row breaks a check,
 * PostgreSQL puts the whole row (an amount, a label) in the error's details,
 * so an error's message, details and hint are never read here, returned or
 * logged. Neither function throws or logs.
 */

export type DbFailure = { ok: false; code: string };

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

/** One rpc; its answer must be one of `words`, or it is a failure. */
export async function rpcWord<W extends string>(
  client: Pick<SupabaseClient, "rpc">,
  fn: string,
  args: Record<string, unknown>,
  words: readonly W[]
): Promise<{ ok: true; word: W } | DbFailure> {
  try {
    const { data, error } = (await client.rpc(fn, args)) as QueryAnswer;
    if (error) return { ok: false, code: errorCode(error) };
    const at = words.indexOf(data as W);
    return at === -1 ? { ok: false, code: "bad_answer" } : { ok: true, word: words[at] };
  } catch {
    return { ok: false, code: "throw" };
  }
}

/**
 * The only tables readUserRows reads. A closed list, not a string, so that no
 * caller can pass a table whose reads are recorded one by one elsewhere
 * (plaidConnectionReaders.test.ts).
 */
export type UserValuesTable =
  | "user_tax_answers"
  | "user_tax_question_days"
  | "user_planned_expenses";

/**
 * The rows of one user, filtered on user_id by the id given, which a caller
 * takes from the verified token. `parse` turns a row into a value, or null
 * for a row that is not of the expected form; one such row fails the read,
 * so a caller is never handed a part as the whole.
 */
export async function readUserRows<T>(
  client: Pick<SupabaseClient, "from">,
  table: UserValuesTable,
  columns: string,
  userId: string,
  parse: (row: Record<string, unknown>) => T | null
): Promise<{ ok: true; rows: T[] } | DbFailure> {
  let answer: QueryAnswer;
  try {
    answer = (await client.from(table).select(columns).eq("user_id", userId)) as QueryAnswer;
  } catch {
    return { ok: false, code: "throw" };
  }
  if (answer.error) return { ok: false, code: errorCode(answer.error) };
  if (!Array.isArray(answer.data)) return { ok: false, code: "bad_answer" };
  const rows: T[] = [];
  for (let i = 0; i < answer.data.length; i++) {
    const raw: unknown = answer.data[i];
    const row =
      typeof raw === "object" && raw !== null ? parse(raw as Record<string, unknown>) : null;
    if (row === null) return { ok: false, code: "bad_row" };
    rows.push(row);
  }
  return { ok: true, rows };
}
