import { NextRequest, NextResponse } from "next/server";
import {
  AcctInputError,
  ENGINE_VERSION,
  evaluateAccounts,
  type AcctInput,
} from "@sungwon0162/cf-engine";
import { isPlaidConfigured } from "@/lib/plaid";
import { authenticateWithCause, getAllPlaidConnections } from "@/lib/plaidApiUtils";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { SERVER_FAULT_MESSAGE } from "@/lib/householdCopy";
import { isPlaidTokenCryptoConfigured } from "@/lib/plaidTokenCrypto";
import { getPlaidErrorCode } from "@/lib/plaidErrorRedaction";
import { DISPLAY_WINDOW_DAYS } from "@/lib/bankSummaryView";
import { logSafeCode } from "@/lib/householdInvite";
import {
  READ_WINDOW_DAYS,
  bankWindow,
  engineNowIso,
  everyConnectionRead,
  liveAdapterDeps,
  loggedErrorName,
  readBankData,
  resolveToday,
  toPackageInput,
  type BankRead,
} from "@/lib/plaidEngineAdapter";
import {
  AcctOutputUnexpected,
  acctInputErrorCode,
  isSupportedResidenceState,
  pickDepositAccountsAnswer,
  resolveDepositAccountsEnabled,
  type DepositAccountsResponse,
} from "@/lib/depositAccounts";
import {
  readDepositCatalogForServer,
  readResidenceStateForUser,
} from "@/lib/depositAccountsStore";

// The engine package uses node:crypto, so this handler runs on the Node.js
// runtime, never the edge runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The sentence of every failed answer; what failed is in `code`. */
const NOT_EVALUATED = "We couldn't compare deposit accounts right now.";

function failed(status: number, code: string): NextResponse {
  return NextResponse.json({ error: NOT_EVALUATED, code }, { status });
}

function answered(body: DepositAccountsResponse): NextResponse {
  return NextResponse.json(body);
}

/**
 * Exactly one line for each request that passes authentication: how it
 * ended, and codes or counts only. Never a user id, the state, an amount, an
 * institution, an account or product id, or an error's message. A refused
 * authentication writes no line here; authRefusalResponse logs the refusals
 * that are ours under its own prefix.
 */
function log(level: "info" | "warn" | "error", outcome: string, fields = ""): void {
  console[level](`[deposit-accounts] outcome=${outcome}${fields}`);
}

/**
 * POST /api/finance/deposit-accounts
 *
 * How the deposit account products in the catalog would have served the
 * signed-in user, from the user's own bank data: the finance engine's
 * evaluator (evaluateAccounts) replays the user's own transactions against
 * each product, or, with too little history, compares the products' structure.
 * POST only because the request carries the browser's time zone in its body,
 * as the finance summary does; nothing is written, and the answer is not
 * stored.
 *
 * In order:
 *   1. the bearer token verified (authenticateWithCause); a refusal is
 *      answered by authRefusalResponse, before anything of this route's own
 *      is looked at;
 *   2. the switch (FINANCE_DEPOSIT_ACCOUNTS_STATE): off answers
 *      `disabled` and reads nothing;
 *   3. Plaid and the token encryption key configured, else 503;
 *   4. the user's residence state: none answers `state_missing`, and one
 *      the evaluation does not serve (SUPPORTED_RESIDENCE_STATES) answers
 *      `state_unsupported`; either ends here, before any bank or catalog read;
 *   5. the user's own bank connections: none active answers `no_bank`;
 *   6. the whole catalog;
 *   7. the user's own banks read the way the finance summary reads them, over
 *      the same window; unless every connection was read, the answer is
 *      `banks_not_read` and nothing is evaluated, so a ranking is never made
 *      from part of the user's money;
 *   8. the evaluation, and the answer picked from it
 *      (pickDepositAccountsAnswer).
 *
 * The user is the verified token's user. The body's one field read is
 * `timeZone`, which decides the calendar date of "today" for this answer only
 * (resolveToday); it is not logged or stored. Banks another household member
 * shares are not read. Every answer carries Cache-Control: private, no-store.
 */
export async function POST(request: NextRequest) {
  const response = await evaluate(request);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function evaluate(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateWithCause(request);
  if (!auth.ok) {
    return authRefusalResponse("finance-deposit-accounts", auth.cause);
  }

  if (!resolveDepositAccountsEnabled()) {
    log("info", "disabled");
    return answered({ success: true, status: "disabled" });
  }

  // The same body and code the finance summary sends for the same condition.
  // Both are checked so the log line names what is missing: plaid_config
  // (credentials, or an environment name it does not recognize), token_key,
  // or both. The answer is the same whichever is missing.
  const plaidReady = isPlaidConfigured();
  const keyReady = isPlaidTokenCryptoConfigured();
  if (!plaidReady || !keyReady) {
    const cause = !plaidReady && !keyReady ? "both" : !plaidReady ? "plaid_config" : "token_key";
    log("error", "unconfigured", ` code=PLAID_CRYPTO_UNCONFIGURED cause=${cause}`);
    return NextResponse.json(
      { error: SERVER_FAULT_MESSAGE, code: "PLAID_CRYPTO_UNCONFIGURED" },
      { status: 503 }
    );
  }

  try {
    return await evaluateFor(auth.userId, auth.body.timeZone);
  } catch (error: unknown) {
    log("error", "unexpected", ` error=${loggedErrorName(error)}`);
    return failed(500, "DEPOSIT_ACCOUNTS_FAILED");
  }
}

async function evaluateFor(userId: string, timeZone: unknown): Promise<NextResponse> {
  const residence = await readResidenceStateForUser(userId);
  if (!residence.ok) {
    log("warn", "residence_read_failed", ` code=${logSafeCode(residence.code)}`);
    return failed(503, "RESIDENCE_UNAVAILABLE");
  }
  if (residence.state === null) {
    log("info", "state_missing");
    return answered({ success: true, status: "state_missing" });
  }
  const state = residence.state;
  if (!isSupportedResidenceState(state)) {
    log("info", "state_unsupported");
    return answered({ success: true, status: "state_unsupported" });
  }

  // null means the read failed, never that the user has no banks.
  const allConnections = await getAllPlaidConnections(userId);
  if (allConnections === null) {
    log("error", "connection_read_failed");
    return failed(500, "CONNECTION_READ_FAILED");
  }
  const activeConnections = allConnections.filter((c) => c.status === "active");
  if (activeConnections.length === 0) {
    log("info", "no_bank");
    return answered({ success: true, status: "no_bank" });
  }

  const catalog = await readDepositCatalogForServer();
  if (!catalog.ok) {
    log("warn", "catalog_read_failed", ` code=${logSafeCode(catalog.code)}`);
    return failed(503, "CATALOG_UNAVAILABLE");
  }

  // "Today" is decided once: the read window, the cash-flow period and every
  // date the engine works out come from this one date. Only the engine's `now`
  // is taken later, after the banks are read (engineNowIso).
  const now = new Date();
  const userToday = resolveToday(timeZone, now);
  const readWindow = bankWindow(userToday.today, READ_WINDOW_DAYS);
  const period = bankWindow(userToday.today, DISPLAY_WINDOW_DAYS);
  let read: BankRead;
  try {
    read = await readBankData(
      userId,
      activeConnections,
      { accounts: true, transactions: true, recurring: true },
      readWindow,
      liveAdapterDeps(),
      { logOrigin: "deposit-accounts" }
    );
  } catch (error: unknown) {
    log("error", "bank_read_threw", ` code=${logSafeCode(getPlaidErrorCode(error) ?? "none")}`);
    return failed(500, "BANK_READ_FAILED");
  }
  if (!everyConnectionRead(read.connections)) {
    const ok = read.connections.filter((c) => c.status === "ok").length;
    log("warn", "banks_not_read", ` ok=${ok} of=${read.connections.length}`);
    return answered({ success: true, status: "banks_not_read" });
  }

  // The evaluator reads each transaction's payment channel; the cash-flow
  // engine's other callers build their input without it.
  const cf = toPackageInput(
    read,
    {
      ...userToday,
      nowIso: engineNowIso(now),
      readWindow,
      period,
    },
    { paymentChannel: true }
  );
  // The catalog records go to the evaluator as stored: it judges each one,
  // and reports a record it does not accept as rejected, not as an error.
  const input: AcctInput = {
    schemaVersion: 1,
    cf,
    residence: { state },
    catalog: catalog.records as AcctInput["catalog"],
  };
  let answer: unknown;
  try {
    answer = evaluateAccounts(input);
  } catch (error: unknown) {
    if (error instanceof AcctInputError) {
      log(
        "error",
        "engine_input_error",
        ` code=${logSafeCode(acctInputErrorCode(error))}`
      );
      return failed(500, "ACCT_INPUT_REJECTED");
    }
    log("error", "engine_threw", ` error=${loggedErrorName(error)}`);
    return failed(500, "ACCT_EVALUATION_FAILED");
  }

  let picked: ReturnType<typeof pickDepositAccountsAnswer>;
  try {
    picked = pickDepositAccountsAnswer(answer, catalog.records);
  } catch (error: unknown) {
    if (error instanceof AcctOutputUnexpected) {
      log("error", "engine_output_unexpected");
      return failed(500, "ACCT_OUTPUT_UNEXPECTED");
    }
    throw error;
  }

  log(
    "info",
    "evaluated",
    ` engine_pkg=${ENGINE_VERSION} catalog=${catalog.records.length} ` +
      `ranked=${picked.counts.ranked} rejected=${picked.counts.rejected} ` +
      `excluded=${picked.counts.excluded} ` +
      `date_basis=${userToday.dateBasis === "user_time_zone" ? "user" : "utc_fallback"}`
  );
  return answered({
    success: true,
    status: "evaluated",
    groups: picked.groups,
    assumptions: picked.assumptions,
  });
}
