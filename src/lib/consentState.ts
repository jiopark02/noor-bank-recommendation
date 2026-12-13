import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CONSENT_ITEMS,
  LEGAL_VERSIONS,
  type ConsentItem,
  type LegalVersion,
} from "@/lib/legalVersions";
import { settleWithin } from "@/lib/sessionFlow";

/**
 * Whether a user has accepted the current version of every document
 * (legalVersions.ts), read from public.user_consents.
 *
 * One decision for every reader: the page middleware (under the user's own
 * session), the API's sign-in check and POST /api/consent (with the
 * service-role client). A read that fails, throws, times out or answers in an
 * unexpected shape is "unavailable", never "missing" and never "current": a
 * caller that must decide refuses on it.
 *
 * The user id passed in must come from a verified token, never from a request
 * body.
 *
 * A stored row counts by its item and the sha256 of the text it accepted. Its
 * version name is a label kept with it and is not compared: the table's key
 * holds no name, so a row for the same text under another name is left as it
 * is when the acceptance is recorded again, and comparing the name would leave
 * that user unable to pass. What a submission must name is checked by
 * POST /api/consent, not here.
 */

export type ConsentState = "current" | "missing";
export type ConsentRead = ConsentState | "unavailable";

/** The versions whose text a record may carry for the user to count as having accepted. */
export const ENTRY_ACCEPTED_VERSIONS: Record<ConsentItem, readonly LegalVersion[]> = {
  terms: [LEGAL_VERSIONS.terms],
  privacy: [LEGAL_VERSIONS.privacy],
};

/** How long a reader waits for the rows before it answers "unavailable". */
export const CONSENT_READ_TIMEOUT_MS = 3000;

export const CONSENT_COLUMNS = "item, version_name, content_sha256";

export type ConsentRowsQuery = (
  userId: string
) => PromiseLike<{ data: unknown; error: unknown }>;

/** The user's rows, read through `client` (RLS applies to a user's session). */
export function consentRowsReader(client: Pick<SupabaseClient, "from">): ConsentRowsQuery {
  return (userId) =>
    client.from("user_consents").select(CONSENT_COLUMNS).eq("user_id", userId);
}

function rowMatches(row: unknown, item: ConsentItem, version: LegalVersion): boolean {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  return r.item === item && r.content_sha256 === version.sha256;
}

/** "current" only when every item has a row carrying the text of one of its accepted versions. */
export function decideConsent(rows: readonly unknown[]): ConsentState {
  const accepted = CONSENT_ITEMS.every((item) =>
    ENTRY_ACCEPTED_VERSIONS[item].some((version) =>
      rows.some((row) => rowMatches(row, item, version))
    )
  );
  return accepted ? "current" : "missing";
}

export async function readConsent(
  query: ConsentRowsQuery,
  userId: string,
  timeoutMs: number = CONSENT_READ_TIMEOUT_MS
): Promise<ConsentRead> {
  try {
    const outcome = await settleWithin(query(userId), timeoutMs);
    if (outcome.timedOut) return "unavailable";
    const { data, error } = outcome.value;
    if (error) return "unavailable";
    if (!Array.isArray(data)) return "unavailable";
    return decideConsent(data);
  } catch {
    return "unavailable";
  }
}
