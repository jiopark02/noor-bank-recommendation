import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import { logSafeCode } from "@/lib/householdInvite";
import { readResidenceStateForUser } from "@/lib/depositAccountsStore";
import {
  RESIDENCE_BODY_MAX_BYTES,
  RESIDENCE_CODES,
  residenceFailure,
  setResidenceState,
  type ResidenceOutcome,
  type ResidenceResult,
} from "@/lib/residence";
import { makeResidenceStore } from "@/lib/residenceStore";

export const dynamic = "force-dynamic";

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function respond(result: ResidenceResult): NextResponse {
  return noStore(NextResponse.json(result.body, { status: result.status }));
}

/**
 * One line per request that passed authentication: the method, how it ended
 * and an error code. Never the state or an id. The level follows how the
 * request ended:
 *   info  - the state was read, or the write was made (read, saved, cleared)
 *   warn  - the request was refused before any write, or a read found
 *           nothing usable (invalid, too_large, no_profile, read_failed)
 *   error - a write was attempted and is not known to have been made (failed)
 * The table names every outcome there is: one added without a level here does
 * not compile.
 */
const LOG_LEVEL: Record<ResidenceOutcome, "info" | "warn" | "error"> = {
  read: "info",
  saved: "info",
  cleared: "info",
  invalid: "warn",
  too_large: "warn",
  no_profile: "warn",
  read_failed: "warn",
  failed: "error",
};

function logFor(method: "GET" | "PUT") {
  return (outcome: ResidenceOutcome, code?: string): void => {
    console[LOG_LEVEL[outcome]](
      `[account-residence] method=${method} outcome=${outcome}` +
        (code === undefined ? "" : ` code=${logSafeCode(code)}`)
    );
  };
}

/**
 * GET /api/account/residence: the signed-in user's stored residence state,
 * as `{ state: "CA" }` or `{ state: null }` when none is stored.
 *
 *   1. the bearer token verified (resolveRequestAuth); a refusal is answered
 *      by authRefusalResponse, before anything of this route's own;
 *   2. one read of the verified user's row (readResidenceStateForUser). A
 *      failed read, or a stored value not of the two-letter form, is 503
 *      RESIDENCE_UNAVAILABLE, never `null`: a screen told "nothing stored"
 *      would offer to overwrite a value it never saw.
 *
 * A stored code of the right form is returned as stored, whether or not it is
 * in the application's list, so the screen can show it rather than hide it.
 * Nothing in the request but the token is read. Every answer carries
 * Cache-Control: private, no-store.
 */
export async function GET(request: NextRequest) {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return noStore(authRefusalResponse("account-residence", auth.cause));
  }
  const log = logFor("GET");
  const read = await readResidenceStateForUser(auth.user.id);
  if (!read.ok) {
    log("read_failed", read.code);
    return respond(residenceFailure(503, RESIDENCE_CODES.RESIDENCE_UNAVAILABLE));
  }
  log("read");
  return respond({ status: 200, body: { state: read.state } });
}

/**
 * PUT /api/account/residence: sets the signed-in user's residence state, or
 * clears it with `{ state: null }`. In order:
 *   1. the bearer token verified (resolveRequestAuth); a refusal is answered
 *      by authRefusalResponse, before the body is read;
 *   2. the body read under a byte limit: more is 413 REQUEST_TOO_LARGE;
 *   3. the body's `state` checked against the application's list
 *      (parseResidenceBody): anything else is 400 RESIDENCE_INVALID_REQUEST;
 *   4. one update of the verified user's own row, residence_state and
 *      updated_at only (setResidenceState, makeResidenceStore). No row to
 *      update is 409 RESIDENCE_NO_PROFILE; a failed write is 500.
 *
 * The user is the verified token's user. Nothing else in the body is read, so
 * it cannot name a user or a time. Every answer carries
 * Cache-Control: private, no-store.
 */
export async function PUT(request: NextRequest) {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return noStore(authRefusalResponse("account-residence", auth.cause));
  }
  const log = logFor("PUT");

  const read = await readRequestJsonWithByteLimit(request, RESIDENCE_BODY_MAX_BYTES);
  if (read.kind === "too_large") {
    log("too_large");
    return respond(residenceFailure(413, RESIDENCE_CODES.REQUEST_TOO_LARGE));
  }

  let client: ReturnType<typeof createAdminClient>;
  try {
    client = createAdminClient();
  } catch {
    log("failed", "client_unavailable");
    return respond(residenceFailure(500, RESIDENCE_CODES.SERVER_ERROR));
  }
  return respond(
    await setResidenceState(auth.user.id, read.value, makeResidenceStore(client), log, () =>
      new Date().toISOString()
    )
  );
}
