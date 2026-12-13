import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { syncProfileForUser } from "@/lib/profileSync";
import { ensureHouseholdForUser } from "@/lib/householdEnsure";
import { toLogSafeError } from "@/lib/logSafeError";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";

// The callers send an id and at most two display names, well under this.
const SYNC_PROFILE_MAX_BODY_BYTES = 4096;

const INVALID_BODY_MESSAGE = "Request body must be a JSON object.";

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * POST /api/auth/sync-profile — writes the caller's own public.users row.
 *
 * This file is wiring. Every branch lives in src/lib/profileSync.ts. The id
 * and email written to the row are the values Supabase Auth returns for the
 * verified token. The metadata blob comes from the same user but is
 * user-writable through the Auth API, so it is profile data, not identity. The
 * request body is passed on only for its display names and its optional id
 * check. After a successful write the decision also makes sure the caller has
 * a one-person household (householdEnsure.ts), with the verified id.
 */
export async function POST(request: NextRequest) {
  try {
    // A refused token is a 401; a fault on our side (configuration, or no
    // usable answer from the auth server) is a 503 with a code. Exempt from
    // the acceptance check: every sign-in calls this before the user can
    // accept, and the acceptance record needs the users row it writes.
    const auth = await resolveRequestAuth(request, { consent: "exempt" });
    if (!auth.ok) {
      return authRefusalResponse("auth-sync-profile", auth.cause);
    }
    const user = auth.user;

    // A body over the byte limit is 413, and a body that is not a plain JSON
    // object (no body, not JSON, null, an array or any other value) is 400,
    // each before the admin client is built. Nothing about the failure is
    // logged: a parse error's message can quote the input.
    const read = await readRequestJsonWithByteLimit(
      request,
      SYNC_PROFILE_MAX_BODY_BYTES
    );
    if (read.kind === "too_large") {
      return NextResponse.json(
        { success: false, message: "Request is too large" },
        { status: 413 }
      );
    }
    if (!isPlainJsonObject(read.value)) {
      return NextResponse.json(
        { success: false, message: INVALID_BODY_MESSAGE },
        { status: 400 }
      );
    }
    const body = read.value;

    // Constructed lazily: createAdminClient() throws without the service-role
    // key, and syncProfileForUser checks isSupabaseAdminConfigured() before it
    // reaches either function below.
    let adminClient: SupabaseClient | null = null;
    const admin = (): SupabaseClient => {
      if (!adminClient) {
        adminClient = createAdminClient();
      }
      return adminClient;
    };

    const result = await syncProfileForUser(
      { id: user.id, email: user.email, userMetadata: user.user_metadata },
      body,
      {
        isAdminConfigured: isSupabaseAdminConfigured,

        findExisting: async (userId) => {
          const { data, error } = await admin()
            .from("users")
            .select("first_name, last_name")
            .eq("id", userId)
            .maybeSingle();
          return { row: data ?? null, error };
        },

        upsertProfile: async (payload) => {
          const { error } = await admin()
            .from("users")
            .upsert(payload, { onConflict: "id" });
          if (error) {
            console.error("Profile sync error:", toLogSafeError(error));
          }
          return { error };
        },

        now: () => new Date().toISOString(),

        ensureHousehold: (userId) => ensureHouseholdForUser(admin(), userId),
      }
    );

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error("Sync profile API error:", toLogSafeError(error));
    return NextResponse.json(
      { success: false, message: "Something went wrong" },
      { status: 500 }
    );
  }
}
