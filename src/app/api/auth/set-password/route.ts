import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import {
  PASSWORD_SET_CODES,
  PASSWORD_SET_MESSAGES,
  setInitialPassword,
  type PasswordSetResult,
} from "@/lib/passwordSet";
import { consentRefusal } from "@/lib/requestAuthRefusal";

export const dynamic = "force-dynamic";

/** A password of at most 72 bytes, JSON-encoded, fits well inside this. */
const SET_PASSWORD_MAX_BODY_BYTES = 1024;

function respond(result: PasswordSetResult): NextResponse {
  const response = NextResponse.json(result.body, { status: result.status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function log(line: string): void {
  console.warn(line);
}

const UNAVAILABLE: PasswordSetResult = {
  status: 503,
  body: {
    error: PASSWORD_SET_MESSAGES.PASSWORD_SET_UNAVAILABLE,
    code: PASSWORD_SET_CODES.PASSWORD_SET_UNAVAILABLE,
  },
};

/**
 * POST /api/auth/set-password — sets the first password of an account an
 * email signup created (passwordSet.ts). In order:
 *   1. without the service-role key, 503 before any token is read;
 *   2. the bearer token verified (resolveRequestAuth): an auth server that
 *      gave no usable answer is 503, a missing or unreadable acceptance of
 *      the legal documents is answered by consentRefusal (the survey screen
 *      records the acceptance before it calls this; an unreadable one is
 *      logged), every other cause 401;
 *   3. the body read under a byte limit: over it, 413;
 *   4. setInitialPassword with the verified user's id. The body's password is
 *      the only value read from it; no id or address is taken from it.
 */
export async function POST(request: NextRequest) {
  if (!isSupabaseAdminConfigured()) {
    log("[set-password] outcome=unavailable cause=admin_unconfigured");
    return respond(UNAVAILABLE);
  }
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    if (auth.cause === "auth_unreachable") {
      log("[set-password] outcome=auth_unavailable");
      return respond(UNAVAILABLE);
    }
    const consent = consentRefusal(auth.cause);
    if (consent) {
      if (auth.cause === "consent_unavailable") log("[set-password] outcome=consent_unavailable");
      return respond(consent);
    }
    return respond({ status: 401, body: { error: "Unauthorized" } });
  }

  const read = await readRequestJsonWithByteLimit(request, SET_PASSWORD_MAX_BODY_BYTES);
  if (read.kind === "too_large") {
    return respond({ status: 413, body: { error: "Request is too large" } });
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    log("[set-password] outcome=unavailable cause=client");
    return respond(UNAVAILABLE);
  }

  return respond(
    await setInitialPassword(auth.user.id, read.value, {
      getAuthUser: async (userId) => {
        const { data, error } = await admin.auth.admin.getUserById(userId);
        if (error) {
          const missing =
            (error as { code?: unknown }).code === "user_not_found" ||
            (error as { status?: unknown }).status === 404;
          return missing ? { user: null, error: null } : { user: null, error };
        }
        const user = data?.user;
        if (!user) return { user: null, error: null };
        return { user: { appMetadata: user.app_metadata ?? {} }, error: null };
      },
      updateUser: async (userId, attributes) => {
        const { error } = await admin.auth.admin.updateUserById(userId, attributes);
        return { error };
      },
      log,
    })
  );
}
