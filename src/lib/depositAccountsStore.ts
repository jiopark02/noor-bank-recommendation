import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase";
import { isResidenceState } from "@/lib/depositAccounts";

/**
 * The two database reads of the deposit account evaluation, over a
 * service-role client:
 *
 *   readResidenceState   the user's residence_state from public.users
 *                        (migration 20261209130000_users_residence_state.sql)
 *   readDepositCatalog   every record of public.deposit_account_catalog
 *                        (migration 20261209120000_deposit_account_catalog.sql)
 *
 * Whether either file is applied is live state. Nothing here writes.
 *
 * Each read keeps a failed read apart from an empty answer: a failed
 * residence read is never "no state", and a failed catalog read is never an
 * empty catalog. A failure carries a code for the log only: the PostgREST or
 * SQLSTATE code, or a fixed word. No error message and no value is read into
 * it.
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ResidenceRead = { ok: true; state: string | null } | { ok: false; code: string };

/**
 * The residence state stored for the user, filtered on the id it is given,
 * which a caller takes from the verified token and from nothing else.
 * No row, or a null value, is "no state". A stored value that is not of the
 * form the engine accepts is a failed read ("bad_value"), never "no state".
 * Never throws.
 */
export async function readResidenceState(
  client: Pick<SupabaseClient, "from">,
  userId: string
): Promise<ResidenceRead> {
  let answer: QueryAnswer;
  try {
    answer = (await client
      .from("users")
      .select("residence_state")
      .eq("id", userId)) as QueryAnswer;
  } catch {
    return { ok: false, code: "throw" };
  }
  if (answer.error) return { ok: false, code: errorCode(answer.error) };
  if (!Array.isArray(answer.data)) return { ok: false, code: "bad_answer" };
  if (answer.data.length === 0) return { ok: true, state: null };
  // id is the table's primary key, so a second row cannot be the user's.
  if (answer.data.length !== 1) return { ok: false, code: "bad_answer" };
  const row: unknown = answer.data[0];
  if (!isRecord(row)) return { ok: false, code: "bad_row" };
  const value = row.residence_state;
  if (value === null || value === undefined) return { ok: true, state: null };
  if (!isResidenceState(value)) return { ok: false, code: "bad_value" };
  return { ok: true, state: value };
}

/**
 * Rows asked for per page. The read does not depend on it being at or below
 * the project's PostgREST row cap: it stops only on an empty page.
 */
export const CATALOG_PAGE_SIZE = 1000;

export type CatalogRead = { ok: true; records: unknown[] } | { ok: false; code: string };

/**
 * Every catalog record, in product_id order, read in keyset pages: each page
 * asks for the rows after the last product_id of the page before it, and the
 * read ends on the first empty page. A page shorter than asked for is not
 * taken as the last one, since a row cap below CATALOG_PAGE_SIZE would make
 * every page short and the catalog would end early without a sign.
 *
 * A row whose record is not an object, or whose record's productId is not
 * its product_id, fails the read ("bad_row"); so does a product_id seen twice
 * ("bad_answer"), which also keeps a page that does not advance from being
 * read again and again. The records are returned as stored, for the engine
 * to judge one by one. Never throws.
 */
export async function readDepositCatalog(
  client: Pick<SupabaseClient, "from">
): Promise<CatalogRead> {
  const records: unknown[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    let answer: QueryAnswer;
    try {
      let query = client
        .from("deposit_account_catalog")
        .select("product_id,record")
        .order("product_id", { ascending: true })
        .limit(CATALOG_PAGE_SIZE);
      if (after !== null) query = query.gt("product_id", after);
      answer = (await query) as QueryAnswer;
    } catch {
      return { ok: false, code: "throw" };
    }
    if (answer.error) return { ok: false, code: errorCode(answer.error) };
    if (!Array.isArray(answer.data)) return { ok: false, code: "bad_answer" };
    if (answer.data.length === 0) return { ok: true, records };
    for (let i = 0; i < answer.data.length; i++) {
      const row: unknown = answer.data[i];
      if (!isRecord(row) || typeof row.product_id !== "string") return { ok: false, code: "bad_row" };
      const productId = row.product_id;
      const record = row.record;
      if (!isRecord(record) || record.productId !== productId) return { ok: false, code: "bad_row" };
      if (seen.has(productId)) return { ok: false, code: "bad_answer" };
      seen.add(productId);
      records.push(record);
      after = productId;
    }
  }
}

function serverClient(): Pick<SupabaseClient, "from"> | null {
  try {
    return createServerClient();
  } catch {
    return null;
  }
}

/** readResidenceState over the server's service-role client; no client is "client_unavailable". */
export async function readResidenceStateForUser(userId: string): Promise<ResidenceRead> {
  const client = serverClient();
  if (client === null) return { ok: false, code: "client_unavailable" };
  return readResidenceState(client, userId);
}

/** readDepositCatalog over the server's service-role client; no client is "client_unavailable". */
export async function readDepositCatalogForServer(): Promise<CatalogRead> {
  const client = serverClient();
  if (client === null) return { ok: false, code: "client_unavailable" };
  return readDepositCatalog(client);
}
