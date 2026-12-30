import { NextResponse } from "next/server";
import type { AuthFailureCause } from "@/lib/authFailureCause";
import { HOUSEHOLD_MESSAGES, SERVER_FAULT_MESSAGE } from "@/lib/householdCopy";
import { CONSENT_CODES, CONSENT_MESSAGES } from "@/lib/consentCopy";

/**
 * The one place a route a signed-in user calls builds its answer to a refused
 * authentication. Every such route keeps this order and these answers:
 *   1. Supabase configuration, then authentication: resolveRequestAuth (or
 *      authenticateWithCause, which calls it) checks both, and its cause goes
 *      to authRefusalResponse unchanged. No configuration check of the route's
 *      own comes before it, so a caller who is not signed in learns nothing
 *      about the route's own settings (step 2). Supabase's cannot be hidden:
 *      without the URL or the anon key every request is a 503, and without
 *      the service-role key so is every request that carries a token, since
 *      the token cannot be checked. That answer says the service cannot sign
 *      anyone in right now; its code does not name the missing setting.
 *   2. Then the route's own configuration (Plaid, the token encryption key and
 *      so on), answered with the route's own 503 and code.
 *   3. Then the work.
 * A cause about the request is a plain 401; a cause on our side is a 503 with
 * a code; a valid token whose user has not accepted the current legal
 * documents is a 403 with a code. Only our side is logged.
 *
 * A new route file under src/app/api is classified in
 * src/lib/__tests__/apiRouteAuthRule.test.ts, which fails until it is.
 */

/**
 * The routes that answer a refused request through authRefusalResponse. Each
 * label is a code-defined constant, so it can be written to a log as it is.
 */
export type AuthRefusalRoute =
  | "chat"
  | "chat-history"
  | "plaid-connections"
  | "account-delete"
  | "finance-summary"
  | "finance-deposit-accounts"
  | "plaid-disconnect"
  | "plaid-relink"
  | "plaid-exchange-token"
  | "plaid-create-link-token"
  | "account-export"
  | "account-residence"
  | "tax-answer"
  | "auth-sync-profile"
  | "consent";

/**
 * The answer to a refusal for a missing or unreadable acceptance of the legal
 * documents, or null for every other cause. A signed-in user who has not
 * accepted gets 403 CONSENT_REQUIRED, never a 401, so the client does not take
 * it for an ended session; an acceptance that could not be read is ours to
 * report, 503 CONSENT_UNAVAILABLE. Routes that write their own refusal answer
 * these two causes with this, before their own 401.
 */
export function consentRefusal(
  cause: AuthFailureCause
): { status: number; body: { error: string; code: string } } | null {
  if (cause === "consent_missing") {
    return {
      status: 403,
      body: { error: CONSENT_MESSAGES.CONSENT_REQUIRED, code: CONSENT_CODES.CONSENT_REQUIRED },
    };
  }
  if (cause === "consent_unavailable") {
    return {
      status: 503,
      body: { error: SERVER_FAULT_MESSAGE, code: CONSENT_CODES.CONSENT_UNAVAILABLE },
    };
  }
  return null;
}

/**
 * The answer to a request resolveRequestAuth refused.
 *
 * A cause that is about our configuration or about the auth server is ours to
 * report, not the caller's session:
 *   - supabase_unconfigured, client_unavailable: 503 ADMIN_UNCONFIGURED. The
 *     second is what a missing service-role key looks like from here, since
 *     the server client's constructor throws without it.
 *   - auth_unreachable: 503 AUTH_UNAVAILABLE.
 *   - consent_unavailable: 503 CONSENT_UNAVAILABLE (consentRefusal).
 * consent_missing is a 403 CONSENT_REQUIRED (consentRefusal) and is not
 * logged. Every other cause is about the request itself and keeps the plain
 * 401.
 *
 * A request with no usable Authorization header still gets the 401 when only
 * the service-role key is missing; a missing Supabase URL or anon key is
 * checked before the header is read, so every request then gets the 503.
 *
 * Only a 503 is logged, as one line built from two code-defined constants. This
 * function is not given the request, so no header, token, body or user id can
 * reach the line.
 */
export function authRefusalResponse(
  route: AuthRefusalRoute,
  cause: AuthFailureCause
): NextResponse {
  switch (cause) {
    case "supabase_unconfigured":
    case "client_unavailable":
      console.error(`[auth-gate] route=${route} refused=${cause}`);
      return NextResponse.json(
        { error: SERVER_FAULT_MESSAGE, code: "ADMIN_UNCONFIGURED" },
        { status: 503 }
      );
    case "auth_unreachable":
      console.warn(`[auth-gate] route=${route} refused=${cause}`);
      return NextResponse.json(
        { error: HOUSEHOLD_MESSAGES.AUTH_UNAVAILABLE, code: "AUTH_UNAVAILABLE" },
        { status: 503 }
      );
    case "consent_unavailable": {
      console.warn(`[auth-gate] route=${route} refused=${cause}`);
      const refusal = consentRefusal(cause);
      return NextResponse.json(refusal?.body, { status: refusal?.status ?? 503 });
    }
    case "consent_missing": {
      const refusal = consentRefusal(cause);
      return NextResponse.json(refusal?.body, { status: refusal?.status ?? 403 });
    }
    case "no_header":
    case "not_bearer":
    case "empty_token":
    case "token_rejected":
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    default: {
      // A cause added to AuthFailureCause without an answer here fails to
      // compile instead of falling into one of the answers above.
      const unhandled: never = cause;
      return unhandled;
    }
  }
}
