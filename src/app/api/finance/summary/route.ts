import { NextRequest, NextResponse } from "next/server";
import { ENGINE_VERSION } from "@sungwon0162/cf-engine";
import { isPlaidConfigured } from "@/lib/plaid";
import {
  authenticateWithCause,
  getAllPlaidConnections,
  handlePlaidError,
} from "@/lib/plaidApiUtils";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { SERVER_FAULT_MESSAGE } from "@/lib/householdCopy";
import { isPlaidTokenCryptoConfigured } from "@/lib/plaidTokenCrypto";
import { DISPLAY_WINDOW_DAYS } from "@/lib/bankSummaryView";
import { readEngineSettingForUser } from "@/lib/engineSettingsStore";
import { logSafeCode } from "@/lib/householdInvite";
import { settleFirstUsedDateForUser } from "@/lib/firstUseStore";
import {
  EngineContractBreach,
  EngineOutputUnexpected,
  EngineSettingUnusable,
  READ_WINDOW_DAYS,
  bankWindow,
  displayTransactions,
  engineNowIso,
  engineProfileOf,
  instantInZone,
  liveAdapterDeps,
  loggedErrorName,
  readBankData,
  resolveToday,
  runCashFlowEngineWithInsights,
  summaryConnections,
  toDisplayAccount,
  type FinanceSummaryResponse,
} from "@/lib/plaidEngineAdapter";

/** Shown when the figures could not be computed from what the banks sent. */
const SUMMARY_NOT_COMPUTED = "We couldn't compute your summary right now.";

/**
 * The answer when the user's stored engine setting could not be read: a fixed
 * code, and one log line with an error code only (no amount, no id).
 */
function settingsUnavailable(code: string): NextResponse {
  console.error(`[finance-summary] settings_read_failed code=${logSafeCode(code)}`);
  return NextResponse.json(
    { error: SUMMARY_NOT_COMPUTED, code: "ENGINE_SETTINGS_UNAVAILABLE" },
    { status: 503 }
  );
}

/**
 * Stores the calendar date of the user's first use, once, in the zone this
 * request named. The figures do not depend on it, so nothing here changes the
 * answer: a failure, or a user with a bank and no record of the first use, is
 * one log line with no amount, date or id.
 */
async function settleFirstUse(userId: string, timeZone: string | null): Promise<void> {
  const outcome = await settleFirstUsedDateForUser(
    userId,
    timeZone === null
      ? null
      : (moment) => {
          const local = instantInZone(moment, timeZone);
          return local === null ? null : local.slice(0, 10);
        }
  );
  if (outcome.kind === "missing") {
    console.warn("[finance-summary] first_use=missing");
  } else if (outcome.kind === "failed") {
    console.warn(`[finance-summary] first_use=failed code=${logSafeCode(outcome.code)}`);
  }
}

/**
 * POST /api/finance/summary
 *
 * The money figures the dashboard and the money screen show: the signed-in
 * user's accounts, the finance engine's summary over them, the insights read
 * from the same engine answer, the transactions of the display window, and
 * each bank connection's status with when that bank last sent its
 * transactions or, for some banks that were not read, why (UnreadCause).
 * Every amount on those screens comes from here; the screens only format it.
 *
 * The user is the verified token's user. Two body fields are read:
 *   - `timeZone`, the browser's IANA zone: it decides which calendar date is
 *     "today" for every date in the answer, and only for this user's own
 *     answer. A missing or unusable value falls back to the UTC date. The
 *     value is not logged or stored; the log line says only which basis was
 *     used. The first request that names a usable zone also settles the
 *     calendar date of the user's first use, which is stored (settleFirstUse).
 *   - `includeTransactions`: exactly `true` adds the transaction list to the
 *     answer, for the screen that shows it. Any other value leaves the field
 *     out. The banks are read the same way either way.
 *
 * The safety floor the user stored, when there is one, is read for the
 * verified user and handed to the engine; nothing about it is read from the
 * body. When that read fails the answer is 503 ENGINE_SETTINGS_UNAVAILABLE and
 * no bank is read.
 */

// The cash-flow engine package uses node:crypto, so this handler runs on the
// Node.js runtime, never the edge runtime.
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    // Authentication first: whether Plaid is configured is told only to a
    // verified user. A verification that fails on our side (no service-role
    // key, or no usable answer from the auth server) is a 503, since it says
    // only that the service is unavailable. A request with no usable
    // Authorization header still gets the 401 when only the service-role key
    // is missing; a missing Supabase URL or anon key is checked before the
    // header is read, so every request then gets the 503.
    const auth = await authenticateWithCause(request);
    if (!auth.ok) {
      return authRefusalResponse("finance-summary", auth.cause);
    }

    // The same body and code /api/plaid/disconnect sends for the same
    // condition. What is missing goes to no one: the screens show their own
    // fixed sentence for a failed load.
    if (!isPlaidConfigured() || !isPlaidTokenCryptoConfigured()) {
      return NextResponse.json(
        { error: SERVER_FAULT_MESSAGE, code: "PLAID_CRYPTO_UNCONFIGURED" },
        { status: 503 }
      );
    }

    const { userId } = auth;
    const includeTransactions = auth.body.includeTransactions === true;
    const allConnections = await getAllPlaidConnections(userId);

    // null means the read failed, not that the user has no banks. Both screens
    // string-match the 404 wording below, so a failed read goes to the outer
    // catch, which answers a generic 500 that neither screen matches.
    if (allConnections === null) {
      throw new Error("Failed to read Plaid connections");
    }

    const activeConnections = allConnections.filter(
      (c) => c.status === "active"
    );
    if (activeConnections.length === 0) {
      return NextResponse.json(
        {
          error:
            "No active bank connections found. Please connect a bank first.",
        },
        { status: 404 }
      );
    }

    // Read the clock and decide "today" once: the read window, the cash-flow
    // period and every date the engine works out come from this one date. Only
    // the engine's `now` is taken later, after the banks are read (engineNowIso).
    const now = new Date();
    const userToday = resolveToday(auth.body.timeZone, now);
    const { today } = userToday;
    console.log(
      `[finance-summary] date_basis=${userToday.dateBasis === "user_time_zone" ? "user" : "utc_fallback"} ` +
        `engine_pkg=${ENGINE_VERSION}`
    );
    // What the user chose for the engine, read once per request and before
    // any bank is read. A read that fails ends the request here: computing
    // with the engine's default instead would show a figure the user did not
    // choose, with nothing on the screen to say so.
    const settingRead = await readEngineSettingForUser(userId);
    if (!settingRead.ok) return settingsUnavailable(settingRead.code);
    let profile: ReturnType<typeof engineProfileOf>;
    try {
      profile = engineProfileOf(settingRead.setting, userToday);
    } catch (error: unknown) {
      if (error instanceof EngineSettingUnusable) return settingsUnavailable(error.code);
      throw error;
    }

    const readWindow = bankWindow(today, READ_WINDOW_DAYS);
    const period = bankWindow(today, DISPLAY_WINDOW_DAYS);
    // The first use is settled beside the bank reads, and the answer waits for
    // both: when the banks are read first, it waits on for the first use, whose
    // calls stop at a time limit (firstUseStore.ts). It never rejects.
    const [read] = await Promise.all([
      readBankData(
        userId,
        activeConnections,
        { accounts: true, transactions: true, recurring: true },
        readWindow,
        liveAdapterDeps()
      ),
      settleFirstUse(userId, userToday.timeZone),
    ]);

    // With no bank read, there is nothing to compute: an engine run over empty
    // input would show real-looking zeros. The statuses still go back, so the
    // screens can say which bank needs attention.
    const anyRead = read.connections.some((c) => c.status === "ok");
    // One engine run gives both the figures and the insights.
    // The profile carries the floor the user stored, or no floor at all when
    // nothing is stored, in which case the engine applies its own default.
    const computed = anyRead
      ? runCashFlowEngineWithInsights(
          read,
          {
            ...userToday,
            nowIso: engineNowIso(now),
            readWindow,
            period,
          },
          profile
        )
      : null;
    const body: FinanceSummaryResponse = {
      success: true,
      connections: summaryConnections(read),
      accounts: anyRead ? read.accounts.map(toDisplayAccount) : [],
      summary: computed ? computed.summary : null,
      insights: computed ? computed.insights : null,
    };
    // The list the money screen shows, from this same read and window: the
    // screen makes no second read of the transactions. Only a request that
    // asks for it gets it.
    if (includeTransactions) {
      body.transactions = anyRead ? displayTransactions(read, period) : [];
    }
    return NextResponse.json(body);
  } catch (error: unknown) {
    // The engine refusing the adapter's input is the adapter's bug; its
    // answer lacking a field the summary's field list names, whether or not a
    // screen reads it yet, is a contract change. Either
    // way only a fixed code is logged: no input value, amount or id.
    if (error instanceof EngineContractBreach) {
      console.error(`[finance-summary] engine_input_error code=${error.code}`);
      return NextResponse.json(
        { error: SUMMARY_NOT_COMPUTED, code: "ENGINE_INPUT_REJECTED" },
        { status: 500 }
      );
    }
    if (error instanceof EngineOutputUnexpected) {
      console.error("[finance-summary] engine_output_unexpected");
      return NextResponse.json(
        { error: SUMMARY_NOT_COMPUTED, code: "ENGINE_OUTPUT_UNEXPECTED" },
        { status: 500 }
      );
    }
    // Only the error's name: its message and stack can carry what a bank or
    // the database sent. A Plaid error's code is logged by handlePlaidError.
    console.error(`[finance-summary] unexpected error=${loggedErrorName(error)}`);
    return handlePlaidError(error);
  }
}
