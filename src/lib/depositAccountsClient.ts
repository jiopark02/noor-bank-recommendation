import type { SessionReadResult } from "./supabase-browser";
import type {
  DepositAccountsResponse,
  DepositGroup,
  DepositProductType,
  DepositRanked,
  DepositReplay,
  DepositStructure,
} from "./depositAccounts";
import { householdCall, isOk, type HouseholdHttp } from "./householdClient";
import { BANK_SCREEN_FETCH_TIMEOUT_MS, withFetchTimeout } from "./screenFetchTimeout";

/**
 * The browser side of POST /api/finance/deposit-accounts: the one request,
 * and reading its answer. Decisions only; the screen lays out what
 * depositAccountsView.ts makes of the result.
 *
 * The answer's types come from depositAccounts.ts by type only; no value of
 * that server module is imported here.
 *
 * An answer is used only when every part of it has the expected shape;
 * anything else is a failed load, never a part of a comparison. A failed
 * answer's `error` sentence and `code` are not carried into the result. An
 * answer in shape is carried as data, strings from the server included (the
 * product and institution names, the group reason, the code lists and the
 * fee kinds); which of them is drawn is depositAccountsView.ts's decision.
 * Nothing here reads or writes browser storage or logs.
 */

export const DEPOSIT_ACCOUNTS_PATH = "/api/finance/deposit-accounts";

/**
 * How a load ended:
 *   answer              a 2xx answer in shape
 *   session_ended       the session read found no session; nothing was sent
 *   session_unconfirmed the session could not be confirmed (nothing was sent),
 *                       or the server answered 401. A 401 is not an ended
 *                       session: the request went out only because the
 *                       browser holds a session, so the sign-in page would
 *                       read that same session and send the user straight
 *                       back. A page reload reads the session afresh.
 *   failed              anything else: another status, no answer, the time
 *                       limit passed, or an answer of another shape
 */
export type DepositLoad =
  | { kind: "answer"; answer: DepositAccountsResponse }
  | { kind: "session_ended" }
  | { kind: "session_unconfirmed" }
  | { kind: "failed" };

const SIMPLE_STATUSES: ReadonlyArray<string> = [
  "disabled",
  "state_missing",
  "state_unsupported",
  "no_bank",
  "banks_not_read",
];
const PRODUCT_TYPES: ReadonlyArray<DepositProductType> = ["checking", "savings_mmda"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isCount(value: unknown): value is number {
  return isInt(value) && value >= 0;
}

function isCountOrNull(value: unknown): value is number | null {
  return value === null || isCount(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function codesOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return null;
    out.push(value[i] as string);
  }
  return out;
}

function readReplay(value: unknown): DepositReplay | null {
  const r = recordOf(value);
  if (r === null) return null;
  const byKind = recordOf(r.feesByKind);
  if (byKind === null) return null;
  const feesByKind: Record<string, number> = {};
  const kinds = Object.keys(byKind);
  for (let i = 0; i < kinds.length; i++) {
    const cents = byKind[kinds[i]];
    if (!isInt(cents)) return null;
    feesByKind[kinds[i]] = cents;
  }
  const unfavorableReads = codesOf(r.unfavorableReads);
  if (unfavorableReads === null) return null;
  if (!isInt(r.feesCents) || !isInt(r.interestCents) || !isInt(r.bonusCents) || !isInt(r.netCents)) {
    return null;
  }
  if (!isCount(r.waivedCycles) || !isCount(r.overdraftItems)) return null;
  const negativeDays = r.negativeDays;
  const feeDays = r.feeDays;
  const longestNegativeRunDays = r.longestNegativeRunDays;
  if (!isCountOrNull(negativeDays) || !isCountOrNull(feeDays) || !isCountOrNull(longestNegativeRunDays)) {
    return null;
  }
  // The server hides the three day counts together or not at all.
  const hidden = [negativeDays, feeDays, longestNegativeRunDays].filter((d) => d === null).length;
  if (hidden !== 0 && hidden !== 3) return null;
  return {
    feesCents: r.feesCents,
    feesByKind,
    interestCents: r.interestCents,
    bonusCents: r.bonusCents,
    netCents: r.netCents,
    waivedCycles: r.waivedCycles,
    overdraftItems: r.overdraftItems,
    unfavorableReads,
    negativeDays,
    feeDays,
    longestNegativeRunDays,
  };
}

function readStructure(value: unknown): DepositStructure | null {
  const s = recordOf(value);
  if (s === null) return null;
  if (typeof s.maintenanceFree !== "boolean" || typeof s.overdraftFree !== "boolean") return null;
  if (!isCount(s.lowestTierApyBps)) return null;
  return {
    maintenanceFree: s.maintenanceFree,
    overdraftFree: s.overdraftFree,
    lowestTierApyBps: s.lowestTierApyBps,
  };
}

function readRanked(value: unknown, basis: DepositGroup["basis"]): DepositRanked | null {
  const r = recordOf(value);
  if (r === null) return null;
  if (typeof r.productId !== "string") return null;
  if (!isStringOrNull(r.productName) || !isStringOrNull(r.institutionName)) return null;
  if (!isInt(r.rank) || r.rank < 1) return null;
  let replay: DepositReplay | null = null;
  let structure: DepositStructure | null = null;
  if (basis === "replay") {
    if (r.structure !== null) return null;
    replay = readReplay(r.replay);
    if (replay === null) return null;
  } else {
    if (r.replay !== null) return null;
    structure = readStructure(r.structure);
    if (structure === null) return null;
  }
  const notEvaluatedFees = codesOf(r.notEvaluatedFees);
  const assumptions = codesOf(r.assumptions);
  if (notEvaluatedFees === null || assumptions === null) return null;
  return {
    productId: r.productId,
    productName: r.productName,
    institutionName: r.institutionName,
    rank: r.rank,
    replay,
    structure,
    notEvaluatedFees,
    assumptions,
  };
}

function readGroup(value: unknown): DepositGroup | null {
  const g = recordOf(value);
  if (g === null) return null;
  const productType = PRODUCT_TYPES.find((t) => t === g.productType);
  if (productType === undefined) return null;
  if (g.basis !== "replay" && g.basis !== "structure") return null;
  const basis: DepositGroup["basis"] = g.basis;
  let replayWindow: DepositGroup["replayWindow"] = null;
  let reason: string | null = null;
  if (basis === "replay") {
    const w = recordOf(g.replayWindow);
    if (w === null) return null;
    if (typeof w.start !== "string" || !DATE.test(w.start)) return null;
    if (typeof w.end !== "string" || !DATE.test(w.end)) return null;
    if (g.reason !== null) return null;
    replayWindow = { start: w.start, end: w.end };
  } else {
    if (g.replayWindow !== null) return null;
    if (typeof g.reason !== "string") return null;
    reason = g.reason;
  }
  if (!Array.isArray(g.ranked)) return null;
  const ranked: DepositRanked[] = [];
  for (let i = 0; i < g.ranked.length; i++) {
    const item = readRanked(g.ranked[i], basis);
    if (item === null) return null;
    ranked.push(item);
  }
  return { productType, basis, replayWindow, reason, ranked };
}

/**
 * The answer, or null when any part of it is not in shape. An evaluated
 * answer has exactly one group of each product type; its products keep the
 * order they came in.
 */
export function readDepositAnswer(body: Record<string, unknown>): DepositAccountsResponse | null {
  if (body.success !== true) return null;
  const status = body.status;
  if (typeof status !== "string") return null;
  if (SIMPLE_STATUSES.indexOf(status) >= 0) {
    return { success: true, status: status as Exclude<DepositAccountsResponse["status"], "evaluated"> };
  }
  if (status !== "evaluated") return null;
  if (!Array.isArray(body.groups) || body.groups.length !== PRODUCT_TYPES.length) return null;
  const groups: DepositGroup[] = [];
  const seen: string[] = [];
  for (let i = 0; i < body.groups.length; i++) {
    const group = readGroup(body.groups[i]);
    if (group === null || seen.indexOf(group.productType) >= 0) return null;
    seen.push(group.productType);
    groups.push(group);
  }
  const assumptions = codesOf(body.assumptions);
  if (assumptions === null) return null;
  return { success: true, status: "evaluated", groups, assumptions };
}

/**
 * Reads the session, then sends one POST carrying the browser's time zone
 * only, under the bank screens' time limit (the route reads the user's
 * banks the way the finance summary does). With no session nothing is sent.
 * Never rejects.
 */
export async function loadDepositAccounts(
  read: () => Promise<SessionReadResult>,
  http: HouseholdHttp,
  timeZone: string | null,
  timeoutMs: number = BANK_SCREEN_FETCH_TIMEOUT_MS
): Promise<DepositLoad> {
  let session: SessionReadResult;
  try {
    session = await read();
  } catch {
    return { kind: "session_unconfirmed" };
  }
  try {
    const outcome = await withFetchTimeout(timeoutMs, (signal) =>
      householdCall(session, http, DEPOSIT_ACCOUNTS_PATH, "POST", { timeZone }, signal)
    );
    if (outcome.kind === "session") {
      return outcome.reason === "ended" ? { kind: "session_ended" } : { kind: "session_unconfirmed" };
    }
    if (outcome.kind !== "answer") return { kind: "failed" };
    if (outcome.status === 401) return { kind: "session_unconfirmed" };
    if (!isOk(outcome)) return { kind: "failed" };
    const answer = readDepositAnswer(outcome.body);
    return answer === null ? { kind: "failed" } : { kind: "answer", answer };
  } catch {
    return { kind: "failed" };
  }
}
