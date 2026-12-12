import { NextRequest, NextResponse, after } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import { claimConfirmationSend } from "@/lib/confirmationSendLimit";
import { sendSignupConfirmationEmail } from "@/lib/email";
import { lookupAuthUserByEmail } from "@/lib/authUserLookup";
import { SIGNUP_PAUSED_MESSAGE } from "@/lib/emailSignup";
import { preloginGate } from "@/lib/preloginRateLimit";
import {
  RESEND_MAX_BODY_BYTES,
  checkResendRequest,
  generatePlaceholderPassword,
  runResendConfirmation,
} from "@/lib/resendConfirmation";

/**
 * Sends a new signup confirmation link to an account that has not confirmed
 * its email. Unauthenticated; every branch lives in
 * src/lib/resendConfirmation.ts. This file is wiring, in this order: the
 * signup pause, before anything is read; the byte limit; the address format;
 * the admin gate; the per-network limit; the answer; then the work, after the
 * answer has gone.
 */
export async function POST(request: NextRequest) {
  // The same gate as the signup route, exactly "true", checked before the
  // body is read, so a paused deployment sends no confirmation email at all.
  if (process.env.SIGNUP_DISABLED === "true") {
    return NextResponse.json(
      { success: false, message: SIGNUP_PAUSED_MESSAGE },
      { status: 403 }
    );
  }

  const read = await readRequestJsonWithByteLimit(request, RESEND_MAX_BODY_BYTES);
  if (read.kind === "too_large") {
    return NextResponse.json(
      { success: false, message: "Request is too large" },
      { status: 413 }
    );
  }

  const check = checkResendRequest(read.value);
  if (check.kind === "respond") {
    return NextResponse.json(check.result.body, { status: check.result.status });
  }

  // Before any read: without the service-role key createAdminClient throws,
  // and that would surface as a fault of the caller's request.
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json(
      { success: false, code: "ADMIN_UNCONFIGURED", message: "Please try again later." },
      { status: 503 }
    );
  }

  const admin = createAdminClient();

  // The per-network limit, after the format check so a mistyped address is
  // not counted, and before the answer, so a refused request schedules no work.
  const limited = await preloginGate({
    rpc: (fn, args) => admin.rpc(fn, args),
    bucket: "resend",
    headers: request.headers,
    mode: process.env.PRELOGIN_IP_LIMIT_MODE,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  if (limited) {
    return NextResponse.json(limited.body, { status: limited.status });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://noor.financial";
  const email = check.email;

  after(() =>
    runResendConfirmation(email, {
      lookup: (address) =>
        lookupAuthUserByEmail((fn, args) => admin.rpc(fn, args), address),

      // Read-only. A user that does not exist is "no user", not an error.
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
        return {
          user: {
            email: user.email ?? null,
            emailConfirmed: Boolean(user.email_confirmed_at),
            appMetadata: user.app_metadata ?? {},
            userMetadata: user.user_metadata ?? {},
          },
          error: null,
        };
      },

      claimConfirmationSend: (userId) =>
        claimConfirmationSend((fn, args) => admin.rpc(fn, args), userId),

      // Only the hashed token and the user id are read; the action link is not.
      generateSignupLink: async ({ email: address, password, data }) => {
        const { data: link, error } = await admin.auth.admin.generateLink({
          type: "signup",
          email: address,
          password,
          options: { data },
        });
        return {
          userId: link?.user?.id ?? null,
          hashedToken: link?.properties?.hashed_token ?? null,
          error,
        };
      },

      sendConfirmationEmail: sendSignupConfirmationEmail,
      randomPassword: generatePlaceholderPassword,
      appUrl,
    })
  );

  return NextResponse.json(check.result.body, { status: check.result.status });
}
