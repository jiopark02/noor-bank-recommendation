import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { consentRefusal } from "@/lib/requestAuthRefusal";

export const dynamic = "force-dynamic";

function respond(status: number, body: Record<string, unknown>): NextResponse {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function log(line: string): void {
  console.warn(line);
}

function codeOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as Record<string, unknown>).code;
    if (typeof code === "string" && /^[\w.-]{1,64}$/.test(code)) return code;
  }
  return "none";
}

const UNAVAILABLE_BODY = {
  error: "Please try again later.",
  code: "PASSWORD_MARKER_UNAVAILABLE",
};

/**
 * POST /api/auth/clear-password-marker — removes password_unset from the
 * verified user's app_metadata. The password reset screen calls it after the
 * new password is written and before the recovery session ends, so an
 * account an email signup created, whose owner chose the password through a
 * reset, is no longer offered the first-password step.
 *
 * In order:
 *   1. without the service-role key, 503 before any token is read;
 *   2. the bearer token verified (resolveRequestAuth): an auth server that
 *      gave no usable answer is 503, a missing or unreadable acceptance of
 *      the legal documents is answered by consentRefusal (so a reset before
 *      acceptance leaves the mark; an unreadable one is logged), every other
 *      cause 401;
 *   3. one admin update of the verified user with app_metadata
 *      { password_unset: null }. The Auth server merges app_metadata key by
 *      key and removes a key set to null, so no other key is sent and none is
 *      read first.
 *
 * The body is never read, so nothing in it can name a user. The call is the
 * same whether or not the key is present, so repeating it, or making it for an
 * account that never had the key, answers 200 and changes nothing else. It
 * cannot write a password. A failed update is 502.
 */
export async function POST(request: NextRequest) {
  if (!isSupabaseAdminConfigured()) {
    log("[password-marker] outcome=unavailable cause=admin_unconfigured");
    return respond(503, UNAVAILABLE_BODY);
  }
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    if (auth.cause === "auth_unreachable") {
      log("[password-marker] outcome=auth_unavailable");
      return respond(503, UNAVAILABLE_BODY);
    }
    const consent = consentRefusal(auth.cause);
    if (consent) {
      if (auth.cause === "consent_unavailable") log("[password-marker] outcome=consent_unavailable");
      return respond(consent.status, consent.body);
    }
    return respond(401, { error: "Unauthorized" });
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    log("[password-marker] outcome=unavailable cause=client");
    return respond(503, UNAVAILABLE_BODY);
  }

  try {
    const { error } = await admin.auth.admin.updateUserById(auth.user.id, {
      app_metadata: { password_unset: null },
    });
    if (error) {
      log("[password-marker] outcome=failed code=" + codeOf(error));
      return respond(502, { error: "Please try again.", code: "PASSWORD_MARKER_FAILED" });
    }
  } catch (error) {
    log("[password-marker] outcome=threw code=" + codeOf(error));
    return respond(502, { error: "Please try again.", code: "PASSWORD_MARKER_FAILED" });
  }

  return respond(200, { status: "cleared" });
}
