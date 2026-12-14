import { CONSENT_ITEMS, LEGAL_VERSIONS } from "@/lib/legalVersions";

/**
 * A fake public.user_consents for route tests that run the real
 * resolveRequestAuth: the signed-in user has accepted the current version of
 * every legal document, so the sign-in check lets the request through and the
 * test sees the route's own behavior. apiConsentGate.test.ts covers the check
 * itself.
 *
 * Use it inside a client fake's `from`, which runs at request time:
 *   from: withAcceptedConsent(otherTables)
 */

export function acceptedConsentRows(): Array<Record<string, string>> {
  return CONSENT_ITEMS.map((item) => ({
    item,
    version_name: LEGAL_VERSIONS[item].name,
    content_sha256: LEGAL_VERSIONS[item].sha256,
  }));
}

export function acceptedConsentTable() {
  return {
    select: () => ({
      eq: async () => ({ data: acceptedConsentRows(), error: null }),
    }),
  };
}

/**
 * A `from` that answers user_consents with accepted rows and hands every other
 * table to `rest` (or throws, when there is none).
 */
export function withAcceptedConsent(
  rest?: (table: string) => unknown
): (table: string) => unknown {
  return (table: string) => {
    if (table === "user_consents") return acceptedConsentTable();
    if (rest) return rest(table);
    throw new Error(`unexpected table ${table}`);
  };
}
