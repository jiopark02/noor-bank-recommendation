import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import { SERVER_FAULT_MESSAGE } from "@/lib/householdCopy";
import { CONSENT_CODES, CONSENT_MESSAGES } from "@/lib/consentCopy";
import { consentRowsReader, readConsent } from "@/lib/consentState";
import { CONSENT_ITEMS, LEGAL_VERSIONS } from "@/lib/legalVersions";

export const dynamic = "force-dynamic";

/** A database error's code when it has the shape of one, else null. */
function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null) {
    const code = (error as Record<string, unknown>).code;
    if (typeof code === "string" && /^[A-Za-z0-9_]{1,16}$/.test(code)) return code;
  }
  return null;
}

// The body names two documents in a few short strings, well under this.
const CONSENT_MAX_BODY_BYTES = 1024;

type Outcome = "saved" | "mismatch" | "invalid" | "failed";

function respond(status: number, body: Record<string, unknown>): NextResponse {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

// One fixed line: an outcome word and a database error code. No user id, no
// address and nothing from the request body reaches it. info when the record
// was made, warn when the request was refused and nothing was written, error
// when the server could not record or confirm it.
function log(outcome: Outcome, code: string | null = null): void {
  const line = `[consent] outcome=${outcome} code=${code ?? "none"}`;
  if (outcome === "saved") console.info(line);
  else if (outcome === "failed") console.error(line);
  else console.warn(line);
}

function saveFailed(code: string | null): NextResponse {
  log("failed", code);
  return respond(500, {
    error: CONSENT_MESSAGES.CONSENT_SAVE_FAILED,
    code: CONSENT_CODES.CONSENT_SAVE_FAILED,
  });
}

type Submitted = { item: string; version: string; sha256: string };

/** The submitted entries, or null when the body is not of the expected shape. */
function readSubmitted(value: unknown): Submitted[] | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const accepted = (value as Record<string, unknown>).accepted;
  if (!Array.isArray(accepted)) return null;
  const out: Submitted[] = [];
  for (const entry of accepted) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const e = entry as Record<string, unknown>;
    if (
      typeof e.item !== "string" ||
      typeof e.version !== "string" ||
      typeof e.sha256 !== "string"
    ) {
      return null;
    }
    out.push({ item: e.item, version: e.version, sha256: e.sha256 });
  }
  return out;
}

/** True only when the entries name every item once, each at its current version. */
function isCurrentSubmission(entries: Submitted[]): boolean {
  if (entries.length !== CONSENT_ITEMS.length) return false;
  return CONSENT_ITEMS.every((item) => {
    const matching = entries.filter((e) => e.item === item);
    return (
      matching.length === 1 &&
      matching[0].version === LEGAL_VERSIONS[item].name &&
      matching[0].sha256 === LEGAL_VERSIONS[item].sha256
    );
  });
}

/**
 * POST /api/consent — records that the verified user accepted the current
 * version of every document (legalVersions.ts). In order:
 *   1. the bearer token verified (resolveRequestAuth); a refusal is answered
 *      through authRefusalResponse;
 *   2. without the service-role key, 503;
 *   3. the body read under a byte limit (413), and of the shape
 *      { accepted: [{ item, version, sha256 }] } (400);
 *   4. unless it names every item once at the version the server knows as
 *      current, 409 CONSENT_VERSION_MISMATCH, and nothing is written;
 *   5. one insert of a row per item, from the token's user id and the server's
 *      constants (the body's values are only compared, never stored), with an
 *      existing row for the same item and text left as it is, whatever name
 *      it carries;
 *   6. the rows read again: 200 only when they show the current text of every
 *      item (consentState.ts), otherwise 500 CONSENT_SAVE_FAILED.
 * Every answer carries Cache-Control: private, no-store.
 */
export async function POST(request: NextRequest) {
  // Exempt from the acceptance check: this is where the acceptance is made.
  const auth = await resolveRequestAuth(request, { consent: "exempt" });
  if (!auth.ok) {
    const refusal = authRefusalResponse("consent", auth.cause);
    refusal.headers.set("Cache-Control", "private, no-store");
    return refusal;
  }
  const userId = auth.user.id;

  if (!isSupabaseAdminConfigured()) {
    log("failed", "admin_unconfigured");
    return respond(503, { error: SERVER_FAULT_MESSAGE, code: CONSENT_CODES.ADMIN_UNCONFIGURED });
  }

  const read = await readRequestJsonWithByteLimit(request, CONSENT_MAX_BODY_BYTES);
  if (read.kind === "too_large") {
    log("invalid", "too_large");
    return respond(413, {
      error: CONSENT_MESSAGES.CONSENT_SAVE_FAILED,
      code: CONSENT_CODES.REQUEST_TOO_LARGE,
    });
  }
  const submitted = readSubmitted(read.value);
  if (!submitted) {
    log("invalid");
    return respond(400, {
      error: CONSENT_MESSAGES.CONSENT_SAVE_FAILED,
      code: CONSENT_CODES.CONSENT_INVALID,
    });
  }
  if (!isCurrentSubmission(submitted)) {
    log("mismatch");
    return respond(409, {
      error: CONSENT_MESSAGES.CONSENT_VERSION_MISMATCH,
      code: CONSENT_CODES.CONSENT_VERSION_MISMATCH,
    });
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    log("failed", "client_unavailable");
    return respond(503, { error: SERVER_FAULT_MESSAGE, code: CONSENT_CODES.ADMIN_UNCONFIGURED });
  }

  const rows = CONSENT_ITEMS.map((item) => ({
    user_id: userId,
    item,
    version_name: LEGAL_VERSIONS[item].name,
    content_sha256: LEGAL_VERSIONS[item].sha256,
  }));

  try {
    const { error } = await admin
      .from("user_consents")
      .upsert(rows, { onConflict: "user_id,item,content_sha256", ignoreDuplicates: true });
    if (error) return saveFailed(errorCode(error));
  } catch (error) {
    return saveFailed(errorCode(error) ?? "threw");
  }

  // A write is not reported as a success until the record is read back.
  const state = await readConsent(consentRowsReader(admin), userId);
  if (state !== "current") return saveFailed(state);

  log("saved");
  return respond(200, { success: true });
}
