import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import {
  SAFETY_FLOOR_BODY_MAX_BYTES,
  SAFETY_FLOOR_CODES,
  safetyFloorFailure,
  setSafetyFloor,
  type SafetyFloorOutcome,
  type SafetyFloorResult,
} from "@/lib/engineSettings";
import { makeSafetyFloorStore } from "@/lib/engineSettingsStore";
import { logSafeCode } from "@/lib/householdInvite";
import { consentRefusal } from "@/lib/requestAuthRefusal";

export const dynamic = "force-dynamic";

function respond(result: SafetyFloorResult): NextResponse {
  const response = NextResponse.json(result.body, { status: result.status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/**
 * One line per request: the route, how it ended and an error code. Never the
 * amount or an id. The level follows how the request ended:
 *   info  - the write was made (saved, reset)
 *   warn  - the request was refused before any write, by what it sent or by
 *           what is not available (invalid, too_large, auth_unavailable,
 *           consent_unavailable, admin_unconfigured)
 *   error - a write was attempted and is not known to have been made
 *           (failed)
 * The table names every outcome there is: one added without a level here does
 * not compile.
 */
const LOG_LEVEL: Record<SafetyFloorOutcome, "info" | "warn" | "error"> = {
  saved: "info",
  reset: "info",
  invalid: "warn",
  too_large: "warn",
  auth_unavailable: "warn",
  consent_unavailable: "warn",
  admin_unconfigured: "warn",
  failed: "error",
};

function log(outcome: SafetyFloorOutcome, code?: string): void {
  console[LOG_LEVEL[outcome]](
    `[engine-settings] route=safety-floor outcome=${outcome}` +
      (code === undefined ? "" : ` code=${logSafeCode(code)}`)
  );
}

/**
 * PUT /api/finance/safety-floor: sets the safety floor of the signed-in user,
 * the amount the safe-to-spend figure always keeps back, or deletes it so the
 * engine's own default applies again. In order:
 *   1. without the service-role key, 503 ADMIN_UNCONFIGURED before any token
 *      is read (otherwise the missing key reads as a 401);
 *   2. the bearer token verified (resolveRequestAuth): an auth server that
 *      gave no usable answer is 503 AUTH_UNAVAILABLE, a missing or unreadable
 *      acceptance of the legal documents is answered by consentRefusal (an
 *      unreadable one logged as consent_unavailable), every other cause 401;
 *   3. the body read under a byte limit: more is 413 REQUEST_TOO_LARGE;
 *   4. the body's `floorCents` checked: null deletes the stored floor, whole
 *      cents within the limit are stored, anything else is 400
 *      FLOOR_INVALID_REQUEST;
 *   5. one write for the verified user's id.
 *
 * The user is the verified token's user. Nothing else in the body is read, so
 * it cannot name a user, and it cannot say where the floor came from or when
 * it was set: the database records the moment, and the routes that hand the
 * floor to the engine name its source.
 *
 * Every answer carries Cache-Control: private, no-store.
 */
export async function PUT(request: NextRequest) {
  if (!isSupabaseAdminConfigured()) {
    log("admin_unconfigured");
    return respond(safetyFloorFailure(503, SAFETY_FLOOR_CODES.ADMIN_UNCONFIGURED));
  }
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    if (auth.cause === "auth_unreachable") {
      log("auth_unavailable");
      return respond(safetyFloorFailure(503, SAFETY_FLOOR_CODES.AUTH_UNAVAILABLE));
    }
    const consent = consentRefusal(auth.cause);
    if (consent) {
      if (auth.cause === "consent_unavailable") log("consent_unavailable");
      return respond(consent);
    }
    return respond({ status: 401, body: { error: "Unauthorized" } });
  }

  const read = await readRequestJsonWithByteLimit(request, SAFETY_FLOOR_BODY_MAX_BYTES);
  if (read.kind === "too_large") {
    log("too_large");
    return respond(safetyFloorFailure(413, SAFETY_FLOOR_CODES.REQUEST_TOO_LARGE));
  }

  let client: ReturnType<typeof createAdminClient>;
  try {
    client = createAdminClient();
  } catch {
    log("failed", "client_unavailable");
    return respond(safetyFloorFailure(500, SAFETY_FLOOR_CODES.SERVER_ERROR));
  }
  return respond(await setSafetyFloor(auth.user.id, read.value, makeSafetyFloorStore(client), log));
}
