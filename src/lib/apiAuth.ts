import { NextRequest } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createServerClient, createAdminClient, isSupabaseConfigured } from "@/lib/supabase";
import {
  classifyGetUserFailure,
  type AuthFailureCause,
} from "@/lib/authFailureCause";
import { consentRowsReader, readConsent } from "@/lib/consentState";
import { asAdminRole, type AdminRole } from "@/lib/adminRole";

export type RequestAuthResult =
  | { ok: true; user: User }
  | { ok: false; cause: AuthFailureCause };

/**
 * `consent: "exempt"` skips the acceptance check below. Only the routes a
 * signed-in user needs before accepting, or to leave, pass it: recording the
 * acceptance, the profile row written at sign-in, account deletion and export
 * with their reauthentication, and signing other sessions out.
 * apiConsentGate.test.ts holds which files pass it.
 */
export type RequestAuthOptions = { consent: "exempt" };

function refused(cause: AuthFailureCause): RequestAuthResult {
  return { ok: false, cause };
}

/**
 * Resolve the authenticated Supabase user from a Bearer access token, and say
 * why when there is none. Do not trust client-supplied identity in body or
 * query string.
 *
 * Never throws. The causes are listed in authFailureCause.ts; a verification
 * error refuses the request even when a user object comes back with it.
 *
 * ⚠️ isSupabaseConfigured() does not cover createServerClient() below. The
 * predicate asks about the URL and the anon key; the constructor also requires
 * the service role key and throws without it. That throw is reported as
 * "client_unavailable", a cause on our side. The rule for a route a signed-in
 * user calls (requestAuthRefusal.ts) is to pass the cause to
 * authRefusalResponse, which answers this one with a 503 and a code, not a
 * 401, and to check the route's own settings only after this call. Not every
 * caller follows it yet: some still check the service role key before calling
 * this and write their own 401. src/lib/__tests__/apiRouteAuthRule.test.ts
 * says which routes follow the rule and which do not.
 *
 * Supabase is reached only inside the function body. Some tests mock the
 * supabase module with a partial set of exports and import this file
 * transitively; a module-scope call would break them.
 *
 * After the token is verified, the user must have accepted the current
 * version of every legal document (consentState.ts, read from
 * public.user_consents with the same service-role client): without it the
 * cause is "consent_missing", and when it cannot be read (an error, a
 * timeout, a missing table) "consent_unavailable", so the request is refused
 * either way. Every caller is checked unless it passes `consent: "exempt"`.
 */
export async function resolveRequestAuth(
  request: NextRequest,
  options?: RequestAuthOptions
): Promise<RequestAuthResult> {
  if (!isSupabaseConfigured()) {
    return refused("supabase_unconfigured");
  }

  const authHeader = request.headers.get("authorization") || "";
  if (!authHeader) {
    return refused("no_header");
  }
  if (!authHeader.startsWith("Bearer ")) {
    return refused("not_bearer");
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return refused("empty_token");
  }

  let supabase: ReturnType<typeof createServerClient>;
  try {
    supabase = createServerClient();
  } catch {
    return refused("client_unavailable");
  }

  try {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (error) {
      return refused(classifyGetUserFailure(error));
    }
    if (!user) {
      return refused("token_rejected");
    }

    if (options?.consent !== "exempt") {
      // readConsent never throws; every failure is "unavailable".
      const consent = await readConsent(consentRowsReader(supabase), user.id);
      if (consent === "missing") return refused("consent_missing");
      if (consent !== "current") return refused("consent_unavailable");
    }

    return { ok: true, user };
  } catch {
    // auth-js returns its own errors in the error field; a throw is anything
    // else, and says nothing about the token.
    return refused("auth_unreachable");
  }
}

/**
 * The user resolveRequestAuth resolves, or null for every failure, whatever
 * its cause, a missing acceptance of the legal documents included. Callers
 * answer null with a 401, so a deployment missing only the service role key,
 * or a user who has not accepted, looks to the user like a sign-in problem. A
 * route that must tell these apart calls resolveRequestAuth and answers its
 * cause through authRefusalResponse (requestAuthRefusal.ts) instead of using
 * this.
 */
export async function getAuthenticatedUserFromRequest(
  request: NextRequest
): Promise<User | null> {
  const result = await resolveRequestAuth(request);
  return result.ok ? result.user : null;
}

/**
 * The id of the user getAuthenticatedUserFromRequest resolves, or null. The
 * verification lives there; see its comment for the failure cases.
 */
export async function getAuthenticatedUserIdFromRequest(
  request: NextRequest
): Promise<string | null> {
  const user = await getAuthenticatedUserFromRequest(request);
  return user ? user.id : null;
}

// ============================================================================
// STEP 2 — requireAdmin helper (admin_users membership lookup)
// ============================================================================
// Add to: src/lib/apiAuth.ts, below getAuthenticatedUserIdFromRequest.
//
// Admin authorization model:
//   - Admin status lives in the admin_users table (service-role-only:
//     RLS on, no policies — users cannot read or write it).
//   - This helper verifies the caller's JWT, then checks admin_users
//     membership using the SERVICE ROLE client (createAdminClient), which
//     bypasses RLS. A user-JWT client would always see "not a member"
//     because RLS hides the table from regular users.
//
// Security properties:
//   1. Only a verified JWT identity is trusted — never any client-supplied
//      body/query/header value.
//   2. Email must be present AND confirmed (email_confirmed_at) — unconfirmed
//      accounts are rejected.
//   3. Membership is read with the service role, for the specific user id only.
//   4. Fail-closed: missing token, invalid token, unconfirmed email, or no
//      membership row all return null. The caller must respond 403 on null.
// ============================================================================

/**
 * Verify that a request comes from an admin user.
 *
 * All of the following must hold:
 *   - A valid Bearer access token (verified by Supabase Auth).
 *   - user.email present and user.email_confirmed_at set.
 *   - A matching row in admin_users for the user's id, whose role is one the
 *     application knows (adminRole.ts).
 *   - The current version of every legal document accepted
 *     (consentState.ts); a read that fails denies, as for every other route.
 *
 * A route that only an operator may use checks the returned role itself.
 *
 * @returns { userId, email, role } on success, otherwise null. Callers must treat
 *          null as "forbidden" (HTTP 403) and must NOT fall back to any
 *          client-provided identity.
 *
 * Security: the admin_users lookup needs a service-role client because
 * admin_users is RLS-locked to service role only. createAdminClient provides
 * one; createServerClient is service-role too, so the choice records intent
 * rather than granting anything extra.
 *
 * ⚠️ Same gap as getAuthenticatedUserIdFromRequest: isSupabaseConfigured() does
 * not cover the createServerClient() below, which also requires the service role
 * key. A missing key throws, is caught here, and returns null — which callers
 * answer with a 403.
 */
export async function requireAdmin(
  request: NextRequest
): Promise<{ userId: string; email: string; role: AdminRole } | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }

  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!token) {
    return null;
  }

  try {
    // Step 1: verify the JWT and resolve the user (id, email, confirmation).
    // createServerClient is fine here: getUser(token) validates the token
    // itself, so holding the service role key grants nothing extra at this step
    // — the authorization decision is step 2.
    const authClient = createServerClient();
    const {
      data: { user },
      error,
    } = await authClient.auth.getUser(token);

    if (error || !user) {
      return null;
    }
    if (!user.email) {
      return null;
    }
    if (!user.email_confirmed_at) {
      // Reject unconfirmed-email accounts from admin access.
      return null;
    }

    // Step 2: check admin_users membership with the SERVICE ROLE client.
    // admin_users is RLS-locked (no policies); only the service role can read
    // it. We look up the caller's own id only — no client-supplied value.
    const admin = createAdminClient();

    // The acceptance check every signed-in route has (resolveRequestAuth),
    // before membership is read. Anything but "current" denies; a read that
    // failed is logged as a fixed line, a missing acceptance is not.
    const consent = await readConsent(consentRowsReader(admin), user.id);
    if (consent !== "current") {
      if (consent === "unavailable") {
        console.error("requireAdmin: consent read unavailable");
      }
      return null;
    }

    const { data: membership, error: membershipError } = await admin
      .from("admin_users")
      .select("user_id, role")
      .eq("user_id", user.id)
      .maybeSingle();

    if (membershipError) {
      // On lookup failure, fail closed (deny). Log for diagnosis.
      console.error("requireAdmin: admin_users lookup failed:", membershipError);
      return null;
    }
    if (!membership) {
      // No membership row → not an admin.
      return null;
    }

    // A row whose role is not one the application knows grants nothing.
    const role = asAdminRole((membership as { role?: unknown }).role);
    if (!role) {
      console.error("requireAdmin: admin_users row has no known role");
      return null;
    }

    return { userId: user.id, email: user.email, role };
  } catch (err) {
    // Any unexpected error → fail closed.
    console.error("requireAdmin: unexpected error:", err);
    return null;
  }
}
