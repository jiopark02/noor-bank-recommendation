import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import { logSafeCode } from "@/lib/householdInvite";
import {
  TAX_ANSWER_BODY_MAX_BYTES,
  TAX_ANSWER_CODES,
  dueAnswersOf,
  putTaxAnswer,
  taxAnswerFailure,
  type TaxAnswerOutcome,
  type TaxAnswerResult,
} from "@/lib/taxAnswer";
import { readTaxAnswers, saveTaxAnswer } from "@/lib/taxAnswerStore";

export const dynamic = "force-dynamic";

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function respond(result: TaxAnswerResult): NextResponse {
  return noStore(NextResponse.json(result.body, { status: result.status }));
}

/**
 * One line per request that passed authentication: the method, how it ended
 * and an error code. Never an answer, an amount, a date or an id.
 */
const LOG_LEVEL: Record<TaxAnswerOutcome, "info" | "warn" | "error"> = {
  read: "info",
  saved: "info",
  unchanged: "info",
  invalid: "warn",
  too_large: "warn",
  read_failed: "warn",
  failed: "error",
};

function logFor(method: "GET" | "PUT") {
  return (outcome: TaxAnswerOutcome, code?: string): void => {
    console[LOG_LEVEL[outcome]](
      `[tax-answer] method=${method} outcome=${outcome}` +
        (code === undefined ? "" : ` code=${logSafeCode(code)}`)
    );
  };
}

/** The service-role client, or null when it cannot be made. */
function adminClient(): ReturnType<typeof createAdminClient> | null {
  try {
    return createAdminClient();
  } catch {
    return null;
  }
}

/**
 * GET /api/finance/tax-answer: the signed-in user's stored tax_due answers, as
 * `{ answers: [{ dueDate, choice, amountCents, answeredAt }] }`, by deadline.
 *
 * Nothing in the request but the token is read. A failed read, or a stored
 * row of another form, is 503 TAX_ANSWER_UNAVAILABLE, never an empty list: a
 * screen told "no answer" would ask again.
 */
export async function GET(request: NextRequest) {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return noStore(authRefusalResponse("tax-answer", auth.cause));
  }
  const log = logFor("GET");
  const client = adminClient();
  const read =
    client === null
      ? ({ ok: false, code: "client_unavailable" } as const)
      : await readTaxAnswers(client, auth.user.id);
  if (!read.ok) {
    log("read_failed", read.code);
    return respond(taxAnswerFailure(503, TAX_ANSWER_CODES.TAX_ANSWER_UNAVAILABLE));
  }
  log("read");
  return respond({ status: 200, body: { answers: dueAnswersOf(read.rows) } });
}

/**
 * PUT /api/finance/tax-answer: saves the signed-in user's tax_due answer about
 * one deadline, replacing an earlier one. The same answer again is 200 too and
 * writes nothing, "unsure" excepted. In order:
 *   1. the bearer token verified; a refusal is answered before the body is
 *      read;
 *   2. the body read under a byte limit: more is 413 REQUEST_TOO_LARGE;
 *   3. the body checked (parseTaxAnswerBody): 400 TAX_ANSWER_INVALID_REQUEST,
 *      with nothing sent to the database;
 *   4. one call of the save function; a failure is 500.
 *
 * The user is the verified token's user, the kind is fixed here and the moment
 * is the database's; the body can name none of them.
 */
export async function PUT(request: NextRequest) {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return noStore(authRefusalResponse("tax-answer", auth.cause));
  }
  const log = logFor("PUT");

  const read = await readRequestJsonWithByteLimit(request, TAX_ANSWER_BODY_MAX_BYTES);
  if (read.kind === "too_large") {
    log("too_large");
    return respond(taxAnswerFailure(413, TAX_ANSWER_CODES.REQUEST_TOO_LARGE));
  }
  return respond(
    await putTaxAnswer(
      auth.user.id,
      read.value,
      async (userId, answer) => {
        const client = adminClient();
        if (client === null) return { ok: false, code: "client_unavailable" };
        return saveTaxAnswer(client, userId, answer);
      },
      log
    )
  );
}
