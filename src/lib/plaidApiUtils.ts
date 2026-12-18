import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "./supabase";
import { resolveRequestAuth } from "./apiAuth";
import type { AuthFailureCause } from "./authFailureCause";
import { getPlaidErrorCode, getPlaidErrorStatus } from "./plaidErrorRedaction";
import { asPlainObject, readRequestJson } from "@/lib/requestJson";
import {
  encryptPlaidAccessToken,
  isPlaidTokenCryptoError,
} from "./plaidTokenCrypto";
import { storedAccountCount } from "./plaidAccountCounts";
// Type-only: erased at build time, so plaidRevocation's runtime import of this
// module does not become a cycle.
import type { RevocableConnection } from "./plaidRevocation";

export type PlaidAuthResult =
  | { ok: true; userId: string; body: Record<string, unknown> }
  | { ok: false; cause: AuthFailureCause };

/**
 * Authenticate a Plaid API request via its Supabase Bearer JWT, and read its
 * body. When there is no user, the reason is kept, so the route can tell a
 * fault on our side from a refused token; the route answers it through
 * authRefusalResponse (requestAuthRefusal.ts). userId comes only from the
 * token; any client-supplied userId in the body is dropped.
 */
export async function authenticateWithCause(
  request: NextRequest
): Promise<PlaidAuthResult> {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return { ok: false, cause: auth.cause };
  }

  const raw = await readRequestJson(request);
  const body: Record<string, unknown> = { ...asPlainObject(raw) };
  delete body.userId;

  return { ok: true, userId: auth.user.id, body };
}

/**
 * The three states a single-row read can be in.
 *
 * This is the single-row mirror of what getAllPlaidConnections does with
 * `T[] | null`, and it exists for the same reason: "the query failed" and "this
 * row does not exist" are different facts, and a `T | null` return can only
 * carry one of them.
 *
 * It is a discriminated union rather than another nullable because `ok` has to
 * be read before `connection` can be. A caller that forgets the failure case
 * does not compile — which is the property the list helper gets from its return
 * type too, and the property the previous `row | null` shape did not have.
 *
 *   { ok: false }                   the read FAILED; nothing is known
 *   { ok: true,  connection: null } the read succeeded; there is no such row
 *   { ok: true,  connection: row }  the read succeeded and returned this row
 */
export type ConnectionLookup<T> =
  | { ok: true; connection: T | null }
  | { ok: false };

/**
 * Decide what a single-row plaid_connections read means.
 *
 * Pure and exported for the same reason connectionRowsOrNull is: the decision
 * gets a regression line that needs no database and no mock.
 *
 * A PostgREST error is a failure. `null` data with no error is what maybeSingle
 * returns for zero rows, and that is an absence, not a failure. There is no
 * "unexpected shape" branch here, unlike the list version — maybeSingle has no
 * shape to get wrong, it either resolves a row object or null.
 */
export function connectionRowOrFailure<T>(result: {
  data: T | null;
  error: unknown;
}): ConnectionLookup<T> {
  if (result.error) {
    return { ok: false };
  }
  return { ok: true, connection: result.data ?? null };
}

/**
 * Get a single Plaid connection for a user by its item_id.
 *
 * Uses maybeSingle() (not single()): (user_id, item_id) is UNIQUE, so the result
 * is 0 or 1 row and maybeSingle() never errors on "not exactly one" the way
 * single() does when a user has multiple connections.
 *
 * ⚠️ THIS USED TO RETURN `row | null` AND FOLD A FAILED QUERY INTO THE null.
 * That made a database hiccup indistinguishable from "this connection is
 * already gone", and /api/plaid/disconnect read the null as the latter and
 * answered 200 { success: true } — telling the user their bank was removed
 * while the row and its live Plaid Item both survived. Under the revoke-before-
 * delete rule that is the worst possible answer to a failed read, and it is the
 * same defect getAllPlaidConnections' nullable return exists to prevent on the
 * list side. The distinction has to live HERE because this function is the only
 * place that ever sees `error`; a caller cannot recover it afterwards.
 *
 * The catch is a failure too, not an absence: createServerClient() throws on
 * missing env, and reporting that as "no such row" would resurrect the same bug
 * through the other door.
 *
 * Logs the error CODE only: the full row is selected here, and an error's
 * message or details can echo a value from it.
 */
export async function getPlaidConnectionByItemId(userId: string, itemId: string) {
  try {
    const supabase = createServerClient();
    const result = await supabase
      .from("plaid_connections")
      .select("*")
      .eq("user_id", userId)
      .eq("item_id", itemId)
      .maybeSingle();

    if (result.error) {
      console.error(
        "Error fetching Plaid connection by item_id: code",
        postgrestErrorCode(result.error) ?? "none"
      );
    }

    return connectionRowOrFailure(result);
  } catch (error) {
    console.error(
      "Error fetching Plaid connection by item_id: threw, code",
      postgrestErrorCode(error) ?? "none"
    );
    // `as const` keeps `ok` a literal type, so the union this function returns
    // stays discriminated and callers can still narrow on it.
    return { ok: false } as const;
  }
}

/**
 * A connection row as the webhook path needs it: the owner, the Item, and the
 * stored (encrypted) token the revocation module decrypts.
 */
export type ItemOwnedConnection = {
  user_id: string;
  item_id: string;
  access_token: string;
};

export type ItemConnectionsLookup =
  | { ok: true; rows: ItemOwnedConnection[] }
  | { ok: false };

function isItemOwnedConnection(row: unknown): row is ItemOwnedConnection {
  if (typeof row !== "object" || row === null) return false;
  const record = row as Record<string, unknown>;
  return (
    typeof record.user_id === "string" &&
    record.user_id !== "" &&
    typeof record.item_id === "string" &&
    typeof record.access_token === "string"
  );
}

/**
 * Decide what a by-item_id read means. Pure, for the same reason
 * connectionRowsOrNull is.
 *
 * An error, a non-array, or ANY row missing one of the three fields is a
 * failure, not a shorter list: the webhook route answers a failure with 500 so
 * Plaid retries, while a dropped row would read as "unknown item" and be
 * answered 200 — the webhook lost for good.
 */
export function connectionsByItemIdOrFailure(result: {
  data: unknown;
  error: unknown;
}): ItemConnectionsLookup {
  if (result.error) return { ok: false };
  if (!Array.isArray(result.data)) return { ok: false };
  const rows: ItemOwnedConnection[] = [];
  for (let i = 0; i < result.data.length; i++) {
    const row: unknown = result.data[i];
    if (!isItemOwnedConnection(row)) return { ok: false };
    rows.push({
      user_id: row.user_id,
      item_id: row.item_id,
      access_token: row.access_token,
    });
  }
  return { ok: true, rows };
}

/**
 * Every connection row for one Plaid item_id, ACROSS USERS. At most two.
 *
 * ⚠️ THIS IS THE ONE plaid_connections READ WITH NO user_id FILTER, and it is
 * deliberate. A Plaid webhook names an Item, not one of our users — its own
 * `user_id` field is Plaid's, not ours — so the owner can only be learned from
 * the row. The only input is an item_id from a payload whose Plaid signature has
 * already verified (plaidWebhookVerification.ts); no request body or query
 * reaches this function. Its single caller is the webhook route.
 *
 * Whether item_id is unique across users in the live table is unverified, so
 * this reads two rows: one means the owner is known, two means it is not, and
 * the caller acts on neither of the second.
 *
 * Logs the error code only, and only one of a symbolic shape (see
 * postgrestErrorCode), never a row: a row carries a stored token.
 */
export async function getPlaidConnectionsByItemIdAcrossUsers(
  itemId: string
): Promise<ItemConnectionsLookup> {
  try {
    const supabase = createServerClient();
    const result = await supabase
      .from("plaid_connections")
      .select("user_id,item_id,access_token")
      .eq("item_id", itemId)
      .limit(2);

    if (result.error) {
      console.error(
        "Error fetching Plaid connections by item_id: code",
        postgrestErrorCode(result.error) ?? "none"
      );
    }
    return connectionsByItemIdOrFailure(result);
  } catch {
    console.error("Error fetching Plaid connections by item_id: threw");
    return { ok: false };
  }
}

/**
 * Get an active Plaid connection for a user at a given institution, or null.
 *
 * Used for app-level duplicate detection (same user re-linking a bank they
 * already have). Only rows with a matching non-null institution_id are found,
 * so a row whose institution_id is NULL never takes part; the exchange path
 * does not store such rows.
 *
 * Duplicate detection in exchange-token runs it twice, with the same predicate:
 *  - BEFORE the exchange, with the institution_id from the client's Link
 *    metadata. That value is client-supplied, so this pass is a convenience that
 *    avoids minting an Item, not a boundary; exchange-token fails open on it.
 *  - AFTER the exchange, with the institution_id Plaid itself reports for the new
 *    Item (itemGet), and `excludeItemId` set to that new Item. This is the pass a
 *    client value cannot steer, and exchange-token fails closed on it.
 *
 * Returns the three states of ConnectionLookup rather than throwing, so the
 * failure is in the return type and each caller decides its fail direction
 * where the compiler can see it. A query error and a throw (createServerClient
 * throws on missing env) are both `{ ok: false }`; no active row is
 * `{ ok: true, connection: null }`. Logs the error code only.
 */
export async function getActivePlaidConnectionByInstitution(
  userId: string,
  institutionId: string,
  excludeItemId?: string
): Promise<
  ConnectionLookup<{ item_id: string; institution_name: string | null }>
> {
  try {
    const supabase = createServerClient();
    let query = supabase
      .from("plaid_connections")
      .select("item_id,institution_name")
      .eq("user_id", userId)
      .eq("institution_id", institutionId)
      .eq("status", "active");
    if (excludeItemId !== undefined) {
      query = query.neq("item_id", excludeItemId);
    }
    const result = await query.limit(1).maybeSingle();

    if (result.error) {
      console.error(
        "Error fetching Plaid connection by institution: code",
        postgrestErrorCode(result.error) ?? "none"
      );
    }
    return connectionRowOrFailure(result);
  } catch (error) {
    console.error(
      "Error fetching Plaid connection by institution: threw, code",
      postgrestErrorCode(error) ?? "none"
    );
    return { ok: false } as const;
  }
}

/**
 * How many plaid_connections rows this user has, or null if the count could
 * not be read.
 *
 * Every row counts, whatever its status: an errored connection still holds a
 * live Plaid Item until it is removed, so it occupies a slot.
 *
 * null rather than 0 on failure, for the reason getAllPlaidConnections gives:
 * a failed read reported as "none" would wave the connection limit through.
 */
export async function countPlaidConnections(
  userId: string
): Promise<number | null> {
  try {
    const supabase = createServerClient();
    const { count, error } = await supabase
      .from("plaid_connections")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);

    if (error) {
      console.error(
        "Error counting Plaid connections: code",
        postgrestErrorCode(error) ?? "none"
      );
      return null;
    }
    return typeof count === "number" ? count : null;
  } catch (error) {
    console.error(
      "Error counting Plaid connections: code",
      postgrestErrorCode(error) ?? "none"
    );
    return null;
  }
}

/**
 * The plaid_connections columns the callers of getAllPlaidConnections actually read.
 *
 * THIS IS NOT A SCHEMA DEFINITION. It is a view of the row, derived from the
 * call sites rather than from the table: `select("*")` returns every column and
 * this names only the four that are consumed. It is deliberately NOT exported,
 * so no other module can pick it up and read it as a description of the table.
 * A full-row type copied from supabase/migrations/ is the thing to avoid here —
 * the migrations directory is not the source of truth for this table, and the
 * interface this replaces contradicted those migration files in several ways at
 * once. Note what that does and does not establish: the live database has never
 * been queried here, so the old interface is known to disagree with the
 * migrations, not known to disagree with the live table. Either way it was not a
 * type anything could rely on.
 *
 * ⚠️ `access_token` holds CIPHERTEXT, not a usable Plaid token (PL1). Every
 * value in this column is `v<n>:<iv>:<authTag>:<ciphertext>` produced by
 * plaidTokenCrypto.ts, and the database enforces that shape with a CHECK
 * constraint. It CANNOT be handed to the Plaid SDK: it must first go through
 * `decryptPlaidAccessToken(row.access_token, userId)`, with a userId taken
 * verbatim from the verified token, because that userId is the additional
 * authenticated data the ciphertext is bound to.
 *
 * An earlier version of this comment said the opposite — that the value "is
 * passed straight to the Plaid SDK, which requires a string" — and that was
 * true when it was written. The type is still `string` because that is what
 * PostgREST returns for a TEXT column; the string is simply no longer a
 * credential. The compile-time type cannot express the difference, so the
 * guarantee that no route passes this field to the SDK undecrypted is held by
 * src/lib/__tests__/plaidTokenReadSites.test.ts instead.
 *
 * `status` is deliberately left as `string | null` rather than narrowed to
 * "active" | "error": the live schema is unverified, and the CHECK constraint in
 * the migration passes NULL. Callers compare it to "active" and that is enough.
 */
interface PlaidConnectionView {
  access_token: string;
  item_id: string;
  institution_name: string | null;
  status: string | null;
  /**
   * The account count recorded for the row's Item. Optional and untrusted:
   * absent where the column does not exist, NULL when the count is not known,
   * so a reader checks its shape before using it (plaidAccountCounts.ts).
   */
  account_count?: unknown;
}

/**
 * Decide what a plaid_connections list read means, given what PostgREST returned.
 *
 * Pure and exported so the distinction below has a regression line that needs no
 * database and no mock (mirroring the pure/IO split of plaidChatContext.ts and
 * plaidChatState.ts).
 *
 *   null      = the read FAILED; nothing is known about this user's rows.
 *   []        = the read SUCCEEDED and the user genuinely has no rows.
 *   [rows...] = the read succeeded and returned these rows, unfiltered.
 *
 * A response that is neither an error nor an array is not a shape PostgREST
 * produces for a list query. It is reported as a failure rather than as an empty
 * result, because "we don't know" is the honest reading of an unexpected shape
 * and is the direction that cannot invent a wrong answer.
 */
export function connectionRowsOrNull<T>(result: {
  data: T[] | null;
  error: unknown;
}): T[] | null {
  if (result.error) {
    return null;
  }
  if (!Array.isArray(result.data)) {
    return null;
  }
  return result.data;
}

/**
 * Get all Plaid connections for a user, or null if the read failed.
 *
 * Returning null rather than [] on failure is the point of this helper. An empty
 * array used to mean both "the query failed" and "this user has no bank
 * connected", so every caller reported a database hiccup as "no bank connected"
 * — which on the money screen shows the connect-a-bank card to an already
 * connected user and pushes them toward a duplicate connection row, and on the
 * dashboard clears the cached accounts and transactions.
 *
 * It returns null rather than throwing, and the reason is type-level, not
 * behavioral. `PlaidConnectionView[] | null` puts the failure case in the return
 * type, so a caller that ignores it does not compile; a throw is invisible to the
 * compiler and gets absorbed by whatever outer catch happens to be in scope.
 *
 * Its caller is the bank-data route (/api/finance/summary). It converts the null
 * straight back into a throw and lands in its own outer catch, so a failed read
 * is answered with the 500 and the generic "There was a problem reaching your
 * bank" that handlePlaidError produces for any error carrying no Plaid
 * error_code — which is also what throwing from here would produce.
 *
 * The revocation paths do not read through this helper; they use
 * getRevocableConnections below, which keeps the same null-versus-[] contract.
 * That contract is what lets /api/account/delete answer a failed read by
 * REFUSING to delete the account: a failed read reported as [] would delete an
 * account whose bank connections were never revoked, with the tokens that could
 * have revoked them.
 *
 * What the null does buy at the bank-data route is not the 500 — it is not
 * emitting the 404. That 404's wording is string-matched by the money and dashboard screens;
 * a generic 500 matches nothing, so the connect-a-bank card stays hidden and the
 * cached data survives.
 *
 * Rows are returned UNFILTERED, including status != 'active'. Callers filter for
 * themselves, and filtering here in SQL would re-merge "no rows" with "rows, none
 * active" — the distinction this helper exists to keep.
 */
export async function getAllPlaidConnections(
  userId: string
): Promise<PlaidConnectionView[] | null> {
  try {
    const supabase = createServerClient();
    const result = await supabase
      .from("plaid_connections")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (result.error) {
      console.error("Error fetching Plaid connections:", result.error);
    } else if (!Array.isArray(result.data)) {
      // The other path connectionRowsOrNull folds to null. Without this line it
      // is the one failure exit that logs nothing, leaving a caller's own
      // "Failed to read Plaid connections" as the only trace and no clue as to
      // why. Logs the SHAPE only, never the payload: a row carries a Plaid
      // access token.
      console.error(
        "Error fetching Plaid connections: unexpected payload shape, data was",
        result.data === null ? "null" : typeof result.data
      );
    }

    return connectionRowsOrNull<PlaidConnectionView>(result);
  } catch (error) {
    console.error("Error fetching Plaid connections:", error);
    return null;
  }
}

/**
 * Every connection row for one user, with only the two columns a revocation
 * reads, or null if the read failed.
 *
 * The revocation paths read through this helper and its single-row sibling
 * below instead of the full-row helpers, so a revocation is handed the Item id
 * and the stored token and nothing else from the row. The return type is
 * stated rather than inferred: the client here is not generic over the schema,
 * so the column list is not what the compiler sees.
 *
 * Same contract as getAllPlaidConnections: null means the read FAILED, [] means
 * the user genuinely has no rows, and rows are returned unfiltered by status —
 * an errored connection still holds a live Plaid Item that must be revoked.
 *
 * Logs the error CODE only: a row carries a stored token.
 */
export async function getRevocableConnections(
  userId: string
): Promise<RevocableConnection[] | null> {
  try {
    const supabase = createServerClient();
    const result = await supabase
      .from("plaid_connections")
      .select("item_id,access_token")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (result.error) {
      console.error(
        "Error fetching revocable Plaid connections: code",
        postgrestErrorCode(result.error) ?? "none"
      );
    } else if (!Array.isArray(result.data)) {
      console.error(
        "Error fetching revocable Plaid connections: unexpected payload shape, data was",
        result.data === null ? "null" : typeof result.data
      );
    }

    return connectionRowsOrNull<RevocableConnection>(result);
  } catch (error) {
    console.error(
      "Error fetching revocable Plaid connections: threw, code",
      postgrestErrorCode(error) ?? "none"
    );
    return null;
  }
}

/**
 * One user's connection row for one item_id, with only the two columns a
 * revocation reads. The three states are those of getPlaidConnectionByItemId:
 * `{ ok: false }` is a failed read, including a thrown client construction,
 * and never an absent row.
 *
 * Logs the error CODE only: a row carries a stored token.
 */
export async function getRevocableConnectionByItemId(
  userId: string,
  itemId: string
): Promise<ConnectionLookup<RevocableConnection>> {
  try {
    const supabase = createServerClient();
    const result = await supabase
      .from("plaid_connections")
      .select("item_id,access_token")
      .eq("user_id", userId)
      .eq("item_id", itemId)
      .maybeSingle();

    if (result.error) {
      console.error(
        "Error fetching revocable Plaid connection by item_id: code",
        postgrestErrorCode(result.error) ?? "none"
      );
    }

    return connectionRowOrFailure<RevocableConnection>(result);
  } catch (error) {
    console.error(
      "Error fetching revocable Plaid connection by item_id: threw, code",
      postgrestErrorCode(error) ?? "none"
    );
    return { ok: false } as const;
  }
}

/**
 * Store Plaid connection in database.
 *
 * THIS FUNCTION IS THE ENCRYPTION BOUNDARY (PL1). It is the only place in the
 * repo that writes plaid_connections.access_token, so encrypting here — rather
 * than at the one caller — means a future second caller cannot forget to. The
 * `accessToken` parameter is PLAINTEXT, as Plaid issued it; what reaches the
 * database is ciphertext.
 *
 * `userId` is doing two jobs: it is the row's owner AND the additional
 * authenticated data the ciphertext is bound to. It must be the value from the
 * verified token, unmodified — no trim, no casing change — because every read
 * site has to reproduce it byte-for-byte to decrypt.
 *
 * It never throws, and every failure is reported by KIND, because the caller
 * has a freshly minted Plaid Item in hand and has to decide whether to revoke
 * it: an encryption failure and an ordinary database failure leave nothing
 * stored and the Item must be revoked, while `unique_violation` may mean a row
 * for this (user_id, item_id) already exists, in which case the Item must NOT
 * be revoked; the caller reads that row before deciding. A throw would bypass
 * that decision entirely. There is no branch here that
 * stores a plaintext token.
 *
 * `institutionId` is Plaid's own id for the Item and is never null here: the
 * exchange path refuses an Item Plaid reports no institution id for instead of
 * storing it, so every row this function writes can take part in duplicate
 * detection.
 *
 * The row is written by the database function plaid_connection_store_counted,
 * never by a direct insert. The function takes a per-user lock, counts the
 * user's rows whatever their status, and inserts only while the count is below
 * `maxConnections`; at or above it, it writes nothing and answers
 * `limit_reached`, reported here as kind `limit`. With
 * `enforceAccountLimit`, it also writes nothing when a row of the user has no
 * account count (`account_count_unknown`, kind `account_unknown`) or when the
 * user's recorded accounts plus `accountCount` would exceed `maxAccounts`
 * (`account_limit_reached`, kind `account_limit`). That is what holds both
 * limits when two exchanges of the same user run at once. The limits and the
 * switch are the caller's arguments; this function holds no value of its own.
 * `accountCount` is null only for a count that could not be read while the
 * account limit is not enforced.
 *
 * The function answers a text and never the row: nothing reads the stored
 * row back, and a returned row would carry the ciphertext. An answer that is
 * none of the four words is a `db` failure with no SQLSTATE, which the caller
 * treats as a store that may have committed.
 *
 * Logs the error CODE only. A PostgREST error's `details` can echo the failing
 * row ("Failing row contains (...)" on a CHECK violation), and that row holds
 * the ciphertext.
 */
export async function storePlaidConnection(
  userId: string,
  accessToken: string,
  itemId: string,
  institutionName: string,
  institutionId: string,
  maxConnections: number,
  accountCount: number | null,
  maxAccounts: number,
  enforceAccountLimit: boolean
): Promise<PlaidConnectionStore> {
  let encryptedAccessToken: string;
  try {
    encryptedAccessToken = encryptPlaidAccessToken(accessToken, userId);
  } catch (error) {
    console.error(
      "Error storing Plaid connection: encryption failed, reason",
      isPlaidTokenCryptoError(error) ? error.reason : "unknown"
    );
    return { ok: false, kind: "crypto", dbErrorCode: null };
  }

  try {
    const supabase = createServerClient();
    const { data, error } = await supabase.rpc("plaid_connection_store_counted", {
      p_user_id: userId,
      p_access_token: encryptedAccessToken,
      p_item_id: itemId,
      p_institution_name: institutionName,
      p_institution_id: institutionId,
      p_max_connections: maxConnections,
      p_account_count: accountCount,
      p_max_accounts: maxAccounts,
      p_enforce_account_limit: enforceAccountLimit,
    });

    const result = storeResultFromRpc(data, error);
    if (
      !result.ok &&
      (result.kind === "db" || result.kind === "unique_violation")
    ) {
      console.error(
        "Error storing Plaid connection: code",
        result.dbErrorCode ?? "none"
      );
    }
    return result;
  } catch (error) {
    const dbErrorCode = postgrestErrorCode(error);
    console.error("Error storing Plaid connection: threw, code", dbErrorCode ?? "none");
    return { ok: false, kind: "db", dbErrorCode };
  }
}

/**
 * What one store of a plaid_connections row did.
 *
 * `limit` means the database function counted the user's rows at or above the
 * limit under its lock and wrote nothing; it carries no code. `account_limit`
 * and `account_unknown` are its two answers about linked accounts: nothing was
 * written either, and they carry no code.
 *
 * `unique_violation` is PostgreSQL's SQLSTATE 23505, and the code does not
 * say which constraint was violated. It can be the row for this
 * (user_id, item_id) already existing, or, in a database that has the unique
 * index on (user_id, institution_id) over active rows, another Item's active
 * row at the same institution; a primary-key collision would arrive with the
 * same code. The caller reads the user's row for the Item to tell them apart
 * before it reports success or revokes anything.
 */
export type PlaidConnectionStore =
  | { ok: true }
  | {
      ok: false;
      kind:
        | "crypto"
        | "unique_violation"
        | "db"
        | "limit"
        | "account_limit"
        | "account_unknown";
      dbErrorCode: string | null;
    };

/**
 * The marker for an answer from plaid_connection_store_counted that is none of
 * its words. Its shape cannot collide with a SQLSTATE, so the caller reads it
 * as a store that may have committed and reads the row again.
 */
export const UNEXPECTED_STORE_ANSWER = "UNEXPECTED_ANSWER";

/**
 * Pure, so every answer of the store function is decided by a test rather
 * than read. An error is decided as before (storeResultFromInsert); with no
 * error, only the exact text `stored` is success, and only the exact texts
 * `limit_reached`, `account_limit_reached` and `account_count_unknown` are the
 * refusals. Anything else (null, a number, another text, an object) is an
 * ambiguous `db` failure, never success.
 */
export function storeResultFromRpc(data: unknown, error: unknown): PlaidConnectionStore {
  if (error) {
    return storeResultFromInsert(error);
  }
  if (data === "stored") {
    return { ok: true };
  }
  if (data === "limit_reached") {
    return { ok: false, kind: "limit", dbErrorCode: null };
  }
  if (data === "account_limit_reached") {
    return { ok: false, kind: "account_limit", dbErrorCode: null };
  }
  if (data === "account_count_unknown") {
    return { ok: false, kind: "account_unknown", dbErrorCode: null };
  }
  return { ok: false, kind: "db", dbErrorCode: UNEXPECTED_STORE_ANSWER };
}

/**
 * The accounts a person has linked, as recorded: `accounts` null means a row
 * has no usable count, so the sum is not known. `{ ok: false }` is a read that
 * failed.
 */
export type PlaidAccountUsage =
  | { ok: false }
  | { ok: true; accounts: number | null };

/**
 * Pure: a payload that is not a list is a failed read; one row without a
 * non-negative integer count makes the sum unknown, never smaller; no rows is
 * zero.
 */
export function accountUsageFromRows(result: {
  data: unknown;
  error: unknown;
}): PlaidAccountUsage {
  if (result.error || !Array.isArray(result.data)) {
    return { ok: false };
  }
  let total = 0;
  for (let i = 0; i < result.data.length; i++) {
    const row = result.data[i] as { account_count?: unknown } | null;
    const count = storedAccountCount(row?.account_count);
    if (count === null) {
      return { ok: true, accounts: null };
    }
    total += count;
  }
  return { ok: true, accounts: total };
}

/**
 * The sum of the account counts over every row this user stored, whatever its
 * status, as the store function sums them. It never throws; the log line
 * carries the error's code only.
 *
 * `.eq("user_id", userId)` is the access-control boundary: createServerClient
 * bypasses RLS. The userId must come from a verified token.
 */
export async function readPlaidAccountUsage(
  userId: string
): Promise<PlaidAccountUsage> {
  try {
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from("plaid_connections")
      .select("account_count")
      .eq("user_id", userId);
    if (error) {
      console.error(
        "Error reading Plaid account counts: code",
        postgrestErrorCode(error) ?? "none"
      );
    }
    return accountUsageFromRows({ data, error });
  } catch (error) {
    console.error(
      "Error reading Plaid account counts: threw, code",
      postgrestErrorCode(error) ?? "none"
    );
    return { ok: false };
  }
}

/**
 * What one write of a connection's account count did. `updated`, `unchanged`
 * and `not_found` are the database function's own answers; `error` is every
 * other outcome, with the error's code or null.
 */
export type AccountCountWrite =
  | { kind: "updated" | "unchanged" | "not_found" }
  | { kind: "error"; code: string | null };

/**
 * The marker for an answer from plaid_connection_account_count_set that is
 * none of its three words. Its shape cannot collide with a SQLSTATE.
 */
export const UNEXPECTED_COUNT_ANSWER = "UNEXPECTED_ANSWER";

/**
 * Pure, so every answer of the count function is decided by a test rather
 * than read: only its three exact words are answers; an error, or any other
 * data, is `error`.
 */
export function accountCountWriteFromRpc(data: unknown, error: unknown): AccountCountWrite {
  if (error) {
    return { kind: "error", code: postgrestErrorCode(error) };
  }
  if (data === "updated" || data === "unchanged" || data === "not_found") {
    return { kind: data };
  }
  return { kind: "error", code: UNEXPECTED_COUNT_ANSWER };
}

/**
 * Records the account count of one of the user's connections, through the
 * database function plaid_connection_account_count_set, which takes the same
 * per-user lock as the store and writes account_count only, on the row of
 * this user and this item_id.
 *
 * `userId` must be the verified token's id. It never throws and logs nothing:
 * every outcome comes back as a kind, and the caller writes the one line.
 */
export async function setPlaidConnectionAccountCount(
  userId: string,
  itemId: string,
  accountCount: number
): Promise<AccountCountWrite> {
  try {
    const supabase = createServerClient();
    const { data, error } = await supabase.rpc("plaid_connection_account_count_set", {
      p_user_id: userId,
      p_item_id: itemId,
      p_account_count: accountCount,
    });
    return accountCountWriteFromRpc(data, error);
  } catch (error) {
    return { kind: "error", code: postgrestErrorCode(error) };
  }
}

/** Pure, so the 23505 decision is executed by a test rather than read. */
export function storeResultFromInsert(error: unknown): PlaidConnectionStore {
  if (!error) {
    return { ok: true };
  }
  const dbErrorCode = postgrestErrorCode(error);
  return {
    ok: false,
    kind: dbErrorCode === "23505" ? "unique_violation" : "db",
    dbErrorCode,
  };
}

/**
 * What one plaid_connections delete did.
 *
 * `deleted` is the row count, taken from `.select("id")` — a PostgREST delete
 * returns the deleted rows when a representation is requested, so `data.length`
 * IS the count. Same construction /api/account/delete already uses for the
 * public.users row, and for the same reason: without it, a delete that matched
 * NO rows is indistinguishable from one that removed the row, because PostgREST
 * reports neither an error nor a count for a zero-row delete.
 *
 * `deleted: 0` is NOT an error here — it is a COUNTED zero, from a
 * representation that came back empty. The caller decides what it means; see the
 * comment on the delete in plaidRevocation.ts. A count above 1 is not reachable
 * on the normal path either: `UNIQUE (user_id, item_id)` (live schema as
 * observed 2026-09-25) makes more than one matching row impossible, so a count
 * above 1 would mean the schema changed.
 *
 * ⚠️ A MISSING representation is a FAILURE, not a zero. "The query returned no
 * rows" and "the query did not tell us how many rows" are different facts, and
 * only the first is safe to treat as success — the second would be folded into
 * ok: true by the caller and counted as a cleared connection by the
 * account-deletion gate, while the row may still be there.
 *
 * `dbErrorCode` is PostgREST's own `code` (or a thrown error's), and nothing
 * else — never `message`, `details` or `hint`, any of which can carry a value.
 * `null` means no code was readable, and TWO different faults arrive that way: a
 * thrown createServerClient (on missing env it throws, and the thrown Error has no
 * PostgREST code at all) and a PostgREST error whose object carried no `code`. The
 * missing-representation path carries the marker `"NO_REPRESENTATION"` instead of
 * a null, so `db_error=` in the log tells those two apart — one is an environment
 * or transport fault, the other is a query that answered without the count it was
 * asked for. The marker's shape cannot collide with a SQLSTATE or a node errno.
 * A third value, `"invalid"`, means the error did carry a string code but not
 * one of a symbolic shape (see postgrestErrorCode); the string is not kept.
 */
export type PlaidRowDeletion =
  | { ok: true; deleted: number }
  | { ok: false; dbErrorCode: string | null };

/**
 * The error's `code` and nothing else, for a log line.
 *
 * Total by construction: an absent or non-string code becomes null. A string
 * is returned only when it has the shape of a symbolic code — a SQLSTATE
 * ("42501"), a PostgREST code ("PGRST301"), a node code ("ENOENT"). A string
 * of any other shape (empty, padded, multi-line, containing `=` or spaces, or
 * longer than the bound) becomes the literal "invalid" and is never echoed,
 * not even in part: the value is interpolated into single-line `key=value` log
 * records, and a cleaned-up fragment of an unexpected string is still
 * something this function did not vet. The same rule as errorCodeField in
 * accountDeletion.ts, which keeps its own copy so that module imports no IO.
 *
 * Callers that DECIDE on the result compare it with a well-formed SQLSTATE, so
 * "invalid" is to them a failure with no usable code: it is not 23505 for
 * storeResultFromInsert, and it is not a definite rejection for
 * isDefiniteDbRejection (plaidExchange.ts), which re-reads the row instead.
 */
export function postgrestErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as Record<string, unknown>).code;
  if (typeof code !== "string") return null;
  return /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : "invalid";
}

/**
 * Delete one Plaid connection row, and report how many rows that removed.
 *
 * The row count is the whole reason this returns a shape rather than a boolean.
 * `.select("id")` asks PostgREST for a representation, so the deleted rows come
 * back and `data.length` IS the count — the same construction
 * /api/account/delete uses for the public.users row. Without it a delete that
 * matched NO rows is indistinguishable from one that removed the row: PostgREST
 * reports neither an error nor a count for a zero-row delete, so the previous
 * `true` meant only "the query returned without an error".
 *
 * This function does not decide what 0 means. It is success at the only caller
 * (absence is the target state), and it is a DECISION made there with the
 * number in hand. It does decide that a response carrying NO count is a failure
 * rather than a zero — see the type above.
 *
 * ⚠️ `.eq("user_id", userId)` is the access-control boundary, not a
 * convenience: createServerClient runs as service-role and therefore bypasses
 * RLS. The userId must come from a verified token.
 *
 * The three console.error lines stay. `dbErrorCode` distinguishes the
 * missing-representation case by marker, but a thrown createServerClient and a
 * PostgREST error carrying no code both arrive as null, and these lines are the
 * only trace that separates those two: the thrown case says "threw". Each line
 * carries the error's code and never the error itself, whose message or
 * details can echo a value.
 */
export async function deletePlaidConnection(
  userId: string,
  itemId: string
): Promise<PlaidRowDeletion> {
  try {
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from("plaid_connections")
      .delete()
      .eq("user_id", userId)
      .eq("item_id", itemId)
      .select("id");

    if (error) {
      const dbErrorCode = postgrestErrorCode(error);
      console.error("Error deleting Plaid connection: code", dbErrorCode ?? "none");
      return { ok: false, dbErrorCode };
    }

    // NO REPRESENTATION IS "WE DO NOT KNOW", NOT "ZERO ROWS". `.select("id")`
    // asks for one, so a response that is not an array did not answer the
    // question this function was asked. Reporting it as deleted: 0 would be a
    // success the caller folds into ok: true — and that is the number
    // /api/account/delete's gate is computed from, so a row could survive while
    // the account around it is deleted. Failing is the direction that cannot
    // invent an answer, and it mirrors connectionRowsOrNull, which reports an
    // unexpected payload shape as a failed read for the same reason.
    //
    // Logs the SHAPE only, never the payload: a plaid_connections row carries an
    // access token.
    if (!Array.isArray(data)) {
      console.error(
        "Error deleting Plaid connection: no representation returned, data was",
        data === null ? "null" : typeof data
      );
      // A MARKER, NOT A NULL. `null` means "a failure carrying no readable code",
      // which is also what a thrown createServerClient produces — and those two
      // need different answers from whoever reads `db_error=` in the log: one is a
      // Supabase or environment fault, this one is a query that came back without
      // the representation it was asked for. Underscores and capitals cannot
      // collide with a PostgreSQL SQLSTATE (five alphanumerics) or a node errno
      // (`ENOENT`-style), so the marker stays distinguishable from a real code.
      return { ok: false, dbErrorCode: "NO_REPRESENTATION" };
    }

    return { ok: true, deleted: data.length };
  } catch (error) {
    const dbErrorCode = postgrestErrorCode(error);
    console.error(
      "Error deleting Plaid connection: threw, code",
      dbErrorCode ?? "none"
    );
    return { ok: false, dbErrorCode };
  }
}

/**
 * The re-auth signal the frontend keys on. `money`'s fetchData shows its
 * "Re-link bank" affordance on exactly this string, so it is a contract, not a
 * label — do not rename it without changing every consumer.
 */
const RELINK_ERROR_TYPE = "ITEM_LOGIN_REQUIRED";

/**
 * User-facing strings. These are rendered VERBATIM: every consumer reads the
 * response body's `error` key through `readErrorMessage` and puts it straight
 * on screen. That is why an internal message must never reach this object — the
 * defect this mapping replaces surfaced axios' own "Request failed with status
 * code 400" to users. The raw error is still logged by each route before it
 * gets here, so nothing is lost for diagnosis.
 */
const RELINK_MESSAGE = "Bank connection expired. Please re-link your account.";
const GENERIC_MESSAGE = "There was a problem reaching your bank. Please try again.";

type MappedPlaidError = {
  status: number;
  errorType?: string;
  message: string;
};

/**
 * Map a Plaid error_code to an HTTP response shape.
 *
 * Allow-list by construction: only the codes named here get a specific
 * treatment, and only the two re-auth codes are allowed to produce
 * RELINK_ERROR_TYPE. An unrecognised code can never acquire it by accident,
 * which is what keeps a configuration failure from being presented to the user
 * as "your bank connection expired" (see INVALID_API_KEYS below).
 */
function mapPlaidError(
  code: string | undefined,
  status: number | undefined
): MappedPlaidError {
  // Not a Plaid API error at all — a Supabase failure, a runtime TypeError, a
  // thrown primitive. Nothing to diagnose from the client's side.
  if (code === undefined) {
    return { status: 500, message: GENERIC_MESSAGE };
  }

  switch (code) {
    // Both mean "the user must re-authenticate with their bank", so they are
    // normalised onto one errorType and the frontend needs only one branch.
    case "ITEM_LOGIN_REQUIRED":
    case "INVALID_ACCESS_TOKEN":
      return {
        status: 401,
        errorType: RELINK_ERROR_TYPE,
        message: RELINK_MESSAGE,
      };

    // OUR credentials are wrong (wrong secret, or a PLAID_ENV that does not
    // match the key pair) — nothing about the USER's connection is broken.
    // Deliberately NOT the re-link type and deliberately worded without any
    // suggestion to reconnect: prompting a re-link here would send the user in
    // a loop they cannot exit, and could mint a duplicate connection row.
    case "INVALID_API_KEYS":
      return {
        status: 500,
        errorType: "CONFIGURATION_ERROR",
        message: "Bank data is temporarily unavailable. Please try again later.",
      };

    case "RATE_LIMIT_EXCEEDED":
      return {
        status: 429,
        errorType: "RATE_LIMIT_EXCEEDED",
        message:
          "Too many requests to your bank. Please try again in a few minutes.",
      };

    default: {
      // A Plaid error we have not mapped individually. Surface Plaid's own
      // status when it is a 4xx (the client's request was refused); anything
      // else — a Plaid 5xx, or a transport failure with no response — is our
      // problem to report as a 500.
      const isClientError =
        typeof status === "number" && status >= 400 && status <= 499;
      return {
        status: isClientError ? status : 500,
        errorType: "PLAID_ERROR",
        message: GENERIC_MESSAGE,
      };
    }
  }
}

/**
 * Turn a caught Plaid error into the HTTP response for it.
 *
 * Judgment is made on the Plaid `error_code`, never on `error.message`: the SDK
 * rejects with an AxiosError whose message axios builds as "Request failed with
 * status code <n>", so the previous message-matching branches could not match
 * and every Plaid failure collapsed into a 500.
 *
 * This function does NOT write connection state. Marking a connection as
 * errored has to move together with the frontend's hasActive/connect-card
 * contract, so it is deliberately absent here — a mapping that returned 401
 * AND flipped a row to "error" would hide the re-link affordance on the next
 * page load and could produce a duplicate connection row.
 */
export function handlePlaidError(error: unknown): NextResponse {
  const code = getPlaidErrorCode(error);
  const mapped = mapPlaidError(code, getPlaidErrorStatus(error));

  // Named decision line for live verification. Both values are allow-listed by
  // the redaction layer, so this cannot print a credential or a balance.
  console.error(
    `[plaid-error] code=${code ?? "none"} -> status=${mapped.status} errorType=${
      mapped.errorType ?? "none"
    }`
  );

  return NextResponse.json(
    {
      error: mapped.message,
      ...(mapped.errorType ? { errorType: mapped.errorType } : {}),
      ...(code ? { errorCode: code } : {}),
    },
    { status: mapped.status }
  );
}
