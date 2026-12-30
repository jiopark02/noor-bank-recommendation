// =============================================================================
// Plaid capability scaffold — I/O orchestrator.
//
// Populates a PlaidChatState (see plaidChatContext.ts) for the chat route:
//   L1 (always): connection state from the plaid_connections DB table.
//   L2 (depth "balances"): the accounts of every active connection, read
//       through the shared bank adapter (readBankData, plaidEngineAdapter.ts),
//       accounts only.
//
// Kept separate from plaidChatContext.ts so the pure prompt-assembly helpers
// stay importable with zero side effects (and unit-testable without the SDK).
//
// Constraints:
//  - No storage, no cache — live fetch only.
//  - Multi-connection safe: reads plaid_connections directly (never .single()).
//    At depth "balances", a connection whose read fails is reported as needing
//    reconnection or as not read this turn, and the others are read. The
//    exception is a token that does not decrypt: when no active connection's
//    token decrypts (one active connection included), the adapter throws and
//    the turn gets the "state unknown" block, as for a DB error.
//  - DB error on the connection read THROWS (so the route emits an explicit
//    "state unknown" block) — distinct from an empty result ("no connections").
//    This does not use the shared getAllPlaidConnections helper: that helper
//    reports a failed read by returning null, where this path needs a throw,
//    and it selects the whole row where this path reads four columns.
//  - Null/undefined Plaid balances are preserved as "unavailable", never 0.
//  - userId comes only from the verified token (passed in by the caller).
//
// The second part of this file (getOwnAggregatesForChat) reads the same
// user's connections in full and runs the finance engine over them, for the
// figures block of a turn with a financial question; the third
// (listSharedForChat, readSharedForChat) reads the connections another
// household member shares with the user, one read per owner with that
// owner's id. Each has its own header below.
// =============================================================================

import { isPlaidConfigured } from "@/lib/plaid";
import { createAdminClient, createServerClient } from "@/lib/supabase";
import { readEngineSetting } from "@/lib/engineSettingsStore";
import {
  EngineContractBreach,
  EngineOutputUnexpected,
  EngineSettingUnusable,
  READ_WINDOW_DAYS,
  bankWindow,
  engineNowIso,
  engineProfileOf,
  everyConnectionRead,
  liveAdapterDeps,
  loggedErrorName,
  readBankData,
  runCashFlowEngineForChat,
  type BankConnectionState,
  type BankRead,
  type InsightSection,
  type NextRecurringCharge,
  type ReadAccount,
  type RouteInsights,
  type RouteSummary,
  type StoredConnectionRow,
  type UserToday,
} from "@/lib/plaidEngineAdapter";
import { DISPLAY_WINDOW_DAYS } from "@/lib/bankSummaryView";
import { isPlaidTokenCryptoConfigured, isPlaidTokenCryptoError } from "@/lib/plaidTokenCrypto";
import {
  unavailableOwnAggregates,
  type OwnAggregateFigure,
  type OwnAggregatesState,
  type PlaidChatAccount,
  type PlaidChatConnection,
  type PlaidChatConnectionRead,
  type PlaidChatDepth,
  type PlaidChatState,
  type SharedChatOwner,
  type SharedChatState,
} from "@/lib/plaidChatContext";
import {
  SHARED_ACCOUNTS_READ_TIMEOUT_MS,
  type SharedAccountsStore,
  type SharedConnection,
} from "@/lib/householdSharedAccounts";
import { makeSharedAccountsStore } from "@/lib/householdSharedAccountsStore";
import { logSafeCode } from "@/lib/householdInvite";

/**
 * The plaid_connections read failed. Thrown so the caller can tell this case
 * from any other failure; the message names the read, and `code` is the
 * database's error code when it sent one (never a row or a message).
 */
export class PlaidConnectionReadError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null, cause: unknown) {
    super(message, { cause });
    this.name = "PlaidConnectionReadError";
    this.code = code;
    // ES5 target: keep instanceof working on the subclass.
    Object.setPrototypeOf(this, PlaidConnectionReadError.prototype);
  }
}

/**
 * Maps Plaid account type + subtype to a human "kind" label. Subtype-aware so a
 * savings account is not mislabeled "checking".
 * Returns a raw label; it is sanitized at render time in the pure builder.
 */
function mapAccountKind(
  type: string | null | undefined,
  subtype: string | null | undefined
): string {
  if (typeof subtype === "string" && subtype.trim()) return subtype.trim();
  switch (type) {
    case "depository":
      return "bank account";
    case "credit":
      return "credit";
    case "loan":
      return "loan";
    case "investment":
      return "investment";
    default:
      return "account";
  }
}

/** One account as the chat block shows it. Cents become dollars; null stays unknown. */
function toChatAccount(a: ReadAccount): PlaidChatAccount {
  const known = a.currentCents !== null;
  return {
    label: a.name || a.officialName || "Account",
    kind: mapAccountKind(a.type, a.subtype),
    balanceStatus: known ? "known" : "unavailable",
    owed: a.type === "credit" || a.type === "loan",
    current: known ? (a.currentCents as number) / 100 : undefined,
    available: a.availableCents !== null ? a.availableCents / 100 : undefined,
    currency: a.currency || undefined,
  };
}

function readOf(status: BankConnectionState): PlaidChatConnectionRead {
  if (status === "ok") return "read";
  if (status === "login_required") return "needs_reconnect";
  return "not_read";
}

interface ConnectionRow {
  institution_name: unknown;
  status: unknown;
  access_token: unknown;
  item_id: unknown;
}

/**
 * Builds the per-turn Plaid state for the chat prompt.
 *
 * @param userId  Authenticated user id (from the verified token — never a body).
 *   Also the additional authenticated data for decrypting the stored tokens,
 *   so it must be passed through unmodified.
 * @param opts.depth  "connection" = DB read only; "balances" = also read the
 *   accounts of every active connection, live.
 *
 * A DB error on the connection read throws; the route wraps this call in
 * try/catch and falls back to an explicit "state unknown" (readError) block.
 * An empty result is NOT an error — it is a genuine "no connections".
 *
 * At depth "balances" each active connection is marked with what its read came
 * to (read / needs_reconnect / not_read). A token that does not decrypt marks
 * only its own connection not_read; when no token decrypts, the adapter
 * throws, and that throw reaches the route like the DB error does: a fault
 * shared by every row is the key's, not any one bank's. When Plaid is not
 * configured, nothing is read and every active connection is not_read.
 *
 * @param opts.signal  Optional. Passed to the connection read and to every
 *   Plaid call so a caller that has stopped waiting can cancel them. When it
 *   has already been aborted after the connection read, no Plaid call is made.
 *   A cancelled call marks its connection not_read like any other failure, so
 *   a caller that cancels must not use the result.
 * @param opts.userToday  The request's calendar date, decided once by the
 *   caller (the chat route) and given to every bank read of the request; this
 *   function decides no date of its own.
 */
export async function getPlaidChatState(
  userId: string,
  opts: { depth: PlaidChatDepth; signal?: AbortSignal; userToday: UserToday }
): Promise<PlaidChatState> {
  // L1 — authoritative connection state, read directly (see file header for why
  // not getAllPlaidConnections). Multi-connection safe (no .single()). On a DB
  // error we THROW so the route can surface an explicit unknown state rather
  // than a false "not connected"; an empty result is a genuine "no connections".
  const supabase = createServerClient();
  const connectionsQuery = supabase
    .from("plaid_connections")
    .select("institution_name,status,access_token,item_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  const { data, error } = await (opts.signal
    ? connectionsQuery.abortSignal(opts.signal)
    : connectionsQuery);

  if (error) {
    const code = (error as { code?: unknown }).code;
    throw new PlaidConnectionReadError(
      `getPlaidChatState: failed to read plaid_connections: ${error.message}`,
      typeof code === "string" && code !== "" ? code : null,
      error
    );
  }

  const rows: ConnectionRow[] = data ?? [];

  const connections: PlaidChatConnection[] = rows.map((r) => ({
    institution: typeof r.institution_name === "string" ? r.institution_name : "",
    status: r.status === "active" ? "active" : "error",
  }));

  // Indexes into rows/connections of the active connections, in row order.
  const activeIndexes: number[] = [];
  rows.forEach((r, i) => {
    if (r.status === "active") activeIndexes.push(i);
  });
  const connected = activeIndexes.length > 0;

  const state: PlaidChatState = {
    depth: opts.depth,
    connected,
    connections,
  };

  // L2 — accounts. Only at depth "balances" and when connected. Live read, no
  // storage, no cache.
  if (opts.depth !== "balances" || !connected) return state;

  if (!isPlaidConfigured()) {
    for (const i of activeIndexes) connections[i].read = "not_read";
    state.accounts = [];
    return state;
  }

  // Cancelled while the connection read was answering: make no Plaid call.
  if (opts.signal?.aborted) return state;

  const adapterRows: StoredConnectionRow[] = activeIndexes.map((i) => ({
    access_token: rows[i].access_token as string,
    item_id: rows[i].item_id as string,
    institution_name:
      typeof rows[i].institution_name === "string"
        ? (rows[i].institution_name as string)
        : null,
  }));

  // An accounts-only read makes no use of the window: it bounds transaction
  // reads, which are not made here. One day ending on the request's date
  // satisfies the signature.
  const read = await readBankData(
    userId,
    adapterRows,
    { accounts: true, transactions: false, recurring: false },
    bankWindow(opts.userToday.today, 1),
    liveAdapterDeps(),
    { itemStatus: false, signal: opts.signal, logOrigin: "chat" }
  );

  // read.connections is in the order of adapterRows.
  activeIndexes.forEach((rowIndex, k) => {
    connections[rowIndex].read = readOf(read.connections[k].status);
  });
  state.accounts = read.accounts.map(toChatAccount);
  return state;
}

// =============================================================================
// Figures the finance engine computes from the user's own banks.
//
// The same read and the same engine run the summary route makes for the
// screens (transactions, recurring streams and accounts of every active
// connection, between two Item reads, then one engine run), for the verified
// user's own connections only: the rows come from one plaid_connections read
// filtered by that id, and nothing here asks what another household member
// shares. The engine is given the safety floor the same user stored, read by
// the same id.
// Nothing is stored or cached; every call reads and computes again.
//
// What leaves this function is an OwnAggregatesState: amounts, counts, months
// and dates. The engine's answer also holds each recurring charge's label and
// the read holds every transaction's text; neither is copied.
//
// It never throws and never outlasts its time limit: a failed or late read,
// a refused engine input or an unreadable answer comes back as an outcome with
// every figure not available, so the chat turn goes on without the figures.
// =============================================================================

/** Default limit of one figures read and its engine run. An unvalidated default. */
export const OWN_AGGREGATES_READ_TIMEOUT_MS = 12_000;

/**
 * How one figures read ended:
 *   ok                      the banks were read and the engine ran
 *   no_connection           the user has no active connection
 *   not_configured          Plaid or the token key is not configured
 *   read_failed             the connection read or the bank read failed
 *   settings_read_failed    the user's stored engine setting could not be
 *                           read or used; no bank is read and no engine run
 *                           is made with the default in its place
 *   no_bank_read            no connection could be read
 *   timeout                 the time limit passed first
 *   cancelled               the caller cancelled
 *   engine_input_error      the engine refused the input
 *   engine_output_unexpected  the engine's answer lacked a field
 *   engine_failed           the engine run failed in another way
 */
export type OwnAggregatesOutcome =
  | "ok"
  | "no_connection"
  | "not_configured"
  | "read_failed"
  | "settings_read_failed"
  | "no_bank_read"
  | "timeout"
  | "cancelled"
  | "engine_input_error"
  | "engine_output_unexpected"
  | "engine_failed";

export interface OwnAggregatesRead {
  outcome: OwnAggregatesOutcome;
  /** An error code or a fixed word for the log; never a message. */
  code: string;
  /** The figures; every one not available unless the outcome is "ok". */
  state: OwnAggregatesState;
  /** Active connections found, and how many of them were read. */
  connections: number;
  read: number;
  /** Milliseconds the bank read and the engine run took; -1 when not made. */
  readMs: number;
  engineMs: number;
}

function ownAggregatesFailure(
  outcome: OwnAggregatesOutcome,
  code: string,
  counts: { connections?: number; read?: number; readMs?: number; engineMs?: number } = {}
): OwnAggregatesRead {
  return {
    outcome,
    code: logSafeCode(code),
    state: unavailableOwnAggregates(),
    connections: counts.connections ?? 0,
    read: counts.read ?? 0,
    readMs: counts.readMs ?? -1,
    engineMs: counts.engineMs ?? -1,
  };
}

function figureOf<T, U>(
  section: InsightSection<T>,
  map: (value: T) => U
): OwnAggregateFigure<U> {
  if (section.value !== null) return { value: map(section.value), reason: null };
  if (section.missing === "not_enough_history" || section.missing === "not_applicable") {
    return { value: null, reason: section.missing };
  }
  return { value: null, reason: "unavailable" };
}

/**
 * The figures of one engine run, as the chat block takes them. Only amounts,
 * counts, months and dates are copied: of the recurring charges, their number
 * and total, never an item. When a connection of the read was not read, every
 * figure is not available: the engine's input then lacks that bank, so each
 * would be a figure of the remaining banks only (the rule the insights
 * already follow).
 */
export function ownAggregatesOf(
  summary: RouteSummary,
  insights: RouteInsights | null,
  nextRecurring: NextRecurringCharge | null,
  read: BankRead
): OwnAggregatesState {
  const state = unavailableOwnAggregates();
  if (!everyConnectionRead(read.connections)) return state;

  if (insights !== null) {
    state.average = figureOf(insights.monthlyFlow.average, (a) => ({
      months: a.months.slice(),
      incomeCents: a.incomeCents,
      spendingCents: a.spendingCents,
      surplusCents: a.surplusCents,
    }));
    state.months = figureOf(insights.monthlyFlow.months, (rows) =>
      rows.map((r) => ({
        month: r.month,
        essentialCents: r.essentialCents,
        lumpyCents: r.lumpyCents,
        discretionaryCents: r.discretionaryCents,
        debtPaymentsCents: r.debtPaymentsCents,
      }))
    );
  }

  const safe = summary.safeToSpend;
  if (
    summary.coverage.safeToSpendShowable === true &&
    safe.status === "computed" &&
    typeof safe.amountCents === "number"
  ) {
    state.safeToSpend = {
      value: { amountCents: safe.amountCents, until: safe.horizon ? safe.horizon.to : null },
      reason: null,
    };
  }

  const total = summary.recurring.totalMonthlyCents;
  if (typeof total === "number") {
    state.recurring = {
      value: {
        count: summary.recurring.items.length,
        totalMonthlyCents: total,
        next:
          nextRecurring === null
            ? null
            : { date: nextRecurring.date, cents: nextRecurring.cents },
      },
      reason: null,
    };
  }
  return state;
}

/**
 * Reads the verified user's own active connections in full and runs the
 * finance engine over them, for the chat's figures block.
 *
 * @param userId  Authenticated user id (from the verified token, never a
 *   body). Also the additional authenticated data for decrypting the stored
 *   tokens, so it must be passed through unmodified.
 * @param opts.signal  Passed to the connection read and to every Plaid call.
 * @param opts.timeoutMs  The limit of the read and the engine run together
 *   (OWN_AGGREGATES_READ_TIMEOUT_MS by default). When it passes first the
 *   Plaid calls are cancelled and the outcome is "timeout".
 * @param opts.now  The clock, read once by the caller. The engine is given
 *   this clock moved on by the time the read took (engineNowIso).
 * @param opts.userToday  The request's calendar date at `now`, decided once
 *   by the caller (the chat route, from the browser's time zone, falling back
 *   to the UTC date) and given to every bank read of the request. It decides
 *   the read window, the cash-flow period and every date the engine works
 *   out; this function decides no date of its own.
 */
export async function getOwnAggregatesForChat(
  userId: string,
  opts: { signal?: AbortSignal; timeoutMs?: number; now: Date; userToday: UserToday }
): Promise<OwnAggregatesRead> {
  const timeoutMs = opts.timeoutMs ?? OWN_AGGREGATES_READ_TIMEOUT_MS;
  const controller = new AbortController();
  const outer = opts.signal;
  const onOuterAbort = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuterAbort);
  }
  const startedAtMs = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = readAndComputeOwnAggregates(
      userId,
      controller.signal,
      opts.now,
      opts.userToday,
      startedAtMs,
      startedAtMs + timeoutMs
    ).then(undefined, (error: unknown) =>
      // Nothing below is meant to throw; whatever does is an outcome too.
      ownAggregatesFailure("read_failed", loggedErrorName(error))
    );
    const limit = new Promise<OwnAggregatesRead>((resolve) => {
      timer = setTimeout(() => {
        // Answer first, so nothing the abort triggers can settle the race.
        resolve(ownAggregatesFailure("timeout", "timeout", { readMs: Date.now() - startedAtMs }));
        controller.abort();
      }, timeoutMs);
    });
    return await Promise.race([work, limit]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuterAbort);
  }
}

async function readAndComputeOwnAggregates(
  userId: string,
  signal: AbortSignal,
  now: Date,
  userToday: UserToday,
  startedAtMs: number,
  limitAtMs: number
): Promise<OwnAggregatesRead> {
  if (!isPlaidConfigured() || !isPlaidTokenCryptoConfigured()) {
    return ownAggregatesFailure("not_configured", "none");
  }
  if (signal.aborted) return ownAggregatesFailure("cancelled", "cancelled");

  const supabase = createServerClient();
  const { data, error } = await supabase
    .from("plaid_connections")
    .select("institution_name,institution_id,status,access_token,item_id,created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .abortSignal(signal);
  if (error) {
    const code = (error as { code?: unknown }).code;
    return ownAggregatesFailure(
      signal.aborted ? "cancelled" : "read_failed",
      typeof code === "string" && code !== "" ? code : "db_read"
    );
  }
  const rows: Array<ConnectionRow & { created_at: unknown; institution_id: unknown }> = data ?? [];
  const adapterRows: StoredConnectionRow[] = [];
  for (const r of rows) {
    if (r.status !== "active") continue;
    adapterRows.push({
      access_token: r.access_token as string,
      item_id: r.item_id as string,
      institution_name: typeof r.institution_name === "string" ? r.institution_name : null,
      institution_id: typeof r.institution_id === "string" ? r.institution_id : null,
      created_at: typeof r.created_at === "string" ? r.created_at : null,
    });
  }
  const connections = adapterRows.length;
  if (connections === 0) return ownAggregatesFailure("no_connection", "none");
  if (signal.aborted) return ownAggregatesFailure("cancelled", "cancelled", { connections });

  // One date decides the read window, the cash-flow period and every date
  // the engine works out, as on the summary route. It is the caller's.
  const readWindow = bankWindow(userToday.today, READ_WINDOW_DAYS);
  const period = bankWindow(userToday.today, DISPLAY_WINDOW_DAYS);

  // What the user chose for the engine, read once and before any bank is
  // read, under the same signal and so inside the same time limit. A read
  // that fails ends here with every figure not available: a figure computed
  // with the engine's default instead would not be the one the screens show.
  const settingRead = await readEngineSetting(supabase, userId, signal);
  if (!settingRead.ok) {
    return ownAggregatesFailure(
      signal.aborted ? "cancelled" : "settings_read_failed",
      signal.aborted ? "cancelled" : settingRead.code,
      { connections }
    );
  }
  let profile: ReturnType<typeof engineProfileOf>;
  try {
    profile = engineProfileOf(settingRead.setting, userToday);
  } catch (error: unknown) {
    if (!(error instanceof EngineSettingUnusable)) throw error;
    return ownAggregatesFailure("settings_read_failed", error.code, { connections });
  }
  if (signal.aborted) return ownAggregatesFailure("cancelled", "cancelled", { connections });

  const readStartedAtMs = Date.now();
  let read: BankRead;
  try {
    read = await readBankData(
      userId,
      adapterRows,
      { accounts: true, transactions: true, recurring: true },
      readWindow,
      liveAdapterDeps(),
      { signal, logOrigin: "chat-aggregates" }
    );
  } catch (error: unknown) {
    return ownAggregatesFailure(
      "read_failed",
      isPlaidTokenCryptoError(error) ? error.reason : "unknown",
      { connections, readMs: Date.now() - readStartedAtMs }
    );
  }
  const readMs = Date.now() - readStartedAtMs;
  const readCount = read.connections.filter((c) => c.status === "ok").length;
  const counts = { connections, read: readCount, readMs };

  // A cancelled call fails its connection like any other failure, so a read
  // that was cancelled is not used. The engine run is synchronous and no
  // timer can cut it: it is not started once the limit has passed.
  if (signal.aborted) return ownAggregatesFailure("cancelled", "cancelled", counts);
  if (Date.now() >= limitAtMs) return ownAggregatesFailure("timeout", "timeout", counts);
  // With no bank read there is nothing to compute: an engine run over empty
  // input would give real-looking zeros.
  if (readCount === 0) return ownAggregatesFailure("no_bank_read", "none", counts);

  const engineStartedAtMs = Date.now();
  try {
    // The profile carries the floor the user stored, or no floor at all when
    // nothing is stored, in which case the engine applies its own default.
    const computed = runCashFlowEngineForChat(
      read,
      {
        ...userToday,
        nowIso: engineNowIso(now, startedAtMs),
        readWindow,
        period,
      },
      profile
    );
    return {
      outcome: "ok",
      code: "none",
      state: ownAggregatesOf(computed.summary, computed.insights, computed.nextRecurring, read),
      connections,
      read: readCount,
      readMs,
      engineMs: Date.now() - engineStartedAtMs,
    };
  } catch (error: unknown) {
    const engineMs = Date.now() - engineStartedAtMs;
    if (error instanceof EngineContractBreach) {
      return ownAggregatesFailure("engine_input_error", error.code, { ...counts, engineMs });
    }
    if (error instanceof EngineOutputUnexpected) {
      return ownAggregatesFailure("engine_output_unexpected", "none", { ...counts, engineMs });
    }
    return ownAggregatesFailure("engine_failed", loggedErrorName(error), { ...counts, engineMs });
  }
}

// =============================================================================
// Bank data another household member shares with the user.
//
// Which connections those are is answered by the database's shared-connections
// function, through the shared-accounts store (householdSharedAccountsStore.ts),
// called with the verified user's id and nothing else; this module adds no
// condition of its own. Reads are made per owner, with that owner's id, which
// the stored token is bound to: rows of two owners never go to one read.
// Accounts only: no transactions, no recurring streams, no Item read.
//
// Two steps, so the chat route can decide in between whether the turn needs
// the data at all: listSharedForChat says what is shared and whose it is
// (no bank call); readSharedForChat reads it and then asks the function
// again, keeping only connections still shared.
// =============================================================================

/** A shared connection whose data entered a turn: what the save records. */
export interface SharedChatSource {
  ownerUserId: string;
  connectionId: number;
}

/** What is shared with the user, before any bank is read. */
export interface SharedChatList {
  /** The function's rows, in the order it returned them. */
  connections: SharedConnection[];
  /** First names by owner id; null where there is none or it was unreadable. */
  firstNames: Record<string, string | null>;
}

/** The shared data read for one turn, and the connections it came from. */
export interface SharedChatRead {
  state: SharedChatState;
  /** Every connection the block names, read or not. */
  sources: SharedChatSource[];
}

/**
 * The shared-connections function failed, on the first call ("list") or on
 * the call after the reads ("recheck"), or the reads and that second call did
 * not finish inside their time limit ("timeout"), or the reads were cancelled,
 * by that limit or by the caller, so the second call was not made
 * ("cancelled"). `code` is the database's error code, or a fixed word; never
 * a message.
 */
export type SharedChatReadStage = "list" | "recheck" | "timeout" | "cancelled";

export class SharedChatReadError extends Error {
  readonly stage: SharedChatReadStage;
  readonly code: string;

  constructor(stage: SharedChatReadStage, code: string) {
    super(`shared connections could not be read (${stage})`);
    this.name = "SharedChatReadError";
    this.stage = stage;
    this.code = code;
    // ES5 target: keep instanceof working on the subclass.
    Object.setPrototypeOf(this, SharedChatReadError.prototype);
  }
}

export interface SharedChatDeps {
  store: SharedAccountsStore;
  log: (line: string) => void;
}

function liveSharedDeps(): SharedChatDeps {
  return {
    store: makeSharedAccountsStore(createAdminClient()),
    log: (line) => console.warn(line),
  };
}

const SHARED_ACCOUNTS_ONLY = { accounts: true, transactions: false, recurring: false };

/**
 * What other household members share with the user, and their first names.
 * Reads no bank. A failed call of the function throws SharedChatReadError; a
 * failed name read only leaves every name null.
 *
 * @param userId  The verified user's id (never a body value).
 */
export async function listSharedForChat(
  userId: string,
  deps: SharedChatDeps = liveSharedDeps()
): Promise<SharedChatList> {
  const rows = await deps.store.readSharedConnections(userId);
  if (!rows.ok) throw new SharedChatReadError("list", rows.code);
  const firstNames: Record<string, string | null> = {};
  const owners: string[] = [];
  for (const c of rows.value) {
    if (owners.indexOf(c.ownerUserId) === -1) owners.push(c.ownerUserId);
  }
  for (const owner of owners) firstNames[owner] = null;
  if (owners.length > 0) {
    const names = await deps.store.readFirstNames(owners);
    if (names.ok) {
      for (const owner of owners) firstNames[owner] = names.value[owner] ?? null;
    } else {
      deps.log(`[chat-shared] outcome=names_failed code=${logSafeCode(names.code)}`);
    }
  }
  return { connections: rows.value, firstNames };
}

type OwnerGroup = { ownerUserId: string; connections: SharedConnection[] };

function groupSharedByOwner(rows: SharedConnection[]): OwnerGroup[] {
  const groups: OwnerGroup[] = [];
  const index: Record<string, number> = {};
  for (const row of rows) {
    if (!Object.prototype.hasOwnProperty.call(index, row.ownerUserId)) {
      index[row.ownerUserId] = groups.length;
      groups.push({ ownerUserId: row.ownerUserId, connections: [] });
    }
    groups[index[row.ownerUserId]].connections.push(row);
  }
  return groups;
}

/** One shared connection as this turn read it. */
type ReadConnection = {
  source: SharedConnection;
  connection: PlaidChatConnection;
  accounts: PlaidChatAccount[];
};

function notRead(rows: SharedConnection[]): ReadConnection[] {
  return rows.map((source) => ({
    source,
    connection: {
      institution: source.row.institution_name ?? "",
      status: "active",
      read: "not_read",
    },
    accounts: [],
  }));
}

async function readOwnerForChat(
  group: OwnerGroup,
  canRead: boolean,
  signal: AbortSignal | undefined,
  log: (line: string) => void
): Promise<ReadConnection[]> {
  if (!canRead) return notRead(group.connections);
  const today = new Date().toISOString().slice(0, 10);
  let read: BankRead;
  try {
    read = await readBankData(
      group.ownerUserId,
      group.connections.map((c) => c.row),
      SHARED_ACCOUNTS_ONLY,
      bankWindow(today, 1),
      liveAdapterDeps(),
      { itemStatus: false, signal, logOrigin: "chat-shared" }
    );
  } catch (error) {
    const reason = isPlaidTokenCryptoError(error) ? error.reason : "unknown";
    log(`[chat-shared] outcome=owner_read_failed reason=${logSafeCode(reason)}`);
    return notRead(group.connections);
  }
  return group.connections.map((source, k) => {
    const status = read.connections[k];
    const matches = status !== undefined && status.itemId === source.row.item_id;
    const connectionRead: PlaidChatConnectionRead = matches ? readOf(status.status) : "not_read";
    return {
      source,
      connection: {
        institution: source.row.institution_name ?? "",
        status: "active",
        read: connectionRead,
      },
      accounts:
        connectionRead === "read"
          ? read.accounts.filter((a) => a.itemId === source.row.item_id).map(toChatAccount)
          : [],
    };
  });
}

/**
 * Reads the accounts of every connection in `list`, one read per owner with
 * that owner's id, then calls the function again and keeps only the
 * connections it still returns. A connection that could not be read stays,
 * marked not read and with no account, and is still a source: its bank's name
 * is in the block. When the second call fails, SharedChatReadError is thrown
 * and nothing read may be used.
 *
 * The reads and the second call together are limited to `opts.timeoutMs`
 * (SHARED_ACCOUNTS_READ_TIMEOUT_MS, the limit of the same read on the
 * household card, by default). When it passes first, the bank calls are
 * cancelled and SharedChatReadError with stage "timeout" is thrown, so the
 * turn goes on without the other member's data instead of waiting for a slow
 * bank until the request's own deadline.
 *
 * Once the reads are cancelled, by that limit or by `opts.signal`, the
 * function is not called again: the reads end, a line says the second call
 * was skipped, and the work ends with SharedChatReadError "cancelled", which
 * no caller sees after the limit has already answered.
 *
 * @param opts.signal  Passed to every bank call; a caller that cancels must
 *   not use the result.
 */
export async function readSharedForChat(
  userId: string,
  list: SharedChatList,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  deps: SharedChatDeps = liveSharedDeps()
): Promise<SharedChatRead> {
  const timeoutMs = opts.timeoutMs ?? SHARED_ACCOUNTS_READ_TIMEOUT_MS;
  const controller = new AbortController();
  const outer = opts.signal;
  const onOuterAbort = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuterAbort);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = readAndRecheck(userId, list, controller.signal, deps);
    work.then(undefined, () => undefined);
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Reject first, so nothing the abort triggers can settle the race.
        reject(new SharedChatReadError("timeout", "timeout"));
        controller.abort();
      }, timeoutMs);
    });
    return await Promise.race([work, limit]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuterAbort);
  }
}

async function readAndRecheck(
  userId: string,
  list: SharedChatList,
  signal: AbortSignal,
  deps: SharedChatDeps
): Promise<SharedChatRead> {
  const canRead = isPlaidConfigured() && isPlaidTokenCryptoConfigured();
  const groups = groupSharedByOwner(list.connections);
  // Every owner read starts here, before any wait, so no read begins after a
  // cancellation.
  const reads = await Promise.all(
    groups.map((g) => readOwnerForChat(g, canRead, signal, deps.log))
  );

  // Cancelled by the time limit or by the caller: nothing read is used, so
  // the function is not asked again.
  if (signal.aborted) {
    deps.log("[chat-shared] outcome=recheck_skipped reason=cancelled");
    throw new SharedChatReadError("cancelled", "cancelled");
  }

  const again = await deps.store.readSharedConnections(userId);
  if (!again.ok) throw new SharedChatReadError("recheck", again.code);
  const still: Record<string, true> = {};
  for (const c of again.value) still[`${c.ownerUserId}:${c.connectionId}`] = true;

  const owners: SharedChatOwner[] = [];
  const sources: SharedChatSource[] = [];
  groups.forEach((group, g) => {
    const kept = reads[g].filter(
      (r) => still[`${r.source.ownerUserId}:${r.source.connectionId}`] === true
    );
    if (kept.length === 0) return;
    owners.push({
      firstName: list.firstNames[group.ownerUserId] ?? null,
      connections: kept.map((r) => r.connection),
      accounts: kept.reduce<PlaidChatAccount[]>((all, r) => all.concat(r.accounts), []),
    });
    for (const r of kept) {
      sources.push({ ownerUserId: r.source.ownerUserId, connectionId: r.source.connectionId });
    }
  });
  return { state: { owners }, sources };
}
