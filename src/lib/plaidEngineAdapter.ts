// =============================================================================
// Plaid -> finance engine adapter. SERVER ONLY.
//
// The one place where Plaid's account, transaction and recurring-stream
// responses are read and turned into the engine's input. The summary route,
// which serves the dashboard and the money screen, calls this for every read.
// The chat's bank-state read (plaidChatState.ts) calls it for accounts only,
// with no Item read and its own log origin (BankReadOptions). The household
// shared-accounts route calls it the same way, once per owner, with that
// owner's id and only that owner's rows. The chat's read of the engine's
// figures (also plaidChatState.ts) makes the summary route's full read, under
// a log origin of its own, and runs the engine through
// runCashFlowEngineForChat. The deposit account evaluation route makes the
// summary route's full read too, under a log origin of its own, and hands the
// engine input built here (toPackageInput) to the deposit account evaluator;
// it alone asks for each transaction's payment channel in that input.
//
// Server only: it decrypts stored access tokens and calls Plaid. Client code may
// import its TYPES (`import type`), never its values; a source probe in the test
// suite holds that line, since the `server-only` package is not installed.
//
// Rules this module keeps:
//   - Money is integer cents (toCents). A balance Plaid did not report stays
//     null; it is never read as 0.
//   - Account type is Plaid's own type, not the app's collapsed mapping.
//   - Every stored token is decrypted before any Plaid call. When every row
//     fails to decrypt, the read throws with nothing sent: that is the key's
//     fault, not any one connection's. When only some rows fail, each of
//     those connections is reported `failed` with no data and no Plaid call
//     is made with it; the others are read as usual. The log line for such a
//     row carries `cause=decrypt` and the crypto module's reason only.
//   - Each connection answers with a status. A connection that is not `ok`
//     contributes no data at all, so a half-read bank never looks complete.
//   - A read for the engine takes the balances after the transactions they
//     go with, and is kept only when the bank did not update during it
//     (readConnection). Data of two updates never reaches the engine together.
//   - /transactions/sync is asked for one word, whether the bank has sent all
//     of its past transactions (readHistoryComplete). The transactions in its
//     answer are never read, and no answer or failure of it changes a
//     connection's status, balances or transactions.
//   - A recurring stream keeps the currency code Plaid sent with its amounts.
//     Only a stream that names none at all takes its account's currency, from
//     the accounts read on the same connection (see mapStream).
//   - Logs carry status, error code (or crypto reason) and counts only: no
//     item id, token, ciphertext, error message, amount or name.
//   - The keys handed to the engine (connection key, duplicate key) are
//     opaque: the duplicate key is a hash, so no name reaches the engine
//     input. Neither key is part of any response. Beside them each account
//     carries its last digits and the stored id of its institution; that id
//     is in no response either.
//   - A transaction that cannot be used (isUsableTransaction) or repeats one
//     already kept is left out of the engine input and the screens' list
//     alike, and counted on its connection (invalidTransactions). One such
//     element never fails its connection.
// =============================================================================

import { createHash } from "crypto";
import {
  PersonalFinanceCategoryVersion,
  TransactionsUpdateStatus,
  type AccountBase,
  type AccountsGetRequest,
  type AccountsGetResponse,
  type ItemGetRequest,
  type ItemGetResponse,
  type Transaction,
  type TransactionStream,
  type TransactionStreamAmount,
  type TransactionsGetRequest,
  type TransactionsGetResponse,
  type TransactionsRecurringGetRequest,
  type TransactionsRecurringGetResponse,
  type TransactionsSyncRequest,
  type TransactionsSyncResponse,
} from "plaid";
import { plaidClient } from "@/lib/plaid";
import {
  decryptPlaidAccessToken,
  isPlaidTokenCryptoError,
} from "@/lib/plaidTokenCrypto";
import { getPlaidErrorCode } from "@/lib/plaidErrorRedaction";
import {
  analyzeCashFlow,
  EngineInputError,
  pfcPrimaryOf,
  type CardInterest,
  type CfInput,
  type CfResult,
  type EngineInputErrorCode,
  type ReasonCode,
  type UserProfile,
} from "@sungwon0162/cf-engine";
import { isFloorCents, type EngineSetting } from "@/lib/engineSettings";
import {
  ENGINE_SUMMARY_FIELDS,
  NEXT_ACTION_KINDS,
  SCREEN_SUMMARY_FIELDS,
  SUMMARY_INSIGHTS_FIELDS,
  SUMMARY_NEXT_ACTION_FIELDS,
  banksNotRead,
  pickFields,
  type FieldsOf,
  type InsightMissing,
  type IsAny,
  type NoAnyDeep,
  type ScreenNextAction,
  type ScreenSummary,
} from "@/lib/bankSummaryView";
import {
  creditUtilizationOf,
  dayNumber,
  fromDayNumber,
  isCardPaymentCategory,
  isCents,
  isIsoDate,
  toCents,
} from "@/lib/financeEngine";
import type {
  Completeness,
  DateBasis,
  EngineAccount,
  EngineConnection,
  EngineRecurringStream,
  RecurringFrequency,
  RecurringStatus,
} from "@/lib/financeEngine";

/**
 * Days of transactions read, counting today: a full year plus the month
 * before it, inclusive on both ends. The cash flow the screens show covers a
 * shorter window inside it (DISPLAY_WINDOW_DAYS in bankSummaryView).
 */
export const READ_WINDOW_DAYS = 397;
/** Plaid's documented maximum for /transactions/get `count`. */
export const TRANSACTIONS_PAGE_SIZE = 500;
/** Pages read per connection before the window is reported as possibly truncated. */
export const MAX_TRANSACTION_PAGES = 10;
/** Per Plaid call. An unvalidated default. */
export const PLAID_CALL_TIMEOUT_MS = 10_000;
/** Reads of one connection, the first included, before it is given up (readConnection). */
export const BANK_READ_MAX_ATTEMPTS = 3;
/**
 * The calls of one compared read that are not transactions pages, made one
 * after another with them: the Item before, the recurring streams, the
 * accounts, the Item after.
 */
const CALLS_BESIDE_PAGES = 4;
/**
 * The longest one connection's reads may take, by their calls' waits: one read
 * at the page limit. Reading again never goes past it (anotherReadFits). The
 * /transactions/sync call adds nothing to it: it starts with the first of those
 * calls and is waited for no longer than one call's limit from that moment
 * (historyWithin). The screens' own limit is set above it (screenFetchTimeout).
 */
export const BANK_READ_BUDGET_MS =
  (MAX_TRANSACTION_PAGES + CALLS_BESIDE_PAGES) * PLAID_CALL_TIMEOUT_MS;
/** The single currency every figure is computed in. The app serves the US only. */
export const ENGINE_CURRENCY = "USD";

// ---- public shapes ------------------------------------------------------------

export type BankConnectionState = "ok" | "login_required" | "syncing" | "failed";

/**
 * Why a connection that was given up (readConnection) was not read, for the
 * screens' sentence only:
 *   updating        the bank kept updating while it was read. Goes with `failed`.
 *   update_unknown  the bank never said when it last updated, and the
 *                   connection is over 24 hours old. Goes with `syncing`.
 */
export type UnreadCause = "updating" | "update_unknown";

export interface BankConnectionStatus {
  itemId: string;
  institutionName: string | null;
  status: BankConnectionState;
  /**
   * Left out unless one of the two causes is known. The engine is never given
   * it. A screen must take a body without it, or with a value it does not
   * know, as the status alone.
   */
  cause?: UnreadCause;
}

/**
 * A connection as the finance summary sends it: its status, plus when the
 * bank last sent its transactions. `lastSuccessfulUpdate` is the value as the
 * bank wrote it, once it has passed the engine contract (an instant with
 * seconds and a zone of "Z" or ±hh:mm), and null when the value did not pass
 * the contract or the connection was not read. A bank that sent no update
 * time, or whose Item read failed, counts as not read (readConnection). The
 * engine may be given the same instant written in the user's zone
 * (toPackageInput); that form is not sent. Only the summary route builds this;
 * every other reader of a bank read gets the status without the time.
 */
export type SummaryConnection = BankConnectionStatus & { lastSuccessfulUpdate: string | null };

export interface DisplayAccount {
  accountId: string;
  itemId: string;
  institutionName: string | null;
  name: string;
  officialName: string | null;
  mask: string | null;
  type: EngineAccount["type"];
  subtype: string | null;
  currentCents: number | null;
  availableCents: number | null;
  limitCents: number | null;
  currency: string | null;
}

export interface DisplayTransaction {
  transactionId: string;
  accountId: string;
  /** Plaid sign: positive = outflow, negative = inflow. */
  amountCents: number;
  currency: string | null;
  date: string;
  pending: boolean;
  name: string;
  merchantName: string | null;
  logoUrl: string | null;
  /** Plaid's legacy category hierarchy, possibly empty. */
  category: string[];
  pfcPrimary: string | null;
  pfcDetailed: string | null;
}

export interface BankWindow {
  start: string;
  end: string;
}

export type BankCompleteness = Completeness;

/**
 * A summary as the route sends it: the screen fields, plus the one next step
 * the engine picked. `nextAction` is null when the engine's answer about it
 * could not be read; the figures are sent either way.
 */
export type RouteSummary = ScreenSummary & { nextAction: ScreenNextAction | null };

/** One section of the insights: its value, or why it has none. Exactly one is null. */
export type InsightSection<T> = { value: T; missing: null } | { value: null; missing: InsightMissing };

export interface InsightMonthRow {
  month: string;
  essentialCents: number;
  lumpyCents: number;
  discretionaryCents: number;
  debtPaymentsCents: number;
}

export interface InsightAverage {
  incomeCents: number;
  spendingCents: number;
  surplusCents: number;
  savingsRateBp: number;
  housingRatioBp: number;
  debtPaymentRatioBp: number;
  fixedCostRatioBp: number | null;
  months: string[];
}

export interface InsightIrregularIncome {
  lowCents: number;
  midCents: number;
  highCents: number;
  months: string[];
}

export interface InsightEmergencyFund {
  currentCents: number;
  /** Exactly one of these two is null. */
  monthsCoveredTimes100: number | null;
  monthsMissing: InsightMissing | null;
}

export interface InsightCardInterest {
  accountId: string;
  /** Exactly one of these two is null. */
  interestCents: number | null;
  missing: InsightMissing | null;
  months: string[];
}

export interface InsightRecurringDeposit {
  /** null when Plaid gave the deposit neither a merchant name nor a description. */
  name: string | null;
  frequency: RecurringFrequency;
  /** Positive; null when the amount is not known in US dollars. */
  amountCents: number | null;
}

export interface InsightLeftOut {
  transfers: { count: number; cents: number };
  cardPayments: { count: number; cents: number };
  refundsCents: number;
}

/** The insights a summary carries (SUMMARY_INSIGHTS_FIELDS). */
export interface RouteInsights {
  monthlyFlow: {
    months: InsightSection<InsightMonthRow[]>;
    average: InsightSection<InsightAverage>;
    regularIncome: InsightSection<{ monthlyCents: number }>;
    irregularIncome: InsightSection<InsightIrregularIncome>;
  };
  emergencyFund: InsightSection<InsightEmergencyFund>;
  cardInterest: InsightSection<InsightCardInterest[]>;
  recurringDeposits: InsightSection<InsightRecurringDeposit[]>;
  leftOut: InsightSection<InsightLeftOut>;
}

/** Body of a successful POST /api/finance/summary. */
export interface FinanceSummaryResponse {
  success: true;
  connections: SummaryConnection[];
  accounts: DisplayAccount[];
  /**
   * The transactions dated inside the cash-flow period (the screens'
   * display window), from the same read as the figures. Present only when
   * the request's `includeTransactions` is exactly `true`; then empty when no
   * connection could be read.
   */
  transactions?: DisplayTransaction[];
  /**
   * null when no connection could be read. Exactly the fields
   * SCREEN_SUMMARY_FIELDS lists, picked from the engine's answer plus the
   * app's credit utilization, and the next step the engine picked
   * (SUMMARY_NEXT_ACTION_FIELDS); nothing else the engine returns is sent.
   * Some listed fields are sent before any screen reads them.
   */
  summary: RouteSummary | null;
  /**
   * null when `summary` is null, or when the insights could not be built at
   * all. Otherwise exactly the fields of SUMMARY_INSIGHTS_FIELDS, read from
   * the same engine answer as the summary.
   */
  insights: RouteInsights | null;
}

// ---- dependencies -------------------------------------------------------------

type CallOptions = { timeout: number; signal?: AbortSignal };

/** The Plaid calls the adapter makes, shaped like the SDK client so it can be passed as is. */
export interface PlaidReadCalls {
  itemGet(request: ItemGetRequest, options?: CallOptions): Promise<{ data: ItemGetResponse }>;
  accountsGet(
    request: AccountsGetRequest,
    options?: CallOptions
  ): Promise<{ data: AccountsGetResponse }>;
  transactionsGet(
    request: TransactionsGetRequest,
    options?: CallOptions
  ): Promise<{ data: TransactionsGetResponse }>;
  transactionsRecurringGet(
    request: TransactionsRecurringGetRequest,
    options?: CallOptions
  ): Promise<{ data: TransactionsRecurringGetResponse }>;
  transactionsSync(
    request: TransactionsSyncRequest,
    options?: CallOptions
  ): Promise<{ data: TransactionsSyncResponse }>;
}

export interface BankAdapterDeps {
  plaid: PlaidReadCalls;
  /** Plaintext out, stored ciphertext in. Throws on any failure. */
  decrypt: (stored: string, userId: string) => string;
}

/** Production wiring. */
export function liveAdapterDeps(): BankAdapterDeps {
  return {
    plaid: plaidClient,
    decrypt: (stored, userId) => decryptPlaidAccessToken(stored, userId),
  };
}

/** The minimum a stored connection row must carry. */
export interface StoredConnectionRow {
  access_token: string;
  item_id: string;
  institution_name: string | null;
  /**
   * Plaid's id of the institution, as stored. The engine input takes it
   * (BankRead.institutionIds), and the [bank-fields] log line says whether it
   * is blank, never the id itself. That line is written only for a read of
   * both accounts and transactions, so a caller that makes no such read and
   * builds no engine input may leave it out.
   */
  institution_id?: string | null;
  /**
   * When the row was stored. Its age (connectionAge) picks the age word of the
   * log line and decides whether a bank that never named an update gets the
   * cause `update_unknown`, which the finance summary sends and the screens
   * put into words. The bank read never logs the value itself or puts it in
   * its result. Left out, the age is unknown, so such a bank is `syncing` with
   * no cause however long ago it was connected.
   */
  created_at?: string | null;
}

/**
 * Which reads to make. `recurring` needs `accounts`: a stream that names no
 * currency takes its account's, from the accounts read on the same
 * connection, so readBankData refuses recurring without accounts.
 */
export interface BankReadRequest {
  accounts: boolean;
  transactions: boolean;
  recurring: boolean;
}

/**
 * How to make the reads. Every field is optional, and leaving one out keeps
 * the read exactly as it is without it: the same calls, the same request
 * options and the same log lines.
 *
 *   itemStatus  false: no /item/get call at all. The Item's last update is
 *               then unknown (null) and the read is not checked against it
 *               (comparesUpdates). Only for a caller that runs no engine.
 *   signal      Handed to every Plaid call as a request option next to the
 *               timeout, so a caller that stops waiting can cancel them. A
 *               cancelled call fails its connection like any other failure;
 *               a read for the engine also starts no further call. A caller
 *               that cancels must not use the result.
 *   logOrigin   Appended to every log line this read writes as
 *               ` origin=<value>`, so reads made for one caller can be told
 *               apart from the others in the log.
 */
export interface BankReadOptions {
  itemStatus?: boolean;
  signal?: AbortSignal;
  logOrigin?: "chat" | "chat-shared" | "household-shared" | "chat-aggregates" | "deposit-accounts";
}

function originSuffix(opts: BankReadOptions): string {
  return opts.logOrigin ? ` origin=${opts.logOrigin}` : "";
}

// ---- dates --------------------------------------------------------------------

/**
 * The time zone "today" was taken in: none when it is the UTC date, else the
 * zone's name as the platform resolved it (never the value the client sent).
 */
export type TodayBasis =
  | { dateBasis: Extract<DateBasis, "utc">; timeZone: null }
  | { dateBasis: Extract<DateBasis, "user_time_zone">; timeZone: string };

/** What the request said about the user's calendar, as far as it could be used. */
export type UserToday = { today: string } & TodayBasis;

// Characters an IANA zone name (or Etc/GMT±n) can contain. Anything else is
// refused before the platform sees it.
const TIME_ZONE_PATTERN = /^[A-Za-z0-9_+\-/]+$/;
const TIME_ZONE_MAX_LENGTH = 64;

function utcToday(now: Date): UserToday {
  return { today: now.toISOString().slice(0, 10), dateBasis: "utc", timeZone: null };
}

/**
 * The user's calendar date at `now`, from a time zone the client sent.
 *
 * The value must be a string of 1 to 64 characters from TIME_ZONE_PATTERN that
 * the platform accepts as a time zone (Intl.DateTimeFormat throws a
 * RangeError otherwise). It is not compared against Intl.supportedValuesOf:
 * that list names one spelling per zone and differs between ICU versions, so
 * valid aliases would be refused. An accepted value is normalized through
 * resolvedOptions(), and the date is taken in the normalized zone.
 *
 * Anything else falls back to the UTC date with dateBasis "utc". The value the
 * client sent is never returned, logged or stored. The normalized zone is
 * returned for one use only: writing the instants of the engine's input in
 * that zone (toPackageInput). It is not logged, sent or stored either.
 */
export function resolveToday(raw: unknown, now: Date): UserToday {
  if (
    typeof raw !== "string" ||
    raw.length < 1 ||
    raw.length > TIME_ZONE_MAX_LENGTH ||
    !TIME_ZONE_PATTERN.test(raw)
  ) {
    return utcToday(now);
  }
  try {
    const zone = new Intl.DateTimeFormat("en-US", { timeZone: raw }).resolvedOptions().timeZone;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    let year = "";
    let month = "";
    let day = "";
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].type === "year") year = parts[i].value;
      else if (parts[i].type === "month") month = parts[i].value;
      else if (parts[i].type === "day") day = parts[i].value;
    }
    const today = `${year}-${month}-${day}`;
    if (!isIsoDate(today)) return utcToday(now);
    return { today, dateBasis: "user_time_zone", timeZone: zone };
  } catch {
    return utcToday(now);
  }
}

/**
 * The `days`-long window ending on `today`, inclusive on both ends. Throws on
 * an invalid date or length (caller bug).
 */
export function bankWindow(today: string, days: number): BankWindow {
  const end = dayNumber(today);
  if (end === null) throw new Error("bankWindow: invalid today");
  if (!(Number.isSafeInteger(days) && days >= 1)) throw new Error("bankWindow: invalid days");
  return { start: fromDayNumber(end - (days - 1)), end: today };
}

// ---- mappers ------------------------------------------------------------------

function centsOrNull(dollars: number | null | undefined): number | null {
  return typeof dollars === "number" && isFinite(dollars) ? toCents(dollars) : null;
}

const ACCOUNT_TYPES: ReadonlyArray<EngineAccount["type"]> = [
  "depository",
  "credit",
  "loan",
  "investment",
  "brokerage",
  "other",
];

function accountType(raw: unknown): EngineAccount["type"] {
  for (let i = 0; i < ACCOUNT_TYPES.length; i++) {
    if (raw === ACCOUNT_TYPES[i]) return ACCOUNT_TYPES[i];
  }
  return "other";
}

/** An account as read: what the screens show plus what the engine needs. */
export interface ReadAccount extends DisplayAccount {
  balanceAsOf: string | null;
  fetchedAt: string;
  duplicateKey: string | null;
  connectionKey: string;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A string as sent (empty included becomes null), anything else null. */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A string as sent, or null for anything that is not a string. */
function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * An opaque key two connections share for what looks like the same bank
 * account: a hash of the institution's name, the account type and subtype,
 * the last four digits and the account name. null when any of them is
 * missing, so an account is never matched on part of its description.
 */
export function duplicateKeyOf(
  account: AccountBase,
  institutionName: string | null
): string | null {
  const parts: unknown[] = [
    institutionName,
    account.type,
    account.subtype,
    account.mask,
    account.name,
  ];
  for (let i = 0; i < parts.length; i++) {
    if (!nonEmpty(parts[i])) return null;
  }
  return createHash("sha256")
    .update(JSON.stringify(["v2"].concat(parts as string[])))
    .digest("hex");
}

/** The connection key handed to the engine: its position in this request only. */
export function connectionKeyOf(index: number): string {
  return "c" + index;
}

export function mapAccount(
  account: AccountBase,
  connection: { itemId: string; institutionName: string | null; connectionKey: string },
  fetchedAt: string
): ReadAccount {
  const b = account.balances;
  return {
    accountId: account.account_id,
    itemId: connection.itemId,
    institutionName: connection.institutionName,
    name: account.name,
    officialName: account.official_name ?? null,
    mask: account.mask ?? null,
    type: accountType(account.type),
    subtype: stringOrNull(account.subtype),
    currentCents: centsOrNull(b.current),
    availableCents: centsOrNull(b.available),
    limitCents: centsOrNull(b.limit),
    currency: stringOrNull(b.iso_currency_code),
    balanceAsOf: b.last_updated_datetime ?? null,
    fetchedAt,
    duplicateKey: duplicateKeyOf(account, connection.institutionName),
    connectionKey: connection.connectionKey,
  };
}

/**
 * The payment channels the deposit account evaluator reads on a transaction:
 * Plaid's own payment_channel values, spelled as Plaid sends them.
 */
export type EnginePaymentChannel = "online" | "in store" | "other";

const PAYMENT_CHANNELS: ReadonlyArray<EnginePaymentChannel> = ["online", "in store", "other"];

/**
 * Plaid's payment_channel when it is exactly one of EnginePaymentChannel, and
 * null for anything else: null, missing, another value or another casing. A
 * value outside the evaluator's list is never passed on; null tells the
 * evaluator the channel is unknown.
 */
export function paymentChannelOf(raw: unknown): EnginePaymentChannel | null {
  for (let i = 0; i < PAYMENT_CHANNELS.length; i++) {
    if (raw === PAYMENT_CHANNELS[i]) return PAYMENT_CHANNELS[i];
  }
  return null;
}

/** A transaction as read: what the screens show plus what only the engine needs. */
export interface ReadTransaction extends DisplayTransaction {
  merchantEntityId: string | null;
  /**
   * Given to the engine only when toPackageInput is asked for it
   * (PackageInputOptions.paymentChannel); never to the screens.
   */
  paymentChannel: EnginePaymentChannel | null;
}

/**
 * Whether one element of a /transactions/get page can be used at all. It
 * cannot when it is not an object, or when any of these fails, checked in
 * this order:
 *   - transaction_id is a non-empty string;
 *   - account_id is a non-empty string;
 *   - amount is a number (null and numeric strings are not), and its value in
 *     cents is a safe integer (NaN and Infinity are not);
 *   - date is a calendar date (isIsoDate, the engine's own rule);
 *   - pending is a boolean.
 * The SDK's types promise all of these, so every well-formed answer passes.
 */
export function isUsableTransaction(raw: unknown): raw is Transaction {
  if (typeof raw !== "object" || raw === null) return false;
  const t = raw as Record<string, unknown>;
  if (typeof t.transaction_id !== "string" || t.transaction_id === "") return false;
  if (typeof t.account_id !== "string" || t.account_id === "") return false;
  if (typeof t.amount !== "number") return false;
  if (!isCents(toCents(t.amount))) return false;
  if (typeof t.date !== "string" || !isIsoDate(t.date)) return false;
  if (typeof t.pending !== "boolean") return false;
  return true;
}

/** Maps a transaction that passed isUsableTransaction. */
export function mapTransaction(txn: Transaction): ReadTransaction {
  const pfc = txn.personal_finance_category ?? null;
  return {
    transactionId: txn.transaction_id,
    accountId: txn.account_id,
    amountCents: toCents(txn.amount),
    currency: stringOrNull(txn.iso_currency_code),
    date: txn.date,
    pending: txn.pending,
    name: txn.name,
    merchantName: txn.merchant_name ?? null,
    logoUrl: txn.logo_url ?? null,
    category: stringsOnly(txn.category),
    pfcPrimary: pfc ? textOrNull(pfc.primary) : null,
    pfcDetailed: pfc ? textOrNull(pfc.detailed) : null,
    merchantEntityId: nonEmpty(txn.merchant_entity_id) ? txn.merchant_entity_id : null,
    paymentChannel: paymentChannelOf(txn.payment_channel),
  };
}

const FREQUENCIES: ReadonlyArray<RecurringFrequency> = [
  "WEEKLY",
  "BIWEEKLY",
  "SEMI_MONTHLY",
  "MONTHLY",
  "ANNUALLY",
  "UNKNOWN",
];
const STATUSES: ReadonlyArray<RecurringStatus> = [
  "MATURE",
  "EARLY_DETECTION",
  "TOMBSTONED",
  "UNKNOWN",
];

function oneOf<T extends string>(raw: unknown, allowed: ReadonlyArray<T>): T | null {
  for (let i = 0; i < allowed.length; i++) {
    if (raw === allowed[i]) return allowed[i];
  }
  return null;
}

/**
 * How a stream's amounts name their currency. The first of average_amount and
 * last_amount that carries any code decides:
 *   usd        an ISO code equal to ENGINE_CURRENCY, exactly as sent
 *   other_iso  any other ISO code, including a differently cased "usd"
 *   unofficial an unofficial (non-ISO) code
 *   none       neither amount carries a code of either kind
 */
export type StreamCurrencyShape = "usd" | "other_iso" | "unofficial" | "none";

export const STREAM_CURRENCY_SHAPES: ReadonlyArray<StreamCurrencyShape> = [
  "usd",
  "other_iso",
  "unofficial",
  "none",
];

function isSent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

type AmountCode = { kind: "iso"; code: unknown } | { kind: "unofficial" } | { kind: "none" };

function amountCode(amount: TransactionStreamAmount | null | undefined): AmountCode {
  if (!amount) return { kind: "none" };
  if (isSent(amount.iso_currency_code)) return { kind: "iso", code: amount.iso_currency_code };
  if (isSent(amount.unofficial_currency_code)) return { kind: "unofficial" };
  return { kind: "none" };
}

/** The stream's currency shape and the ISO code it names, if it names one. */
export function streamCurrency(stream: TransactionStream): {
  shape: StreamCurrencyShape;
  iso: string | null;
} {
  let code = amountCode(stream.average_amount);
  if (code.kind === "none") code = amountCode(stream.last_amount);
  if (code.kind === "iso") {
    const iso = typeof code.code === "string" ? code.code : null;
    return { shape: iso === ENGINE_CURRENCY ? "usd" : "other_iso", iso };
  }
  return { shape: code.kind, iso: null };
}

type ShapeCounts = Record<StreamCurrencyShape, number>;

function emptyShapeCounts(): ShapeCounts {
  return { usd: 0, other_iso: 0, unofficial: 0, none: 0 };
}

/** `usd:N,other_iso:N,unofficial:N,none:N` — counts only. */
function formatShapeCounts(counts: ShapeCounts): string {
  const parts: string[] = [];
  for (let i = 0; i < STREAM_CURRENCY_SHAPES.length; i++) {
    parts.push(`${STREAM_CURRENCY_SHAPES[i]}:${counts[STREAM_CURRENCY_SHAPES[i]]}`);
  }
  return parts.join(",");
}

function stringsOnly(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] === "string") out.push(value[i]);
  }
  return out;
}

/** The label a stream gets when Plaid sends neither a merchant name nor a description. */
export const UNNAMED_STREAM_LABEL = "Recurring charge";

/**
 * A stream (outflow or inflow) as Plaid reported it. One gap is filled: when neither
 * amount names a currency of any kind, the stream takes the currency of its
 * own account (`account_id`) from `accountCurrencies`, the accounts read on
 * the same connection; with no such account, or an account without an ISO
 * code, it stays null. A code Plaid did send is kept as sent, so an
 * unofficial or unexpected code still keeps the stream out of the totals.
 */
export function mapStream(
  stream: TransactionStream,
  accountCurrencies: ReadonlyMap<string, string | null>
): EngineRecurringStream {
  const avg = stream.average_amount ?? {};
  const last = stream.last_amount ?? {};
  const { shape, iso } = streamCurrency(stream);
  const pfc = stream.personal_finance_category ?? null;
  return {
    // Checked, not repaired, by the engine contract below (streamFieldFault).
    streamId: stream.stream_id,
    label: textOrNull(stream.merchant_name) ?? textOrNull(stream.description) ?? UNNAMED_STREAM_LABEL,
    frequency: oneOf(stream.frequency, FREQUENCIES) ?? "UNKNOWN",
    averageAmountCents: centsOrNull(avg.amount),
    lastAmountCents: centsOrNull(last.amount),
    currency: shape === "none" ? accountCurrencies.get(stream.account_id) ?? null : iso,
    lastDate: stream.last_date ?? null,
    predictedNextDate: stream.predicted_next_date ?? null,
    isActive: stream.is_active === true,
    status: oneOf(stream.status, STATUSES) ?? "UNKNOWN",
    accountId: nonEmpty(stream.account_id) ? stream.account_id : null,
    pfcPrimary: pfc ? textOrNull(pfc.primary) : null,
    pfcDetailed: pfc ? textOrNull(pfc.detailed) : null,
    legacyCategory: stringsOnly(stream.category),
    transactionIds: stringsOnly(stream.transaction_ids),
  };
}

// ---- reading ------------------------------------------------------------------

function stateForError(error: unknown): { state: BankConnectionState; code: string } {
  const code = getPlaidErrorCode(error);
  if (code === "ITEM_LOGIN_REQUIRED" || code === "INVALID_ACCESS_TOKEN") {
    return { state: "login_required", code };
  }
  if (code === "PRODUCT_NOT_READY") return { state: "syncing", code };
  return { state: "failed", code: code ?? "none" };
}

interface ConnectionRead {
  status: BankConnectionStatus;
  engine: EngineConnection;
  accounts: ReadAccount[];
  transactions: ReadTransaction[];
  /** Elements isUsableTransaction refused; 0 when the connection was not read. */
  invalidTransactions: number;
  streams: EngineRecurringStream[];
  incomeStreams: EngineRecurringStream[];
}

type ItemStatusRead =
  | { state: "skipped" }
  | { state: "ok"; lastSuccessfulUpdate: string | null }
  | { state: "failed"; code: string };

/**
 * The Item's last successful transactions update, from /item/get. Never
 * rejects: a failure, including one thrown before the call is made, is an
 * answer of its own. What it means for the connection is the caller's to
 * decide (readConnection).
 */
function readItemStatus(
  plaid: PlaidReadCalls,
  accessToken: string,
  options: CallOptions
): Promise<ItemStatusRead> {
  return Promise.resolve()
    .then(() => plaid.itemGet({ access_token: accessToken }, options))
    .then((response): ItemStatusRead => {
      const last = response.data.status?.transactions?.last_successful_update;
      return { state: "ok", lastSuccessfulUpdate: nonEmpty(last) ? last : null };
    })
    .catch((error: unknown): ItemStatusRead => ({
      state: "failed",
      code: getPlaidErrorCode(error) ?? "none",
    }));
}

function itemLogFields(item: ItemStatusRead): string {
  const lastUpdate =
    item.state === "ok" && item.lastSuccessfulUpdate !== null ? "present" : "absent";
  const code = item.state === "failed" ? ` item_code=${item.code}` : "";
  return `item=${item.state}${code} last_update=${lastUpdate}`;
}

/**
 * Whether the bank has sent all of its past transactions, from the status word
 * of /transactions/sync: true, false while it is still sending them, and null
 * when the answer does not say. Never rejects: a failure, including one thrown
 * before the call is made, is null too. Nothing else of the answer is read,
 * so it is asked for a single transaction.
 */
async function readHistoryComplete(
  plaid: PlaidReadCalls,
  accessToken: string,
  options: CallOptions
): Promise<boolean | null> {
  try {
    const response = await plaid.transactionsSync({ access_token: accessToken, count: 1 }, options);
    switch (response.data.transactions_update_status) {
      case TransactionsUpdateStatus.HistoricalUpdateComplete:
        return true;
      case TransactionsUpdateStatus.NotReady:
      case TransactionsUpdateStatus.InitialUpdateComplete:
        return false;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * The answer of readHistoryComplete, or null when it has not come within
 * `waitMs`. An answer already there is taken even when no time is left; one
 * that comes later is dropped.
 */
function historyWithin(history: Promise<boolean | null>, waitMs: number): Promise<boolean | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), Math.max(0, waitMs));
    void history.then((complete) => {
      clearTimeout(timer);
      resolve(complete);
    });
  });
}

/** The account types that hold neither cash to spend nor card charges. */
const NO_CASH_OR_CARD_TYPES: ReadonlyArray<EngineAccount["type"]> = [
  "loan",
  "investment",
  "brokerage",
];

/**
 * Whether a connection that was read holds loans and investments only. Its
 * history and its recurring charges then have nothing to say about spending,
 * and must not hold back or shorten the figures of the user's other banks
 * (readConnection, readBankData). A connection with no account at all is not
 * one, nor is one with an account of a type not known here ("other"): neither
 * shows that no cash account is there.
 */
function hasNoCashOrCard(accounts: ReadAccount[]): boolean {
  return accounts.length > 0 && accounts.every((a) => NO_CASH_OR_CARD_TYPES.includes(a.type));
}

/**
 * The codes by which Plaid says that a connection's accounts have no recurring
 * streams to give, as opposed to a call that failed. Only this one: the codes
 * for a product not enabled, for no open account and for a missing consent say
 * nothing of what the accounts hold.
 */
const RECURRING_NOT_SUPPORTED_CODES: ReadonlyArray<string> = ["PRODUCTS_NOT_SUPPORTED"];

/** The earliest valid date among the transactions, or null. */
function earliestDate(transactions: ReadTransaction[]): string | null {
  let earliest: string | null = null;
  for (let i = 0; i < transactions.length; i++) {
    const d = transactions[i].date;
    if (isIsoDate(d) && (earliest === null || d < earliest)) earliest = d;
  }
  return earliest;
}

/**
 * The observed history length: days from the earliest transaction received
 * to the end of the read window (today), inclusive of both ends, or "none"
 * when no transaction arrived.
 */
function historyDays(earliest: string | null, range: BankWindow): string {
  const from = earliest === null ? null : dayNumber(earliest);
  const to = dayNumber(range.end);
  return from === null || to === null ? "none" : String(to - from + 1);
}

function hasCategory(stream: TransactionStream): boolean {
  return !!stream.personal_finance_category;
}

/** Where card-payment streams sit, by the type of the account they name. */
type CardPaymentCounts = { depository: number; credit: number; other: number; none: number };

function emptyCardPaymentCounts(): CardPaymentCounts {
  return { depository: 0, credit: 0, other: 0, none: 0 };
}

function countCardPayment(
  counts: CardPaymentCounts,
  stream: EngineRecurringStream,
  accountTypes: ReadonlyMap<string, EngineAccount["type"]>
): void {
  if (!isCardPaymentCategory(stream)) return;
  const type = stream.accountId === null ? undefined : accountTypes.get(stream.accountId);
  if (type === undefined) counts.none += 1;
  else if (type === "depository") counts.depository += 1;
  else if (type === "credit") counts.credit += 1;
  else counts.other += 1;
}

/** `depository:N,credit:N,other:N,none:N` — counts only. */
function formatCardPaymentCounts(c: CardPaymentCounts): string {
  return `depository:${c.depository},credit:${c.credit},other:${c.other},none:${c.none}`;
}

/** How the Item's last update before one read compares with the one after it. */
export type UpdateMatch = "same" | "changed" | "missing" | "item_failed";

/**
 * Whether the bank's data stayed the same while it was read: "same" only when
 * both /item/get calls answered with the same last update, compared as the
 * text Plaid sent. A failed call or a missing update shows nothing about the
 * data, so neither counts as the same.
 */
export function matchUpdates(before: ItemStatusRead, after: ItemStatusRead): UpdateMatch {
  if (before.state !== "ok" || after.state !== "ok") return "item_failed";
  if (before.lastSuccessfulUpdate === null || after.lastSuccessfulUpdate === null) return "missing";
  return before.lastSuccessfulUpdate === after.lastSuccessfulUpdate ? "same" : "changed";
}

/**
 * Whether one more full read of a connection still ends inside
 * BANK_READ_BUDGET_MS, taking every call at its longest and one transactions
 * page more than the last read had. A connection near the page limit never
 * fits a second read.
 */
export function anotherReadFits(elapsedMs: number, lastPages: number): boolean {
  const calls = Math.min(lastPages + 1, MAX_TRANSACTION_PAGES) + CALLS_BESIDE_PAGES;
  return elapsedMs + calls * PLAID_CALL_TIMEOUT_MS < BANK_READ_BUDGET_MS;
}

/** How long ago a connection was stored, as far as the 24-hour mark matters. */
export type ConnectionAge = "under_24h" | "over_24h" | "unknown";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The age of a connection from its row's `created_at`. Exactly 24 hours is
 * over. A missing or unreadable value is unknown; one in the future is two
 * clocks disagreeing about a new row, so it is under.
 */
export function connectionAge(createdAt: unknown, nowMs: number): ConnectionAge {
  const createdMs = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
  if (!Number.isFinite(createdMs)) return "unknown";
  return nowMs - createdMs >= DAY_MS ? "over_24h" : "under_24h";
}

/**
 * Whether a read is checked against the Item's last update: only a read of
 * both the balances and the transactions, which the engine takes together. A
 * read of one of them has nothing to disagree with, and a caller that leaves
 * the Item out (BankReadOptions.itemStatus) runs no engine.
 */
function comparesUpdates(want: BankReadRequest, opts: BankReadOptions): boolean {
  return want.accounts && want.transactions && opts.itemStatus !== false;
}

/** What the reads of one connection found, counted over all of them. */
interface UpdateTally {
  reads: number;
  /** Reads whose two last updates differed. */
  changed: number;
  /** Reads with no last update before or after them. */
  missing: number;
  /** Reads with a failed /item/get before or after them. */
  itemFailed: number;
}

/** Why a connection is given up: the reads ran out, the time did, or the caller left. */
type GaveUp = "no" | "attempts" | "time" | "cancelled";

/** Counts and fixed words only: never an update time or a connection's age in figures. */
function updateLogFields(
  tally: UpdateTally,
  gaveUp: GaveUp,
  alwaysNull: "no" | "under_24h" | "over_24h" | "age_unknown"
): string {
  return (
    ` reads=${tally.reads} upd_changed=${tally.changed} upd_missing=${tally.missing} ` +
    `item_failed=${tally.itemFailed} gave_up=${gaveUp} always_null=${alwaysNull}`
  );
}

/** One read of a connection's data, before it is known to be of one update. */
interface OneRead {
  accounts: ReadAccount[];
  transactions: ReadTransaction[];
  invalidTransactions: number;
  truncated: boolean;
  pfcV2: number;
  pfcOtherVersion: number;
  /** null when the recurring call was not made or failed. */
  streams: EngineRecurringStream[] | null;
  incomeStreams: EngineRecurringStream[];
  streamsWithCategory: number;
  recurringCode: string;
  shapeCounts: ShapeCounts;
  cardPayOut: CardPaymentCounts;
  cardPayIn: CardPaymentCounts;
}

/**
 * Reads a connection's data once: every transactions page, then the recurring
 * streams, then the accounts. The balances are asked for only after the other
 * two have answered, so they are never older than the transactions read with
 * them.
 *
 * Everything it collects is made here, so a read that is made again starts
 * from nothing. `progress.pages` is written as the pages arrive, for the log
 * line of a read that throws. `beforeCall` runs before every Plaid call and
 * may throw to stop there.
 */
async function readOnce(
  accessToken: string,
  want: BankReadRequest,
  range: BankWindow,
  plaid: PlaidReadCalls,
  options: CallOptions,
  connection: { itemId: string; institutionName: string | null; connectionKey: string },
  progress: { pages: number },
  beforeCall: () => void
): Promise<OneRead> {
  const accounts: ReadAccount[] = [];
  const transactions: ReadTransaction[] = [];
  let invalidTransactions = 0;
  let truncated = false;
  let pfcV2 = 0;
  let pfcOtherVersion = 0;

  if (want.transactions) {
    let offset = 0;
    for (;;) {
      if (progress.pages >= MAX_TRANSACTION_PAGES) {
        truncated = true;
        break;
      }
      beforeCall();
      const response = await plaid.transactionsGet(
        {
          access_token: accessToken,
          start_date: range.start,
          end_date: range.end,
          options: {
            count: TRANSACTIONS_PAGE_SIZE,
            offset,
            include_personal_finance_category: true,
            personal_finance_category_version: PersonalFinanceCategoryVersion.V2,
          },
        },
        options
      );
      progress.pages += 1;
      const page = response.data.transactions;
      for (let i = 0; i < page.length; i++) {
        // Checked before any field is read, so an element that is not a
        // transaction is counted rather than failing the connection.
        const raw: unknown = page[i];
        if (!isUsableTransaction(raw)) {
          invalidTransactions += 1;
          continue;
        }
        const version = raw.personal_finance_category?.version;
        if (version === PersonalFinanceCategoryVersion.V2) pfcV2 += 1;
        else pfcOtherVersion += 1;
        transactions.push(mapTransaction(raw));
      }
      // Every element Plaid sent, kept or not: the offset follows its count.
      offset += page.length;
      if (offset >= response.data.total_transactions) break;
      // More are reported but none arrived: stop rather than ask again.
      if (page.length === 0) {
        truncated = true;
        break;
      }
    }
  }

  // The answer is kept as it came: a stream's currency and account type are
  // looked up in the accounts, which are read after it.
  let recurring: TransactionsRecurringGetResponse | null = null;
  let recurringCode = "none";
  if (want.recurring) {
    beforeCall();
    try {
      const response = await plaid.transactionsRecurringGet(
        {
          access_token: accessToken,
          options: {
            include_personal_finance_category: true,
            personal_finance_category_version: PersonalFinanceCategoryVersion.V2,
          },
        },
        options
      );
      recurring = response.data;
    } catch (error: unknown) {
      recurringCode = getPlaidErrorCode(error) ?? "none";
    }
  }

  if (want.accounts) {
    beforeCall();
    const response = await plaid.accountsGet({ access_token: accessToken }, options);
    const fetchedAt = new Date().toISOString();
    const list = response.data.accounts;
    for (let i = 0; i < list.length; i++) {
      // An account with no id cannot be told apart from another one, and a
      // card left out would understate what is owed: the whole read fails
      // rather than continue without it.
      const raw: unknown = list[i];
      if (
        typeof raw !== "object" ||
        raw === null ||
        !nonEmpty((raw as Record<string, unknown>).account_id) ||
        typeof (raw as Record<string, unknown>).balances !== "object" ||
        (raw as Record<string, unknown>).balances === null
      ) {
        throw new Error("account without a usable id or balances");
      }
      accounts.push(mapAccount(list[i], connection, fetchedAt));
    }
  }

  const out: OneRead = {
    accounts,
    transactions,
    invalidTransactions,
    truncated,
    pfcV2,
    pfcOtherVersion,
    streams: null,
    incomeStreams: [],
    streamsWithCategory: 0,
    recurringCode,
    shapeCounts: emptyShapeCounts(),
    cardPayOut: emptyCardPaymentCounts(),
    cardPayIn: emptyCardPaymentCounts(),
  };
  if (recurring === null) return out;

  // Only this connection's accounts: a stream belongs to an account of its own Item.
  const accountCurrencies = new Map<string, string | null>();
  const accountTypes = new Map<string, EngineAccount["type"]>();
  for (let i = 0; i < accounts.length; i++) {
    if (!accountCurrencies.has(accounts[i].accountId)) {
      accountCurrencies.set(accounts[i].accountId, accounts[i].currency);
      accountTypes.set(accounts[i].accountId, accounts[i].type);
    }
  }
  try {
    const outflow = recurring.outflow_streams ?? [];
    const inflow = recurring.inflow_streams ?? [];
    const mapped: EngineRecurringStream[] = [];
    const mappedIncome: EngineRecurringStream[] = [];
    const counted = emptyShapeCounts();
    const outCounts = emptyCardPaymentCounts();
    const inCounts = emptyCardPaymentCounts();
    let withCategory = 0;
    for (let i = 0; i < outflow.length; i++) {
      counted[streamCurrency(outflow[i]).shape] += 1;
      if (hasCategory(outflow[i])) withCategory += 1;
      const s = mapStream(outflow[i], accountCurrencies);
      countCardPayment(outCounts, s, accountTypes);
      mapped.push(s);
    }
    for (let i = 0; i < inflow.length; i++) {
      if (hasCategory(inflow[i])) withCategory += 1;
      const s = mapStream(inflow[i], accountCurrencies);
      countCardPayment(inCounts, s, accountTypes);
      mappedIncome.push(s);
    }
    // Committed only once every stream mapped, so a failure part-way through
    // reports no streams and no counts rather than some of each.
    out.streams = mapped;
    out.incomeStreams = mappedIncome;
    out.streamsWithCategory = withCategory;
    out.cardPayOut = outCounts;
    out.cardPayIn = inCounts;
    out.shapeCounts = counted;
  } catch (error: unknown) {
    out.recurringCode = getPlaidErrorCode(error) ?? "none";
  }
  return out;
}

/**
 * Reads one connection.
 *
 * A read for the engine (comparesUpdates) is made between two /item/get calls
 * and kept only when both name the same last update. Otherwise everything it
 * read is dropped and the read is made again from the start, up to
 * BANK_READ_MAX_ATTEMPTS reads in all and only while one more fits
 * (anotherReadFits). A connection given up hands on no data: it is `failed`,
 * or `syncing` when every /item/get answered and none named an update, which
 * is a bank whose first update is not known to have ended. What the screens
 * can say about it beyond that goes in the status's `cause` (UnreadCause); a
 * bank whose /item/get failed gets none, since nothing is known of its
 * updates. A Plaid error ends the connection at once, whichever read it comes
 * in.
 *
 * Such a read also asks once, beside its first /item/get, whether the bank has
 * sent all of its past transactions (readHistoryComplete). Only a connection
 * that was read waits for that answer; one that failed or was given up returns
 * without it.
 *
 * A connection of loans and investments only (hasNoCashOrCard) hands on no word
 * on its history, and its recurring charges as "empty" when Plaid says it does
 * not support them there; readBankData gives it no earliest date either. The
 * log line still carries what was answered.
 */
async function readConnection(
  index: number,
  row: StoredConnectionRow,
  accessToken: string,
  want: BankReadRequest,
  range: BankWindow,
  plaid: PlaidReadCalls,
  opts: BankReadOptions
): Promise<ConnectionRead> {
  const itemId = row.item_id;
  const institutionName = row.institution_name ?? null;
  const connectionKey = connectionKeyOf(index);
  // The signal key is added only when there is a signal, so a read made
  // without one passes exactly the options it always has.
  const options: CallOptions = opts.signal
    ? { timeout: PLAID_CALL_TIMEOUT_MS, signal: opts.signal }
    : { timeout: PLAID_CALL_TIMEOUT_MS };
  const origin = originSuffix(opts);
  const comparing = comparesUpdates(want, opts);
  const isCancelled = (): boolean => opts.signal !== undefined && opts.signal.aborted;
  const beforeCall = (): void => {
    if (comparing && isCancelled()) throw new Error("cancelled before the call");
  };

  const notRead = (
    state: BankConnectionState,
    code: string,
    pages: number,
    item: ItemStatusRead,
    updateFields: string,
    lastSuccessfulUpdate: string | null,
    cause: UnreadCause | null
  ): ConnectionRead => {
    console.warn(
      `[bank-read] idx=${index} status=${state} code=${code} pages=${pages} ` +
        `truncated=false pfc_v2=0 pfc_other_version=0 recurring=skipped streams=0 ` +
        `stream_ccy=${formatShapeCounts(emptyShapeCounts())} ` +
        `${itemLogFields(item)} inflow_streams=0 stream_pfc=0 history_days=none ` +
        `card_pay_out=${formatCardPaymentCounts(emptyCardPaymentCounts())} ` +
        `card_pay_in=${formatCardPaymentCounts(emptyCardPaymentCounts())}${updateFields}${origin}`
    );
    return {
      status: { itemId, institutionName, status: state, ...(cause === null ? {} : { cause }) },
      engine: {
        connectionKey,
        state,
        lastSuccessfulUpdate,
        recurringRead: null,
        transactionsTruncated: false,
        earliestTransactionDate: null,
      },
      accounts: [],
      transactions: [],
      invalidTransactions: 0,
      streams: [],
      incomeStreams: [],
    };
  };

  const startedAtMs = Date.now();
  const tally: UpdateTally = { reads: 0, changed: 0, missing: 0, itemFailed: 0 };
  // Whether every /item/get so far answered with no last update.
  let onlyNull = true;
  // Asked once, not per read: a "still sending" can outlive an import that ends
  // during a later read, which only holds figures back until the next refresh.
  let history: Promise<boolean | null> | null = null;

  for (;;) {
    tally.reads += 1;
    const progress = { pages: 0 };
    // Without a comparison the Item is read next to the accounts, or not at all.
    const alongside: Promise<ItemStatusRead> =
      !comparing && want.accounts && opts.itemStatus !== false
        ? readItemStatus(plaid, accessToken, options)
        : Promise.resolve({ state: "skipped" });
    let before: ItemStatusRead = { state: "skipped" };
    let after: ItemStatusRead;
    let read: OneRead;
    try {
      if (comparing) {
        beforeCall();
        if (history === null) history = readHistoryComplete(plaid, accessToken, options);
        before = await readItemStatus(plaid, accessToken, options);
      }
      read = await readOnce(
        accessToken,
        want,
        range,
        plaid,
        options,
        { itemId, institutionName, connectionKey },
        progress,
        beforeCall
      );
      if (comparing) {
        beforeCall();
        after = await readItemStatus(plaid, accessToken, options);
      } else {
        after = await alongside;
      }
    } catch (error: unknown) {
      const { state, code } = stateForError(error);
      const item = comparing ? before : await alongside;
      return notRead(
        state,
        code,
        progress.pages,
        item,
        comparing ? updateLogFields(tally, "no", "no") : "",
        item.state === "ok" ? item.lastSuccessfulUpdate : null,
        null
      );
    }

    if (comparing) {
      const match = matchUpdates(before, after);
      if (match !== "same") {
        const pair = [before, after];
        if (match === "changed") tally.changed += 1;
        if (pair.some((i) => i.state === "failed")) tally.itemFailed += 1;
        if (pair.some((i) => i.state === "ok" && i.lastSuccessfulUpdate === null)) tally.missing += 1;
        if (!pair.every((i) => i.state === "ok" && i.lastSuccessfulUpdate === null)) onlyNull = false;

        const gaveUp: GaveUp =
          tally.reads >= BANK_READ_MAX_ATTEMPTS
            ? "attempts"
            : isCancelled()
              ? "cancelled"
              : anotherReadFits(Date.now() - startedAtMs, progress.pages)
                ? "no"
                : "time";
        if (gaveUp === "no") continue;

        const age = connectionAge(row.created_at, Date.now());
        let cause: UnreadCause | null = null;
        if (onlyNull && age === "over_24h") cause = "update_unknown";
        if (!onlyNull && tally.itemFailed === 0) cause = "updating";
        return notRead(
          onlyNull ? "syncing" : "failed",
          "none",
          progress.pages,
          before.state === "failed" ? before : after,
          updateLogFields(
            tally,
            gaveUp,
            !onlyNull ? "no" : age === "unknown" ? "age_unknown" : age
          ),
          null,
          cause
        );
      }
    }

    const historyComplete =
      history === null
        ? null
        : await historyWithin(history, PLAID_CALL_TIMEOUT_MS - (Date.now() - startedAtMs));

    const { streams, incomeStreams } = read;
    const noCashOrCard = hasNoCashOrCard(read.accounts);
    const recurringRead: EngineConnection["recurringRead"] = !want.recurring
      ? null
      : streams === null
        ? noCashOrCard && RECURRING_NOT_SUPPORTED_CODES.includes(read.recurringCode)
          ? "empty"
          : "failed"
        : streams.length === 0
          ? "empty"
          : "ok";
    // After the usability check, before the duplicate check in readBankData,
    // which sets the engine's earliest date again from what it keeps. The log's
    // history_days uses this one.
    const earliest = earliestDate(read.transactions);
    const recurringLabel = !want.recurring ? "skipped" : streams === null ? "failed" : "ok";
    console.log(
      `[bank-read] idx=${index} status=ok code=${read.recurringCode} pages=${progress.pages} ` +
        `truncated=${read.truncated} pfc_v2=${read.pfcV2} pfc_other_version=${read.pfcOtherVersion} ` +
        `recurring=${recurringLabel} streams=${streams === null ? 0 : streams.length} ` +
        `stream_ccy=${formatShapeCounts(read.shapeCounts)} ` +
        `${itemLogFields(after)} inflow_streams=${incomeStreams.length} ` +
        `stream_pfc=${read.streamsWithCategory} history_days=${historyDays(earliest, range)} ` +
        `card_pay_out=${formatCardPaymentCounts(read.cardPayOut)} ` +
        `card_pay_in=${formatCardPaymentCounts(read.cardPayIn)}` +
        `${comparing ? updateLogFields(tally, "no", "no") : ""}` +
        // Left out when not known, as the engine's field is.
        `${historyComplete === null ? "" : ` history=${historyComplete}`}${origin}`
    );

    return {
      status: { itemId, institutionName, status: "ok" },
      engine: {
        connectionKey,
        state: "ok",
        lastSuccessfulUpdate: after.state === "ok" ? after.lastSuccessfulUpdate : null,
        recurringRead,
        transactionsTruncated: read.truncated,
        earliestTransactionDate: earliest,
        ...(historyComplete === null || noCashOrCard
          ? {}
          : { historicalUpdateComplete: historyComplete }),
      },
      accounts: read.accounts,
      transactions: read.transactions,
      invalidTransactions: read.invalidTransactions,
      streams: streams === null ? [] : streams,
      incomeStreams,
    };
  }
}

/**
 * The crypto module's reason for a failed decrypt, for the log line only.
 * Never the error's message, which is not ours to vouch for, and never any
 * part of the stored value.
 */
function decryptFailureReason(error: unknown): string {
  return isPlaidTokenCryptoError(error) ? error.reason : "unknown";
}

/**
 * The answer for a connection whose stored token would not decrypt: failed,
 * with no data. No Plaid call is made for it.
 */
function decryptFailedRead(
  index: number,
  row: StoredConnectionRow,
  reason: string,
  opts: BankReadOptions
): ConnectionRead {
  const itemId = row.item_id;
  const institutionName = row.institution_name ?? null;
  console.error(
    `[bank-read] idx=${index} status=failed cause=decrypt reason=${reason}${originSuffix(opts)}`
  );
  return {
    status: { itemId, institutionName, status: "failed" },
    engine: {
      connectionKey: connectionKeyOf(index),
      state: "failed",
      lastSuccessfulUpdate: null,
      recurringRead: null,
      transactionsTruncated: false,
      earliestTransactionDate: null,
    },
    accounts: [],
    transactions: [],
    invalidTransactions: 0,
    streams: [],
    incomeStreams: [],
  };
}

type DecryptedToken = { ok: true; token: string } | { ok: false; error: unknown };

// ---- engine contract ----------------------------------------------------------
//
// The engine refuses a whole request when one value breaks its input contract.
// Values Plaid sent that would break it are dealt with here, before the call,
// so one odd value never fails every figure. What happens depends on what the
// value is for. Nothing that is owed (an outflow stream, a card) is dropped:
// dropping it would understate what is owed and overstate what can be spent.
//
//   account balanceAsOf not a valid instant     -> null, counted
//   account amount not a safe integer of cents  -> null, counted
//   cash (depository) account whose available
//   amount was nulled above                     -> its current amount null too,
//                                                  counted
//   connection lastSuccessfulUpdate not valid   -> null, counted
//   outflow stream lastDate / predictedNextDate -> null, counted
//   outflow stream amount not a safe integer,
//   or any stream id empty or not a string      -> that connection's recurring
//                                                  read is "failed"
//   income stream date or amount not valid      -> recurring read "failed"
//   one stream id on two streams (every connection's outflow and income lists
//   together): identical copies keep the first, counted in the log only;
//   copies that differ, or that sit in both lists -> every connection holding
//   one has its recurring read "failed"
//
// A connection whose recurring read is "failed" sends no streams at all: the
// engine checks every stream it is given, used or not. Transactions are
// filtered earlier (isUsableTransaction, invalidTransactions). The counts go
// to the log only, never into the engine input.

/** A calendar date the engine accepts: YYYY-MM-DD, a real day, 2000-01-01 to 9998-12-31. */
export function isEngineDate(value: unknown): value is string {
  return typeof value === "string" && isIsoDate(value);
}

// The engine's instant: seconds required, a fraction of any length, and a
// zone of "Z" or ±hh:mm.
const ENGINE_INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** An instant the engine accepts. Its date part follows isEngineDate. */
export function isEngineInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = ENGINE_INSTANT.exec(value);
  if (!m || !isIsoDate(m[1])) return false;
  if (Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) return false;
  if (m[6] !== "Z" && (Number(m[6].slice(1, 3)) > 23 || Number(m[6].slice(4, 6)) > 59)) {
    return false;
  }
  return true;
}

/** Reads the calendar date and clock time of an instant in one time zone. */
type ZoneClock = (epochMs: number) => Record<string, string>;

function zoneClock(timeZone: string): ZoneClock {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return (epochMs) => {
    const out: Record<string, string> = {};
    const parts = format.formatToParts(new Date(epochMs));
    for (let i = 0; i < parts.length; i++) out[parts[i].type] = parts[i].value;
    return out;
  };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function instantWithClock(value: string, clock: ZoneClock): string | null {
  if (!isEngineInstant(value)) return null;
  const m = ENGINE_INSTANT.exec(value) as RegExpExecArray;
  const [year, month, day] = m[1].split("-").map(Number);
  const zone = m[6];
  const offsetMinutes =
    zone === "Z"
      ? 0
      : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  // Whole seconds of the instant; the fraction is carried over as written.
  const epochMs =
    Date.UTC(year, month - 1, day, Number(m[2]), Number(m[3]), Number(m[4])) - offsetMinutes * 60000;
  const p = clock(epochMs);
  const localMs = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  );
  const shift = (localMs - epochMs) / 60000;
  if (!Number.isInteger(shift) || Math.abs(shift) >= 24 * 60) return null;
  const abs = Math.abs(shift);
  const written =
    `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${m[5] ?? ""}` +
    `${shift < 0 ? "-" : "+"}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  return isEngineInstant(written) ? written : null;
}

/**
 * The same instant written in `timeZone`: that zone's calendar date and clock
 * time at the instant, the fraction of a second exactly as written, and the
 * zone's offset at that instant (not today's, so a value from the other side
 * of a daylight saving change keeps its own date). The engine reads the date
 * of an instant from its text, so this makes that date the user's.
 *
 * Null when the value is not an instant the engine accepts, when the zone is
 * one the platform refuses, or when the result would not be one the engine
 * accepts (a date past the last it takes, say).
 */
export function instantInZone(value: string, timeZone: string): string | null {
  let clock: ZoneClock;
  try {
    clock = zoneClock(timeZone);
  } catch {
    return null;
  }
  return instantWithClock(value, clock);
}

function nullableCents(value: number | null): number | null {
  return value === null || isCents(value) ? value : null;
}

/** What the contract changed on one connection. Counts only. */
export interface ContractCounts {
  balanceAsOfNulled: number;
  amountsNulled: number;
  streamDatesNulled: number;
  lastUpdateNulled: number;
  identicalStreamsDropped: number;
  /** Why the recurring read was set to "failed" here, or "none". */
  recurringFailed: "none" | "stream_field" | "stream_id_conflict";
}

/** One connection's share of a read, before or after the contract. */
export interface ContractConnection {
  engine: EngineConnection;
  accounts: ReadAccount[];
  streams: EngineRecurringStream[];
  incomeStreams: EngineRecurringStream[];
}

function emptyCounts(): ContractCounts {
  return {
    balanceAsOfNulled: 0,
    amountsNulled: 0,
    streamDatesNulled: 0,
    lastUpdateNulled: 0,
    identicalStreamsDropped: 0,
    recurringFailed: "none",
  };
}

/** Whether a stream's own fields fail it outright (see the table above). */
function streamFieldFault(s: EngineRecurringStream, income: boolean): boolean {
  if (typeof s.streamId !== "string" || s.streamId === "") return true;
  if (!(s.averageAmountCents === null || isCents(s.averageAmountCents))) return true;
  if (!(s.lastAmountCents === null || isCents(s.lastAmountCents))) return true;
  if (income) {
    if (!(s.lastDate === null || isEngineDate(s.lastDate))) return true;
    if (!(s.predictedNextDate === null || isEngineDate(s.predictedNextDate))) return true;
  }
  return false;
}

/** The same JSON whatever order an object's keys were written in. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .filter((k) => record[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonicalJson(record[k]))
        .join(",")
    ) + "}";
  }
  return JSON.stringify(value);
}

function recurringWasAnswered(c: EngineConnection): boolean {
  return c.recurringRead === "ok" || c.recurringRead === "empty";
}

/**
 * Applies the engine contract to every connection of one read, in connection
 * order. Pure: the input is not changed.
 */
export function applyEngineContract(connections: ContractConnection[]): {
  connections: ContractConnection[];
  counts: ContractCounts[];
} {
  const counts = connections.map(() => emptyCounts());
  const failed = connections.map(() => false);

  // ---- fields of each connection, account and outflow stream
  const fixed: ContractConnection[] = connections.map((c, i) => {
    const n = counts[i];
    let lastSuccessfulUpdate = c.engine.lastSuccessfulUpdate;
    if (lastSuccessfulUpdate !== null && !isEngineInstant(lastSuccessfulUpdate)) {
      lastSuccessfulUpdate = null;
      n.lastUpdateNulled += 1;
    }
    const accounts = c.accounts.map((a) => {
      let balanceAsOf = a.balanceAsOf;
      if (balanceAsOf !== null && !isEngineInstant(balanceAsOf)) {
        balanceAsOf = null;
        n.balanceAsOfNulled += 1;
      }
      const availableCents = nullableCents(a.availableCents);
      // A cash account whose available balance was dropped must not fall back
      // to its current balance, which leaves out pending withdrawals and can
      // be higher: both go null, so the engine treats the balance as unknown.
      const cashAvailableDropped =
        a.type === "depository" && a.availableCents !== null && availableCents === null;
      const currentCents = cashAvailableDropped ? null : nullableCents(a.currentCents);
      const limitCents = nullableCents(a.limitCents);
      n.amountsNulled +=
        Number(currentCents !== a.currentCents) +
        Number(availableCents !== a.availableCents) +
        Number(limitCents !== a.limitCents);
      return { ...a, balanceAsOf, currentCents, availableCents, limitCents };
    });
    const streams = c.streams.map((s) => {
      let lastDate = s.lastDate;
      let predictedNextDate = s.predictedNextDate;
      if (lastDate !== null && !isEngineDate(lastDate)) {
        lastDate = null;
        n.streamDatesNulled += 1;
      }
      if (predictedNextDate !== null && !isEngineDate(predictedNextDate)) {
        predictedNextDate = null;
        n.streamDatesNulled += 1;
      }
      return { ...s, lastDate, predictedNextDate };
    });
    if (
      recurringWasAnswered(c.engine) &&
      (streams.some((s) => streamFieldFault(s, false)) ||
        c.incomeStreams.some((s) => streamFieldFault(s, true)))
    ) {
      failed[i] = true;
      n.recurringFailed = "stream_field";
    }
    return {
      engine: { ...c.engine, lastSuccessfulUpdate },
      accounts,
      streams,
      incomeStreams: c.incomeStreams.slice(),
    };
  });

  // ---- one stream id on two streams, across every connection still sending
  // streams. Failing a connection only removes copies, so it never turns an
  // id that agreed into one that conflicts: one pass is enough.
  type Copy = { at: number; income: boolean; key: string };
  const copiesById = new Map<string, Copy[]>();
  for (let i = 0; i < fixed.length; i++) {
    if (failed[i]) continue;
    const lists: Array<[EngineRecurringStream[], boolean]> = [
      [fixed[i].streams, false],
      [fixed[i].incomeStreams, true],
    ];
    for (const [list, income] of lists) {
      for (let j = 0; j < list.length; j++) {
        const copy = { at: i, income, key: canonicalJson(list[j]) };
        const known = copiesById.get(list[j].streamId);
        if (known) known.push(copy);
        else copiesById.set(list[j].streamId, [copy]);
      }
    }
  }
  copiesById.forEach((copies) => {
    if (copies.length < 2) return;
    const conflict = copies.some((c) => c.key !== copies[0].key || c.income !== copies[0].income);
    if (!conflict) return;
    for (let k = 0; k < copies.length; k++) {
      failed[copies[k].at] = true;
      counts[copies[k].at].recurringFailed = "stream_id_conflict";
    }
  });

  // ---- identical copies: the first, in connection order, is kept. Decided
  // after every failure above, so a copy is never dropped in favour of one on
  // a connection that then sends no streams.
  const kept = new Set<string>();
  const out: ContractConnection[] = fixed.map((c, i) => {
    if (failed[i]) {
      return {
        engine: { ...c.engine, recurringRead: "failed" },
        accounts: c.accounts,
        streams: [],
        incomeStreams: [],
      };
    }
    const keepFirst = (list: EngineRecurringStream[]) =>
      list.filter((s) => {
        if (kept.has(s.streamId)) {
          counts[i].identicalStreamsDropped += 1;
          return false;
        }
        kept.add(s.streamId);
        return true;
      });
    const streams = keepFirst(c.streams);
    const incomeStreams = keepFirst(c.incomeStreams);
    return { engine: c.engine, accounts: c.accounts, streams, incomeStreams };
  });

  return { connections: out, counts };
}

/**
 * Every connection's answer, merged. Whether the figures are complete, and
 * whether recurring charges are known, is not decided here: the engine
 * decides both from `engineConnections`.
 */
export interface BankRead {
  /** Per connection, for the screens: which bank, and whether it was read. */
  connections: BankConnectionStatus[];
  /**
   * Per connection, for the engine, in the same order; the one built from the
   * i-th row is keyed connectionKeyOf(i), which summaryConnections pairs by.
   */
  engineConnections: EngineConnection[];
  /**
   * The institution id stored on each row, the i-th for the connection keyed
   * connectionKeyOf(i); null when the row has none or a blank one. Kept off
   * the accounts, which are also what the screens and the chat are built from.
   * Without the list every account is given to the engine with a null id.
   */
  institutionIds?: Array<string | null>;
  accounts: ReadAccount[];
  transactions: ReadTransaction[];
  streams: EngineRecurringStream[];
  incomeStreams: EngineRecurringStream[];
}

/**
 * Reads every given connection and merges the results.
 *
 * `rows` are active connections of one person, every one of them a row
 * stored under `userId`; `userId` is that person's id exactly as stored on
 * the rows, used unmodified as the decrypt AAD. A caller reading its own
 * connections passes the verified token's user id. Rows of two people are
 * never passed in one call. All tokens are decrypted before the first Plaid
 * call.
 *
 * When every row fails to decrypt, this throws the first row's error with
 * nothing sent: a fault shared by every row is the key's, and must not be
 * reported as each bank failing. When only some rows fail, each of those
 * connections is answered `failed` with no data, no Plaid call is made with
 * it, and the remaining connections are read as usual.
 *
 * `opts` changes how the reads are made (BankReadOptions); without it a read
 * of accounts and transactions is made for the engine (readConnection).
 */
export async function readBankData(
  userId: string,
  rows: StoredConnectionRow[],
  want: BankReadRequest,
  range: BankWindow,
  deps: BankAdapterDeps,
  opts: BankReadOptions = {}
): Promise<BankRead> {
  // Checked before any token is decrypted or any call made.
  if (want.recurring && !want.accounts) {
    throw new Error("readBankData: recurring needs accounts");
  }

  const tokens: DecryptedToken[] = [];
  let decryptFailures = 0;
  let firstDecryptError: unknown = null;
  for (let i = 0; i < rows.length; i++) {
    try {
      tokens.push({ ok: true, token: deps.decrypt(rows[i].access_token, userId) });
    } catch (error: unknown) {
      if (decryptFailures === 0) firstDecryptError = error;
      decryptFailures += 1;
      tokens.push({ ok: false, error });
    }
  }
  if (decryptFailures > 0 && decryptFailures === rows.length) {
    throw firstDecryptError;
  }

  const reads = await Promise.all(
    rows.map((row, i) => {
      const t = tokens[i];
      return t.ok
        ? readConnection(i, row, t.token, want, range, deps.plaid, opts)
        : Promise.resolve(decryptFailedRead(i, row, decryptFailureReason(t.error), opts));
    })
  );

  const connections: BankConnectionStatus[] = [];
  const engineConnections: EngineConnection[] = [];
  const accounts: ReadAccount[] = [];
  const transactions: ReadTransaction[] = [];
  const streams: EngineRecurringStream[] = [];
  const incomeStreams: EngineRecurringStream[] = [];
  const seenAccounts = new Set<string>();
  // transaction id -> the account of the copy kept. A Map, so an id such as
  // "constructor" is not read as already seen.
  const keptTransactions = new Map<string, string>();
  const origin = originSuffix(opts);
  const institutionIds = rows.map((row) =>
    nonEmpty(row.institution_id) ? row.institution_id : null
  );

  const contract = applyEngineContract(
    reads.map((r) => ({
      engine: r.engine,
      accounts: r.accounts,
      streams: r.streams,
      incomeStreams: r.incomeStreams,
    }))
  );

  // In connection order, so which copy is kept never depends on which bank
  // answered first.
  for (let i = 0; i < reads.length; i++) {
    const r = reads[i];
    const c = contract.connections[i];
    connections.push(r.status);
    for (let j = 0; j < c.accounts.length; j++) {
      // Distinct Items normally yield distinct account ids; never emit one twice.
      if (seenAccounts.has(c.accounts[j].accountId)) continue;
      seenAccounts.add(c.accounts[j].accountId);
      accounts.push(c.accounts[j]);
    }
    // The first copy of a transaction id is kept. A later copy on the same
    // account is a duplicate; one on another account is invalid, since an id
    // names a single transaction.
    let duplicate = 0;
    let invalid = r.invalidTransactions;
    const kept: ReadTransaction[] = [];
    for (let j = 0; j < r.transactions.length; j++) {
      const t = r.transactions[j];
      const keptAccount = keptTransactions.get(t.transactionId);
      if (keptAccount === undefined) {
        keptTransactions.set(t.transactionId, t.accountId);
        kept.push(t);
        transactions.push(t);
      } else if (keptAccount === t.accountId) {
        duplicate += 1;
      } else {
        invalid += 1;
      }
    }
    engineConnections.push({
      ...c.engine,
      // Decided here for the engine: from the transactions kept, and none for
      // a connection of loans and investments only.
      earliestTransactionDate: hasNoCashOrCard(r.accounts) ? null : earliestDate(kept),
      invalidTransactions: { duplicate, invalid },
    });
    if (duplicate > 0 || invalid > 0) {
      // Counts only: no id, amount or account.
      console.log(`[bank-filter] idx=${i} invalid=${invalid} duplicate=${duplicate}${origin}`);
    }
    // One line per connection, zeros included, so how often each case
    // happens can be read from the log. Counts only.
    const n = contract.counts[i];
    console.log(
      `[bank-contract] idx=${i} invalid_txn=${invalid} duplicate_txn=${duplicate} ` +
        `balance_as_of_nulled=${n.balanceAsOfNulled} amounts_nulled=${n.amountsNulled} ` +
        `stream_dates_nulled=${n.streamDatesNulled} last_update_nulled=${n.lastUpdateNulled} ` +
        `identical_streams_dropped=${n.identicalStreamsDropped} recurring_failed=${n.recurringFailed}` +
        origin
    );
    // Only for a read the engine is given: the other callers do not hand over
    // the institution id, and a line would call it blank. Counts only.
    if (want.accounts && want.transactions) {
      console.log(
        `[bank-fields] idx=${i} accounts=${c.accounts.length} ` +
          `institution_id_blank=${institutionIds[i] === null ? 1 : 0} ` +
          `mask_blank=${c.accounts.filter((a) => !nonEmpty(a.mask)).length}${origin}`
      );
    }
    for (let j = 0; j < c.streams.length; j++) streams.push(c.streams[j]);
    for (let j = 0; j < c.incomeStreams.length; j++) incomeStreams.push(c.incomeStreams[j]);
  }

  return {
    connections,
    engineConnections,
    institutionIds,
    accounts,
    transactions,
    streams,
    incomeStreams,
  };
}

// ---- engine input and display -------------------------------------------------

/**
 * The read's connections as the finance summary sends them, in the same
 * order: each status, and its cause when it has one, with the last update the
 * engine was given for that connection. A connection that was not read carries
 * null.
 *
 * The status at position i and the engine connection keyed
 * connectionKeyOf(i) come from the same stored row (readBankData builds both
 * from that row's read). The engine connection is found by that key, never by
 * its own position, and a status with no engine connection of its key, or a
 * read whose two lists differ in length, carries null: a value is never taken
 * from another connection. Such a read is logged once, with counts only.
 */
export function summaryConnections(read: BankRead): SummaryConnection[] {
  const byKey = new Map<string, EngineConnection>();
  for (let i = 0; i < read.engineConnections.length; i++) {
    byKey.set(read.engineConnections[i].connectionKey, read.engineConnections[i]);
  }
  const sameLength = read.connections.length === read.engineConnections.length;
  let unpaired = 0;
  const out = read.connections.map((status, i): SummaryConnection => {
    const engine = sameLength ? byKey.get(connectionKeyOf(i)) : undefined;
    if (engine === undefined) unpaired += 1;
    return {
      itemId: status.itemId,
      institutionName: status.institutionName,
      status: status.status,
      ...(status.cause === undefined ? {} : { cause: status.cause }),
      lastSuccessfulUpdate:
        status.status === "ok" && engine !== undefined ? engine.lastSuccessfulUpdate : null,
    };
  });
  if (unpaired > 0) {
    console.error(
      `[finance-summary] last_update_unpaired=${unpaired} connections=${read.connections.length} ` +
        `engine_connections=${read.engineConnections.length}`
    );
  }
  return out;
}

export function toDisplayAccount(a: ReadAccount): DisplayAccount {
  return {
    accountId: a.accountId,
    itemId: a.itemId,
    institutionName: a.institutionName,
    name: a.name,
    officialName: a.officialName,
    mask: a.mask,
    type: a.type,
    subtype: a.subtype,
    currentCents: a.currentCents,
    availableCents: a.availableCents,
    limitCents: a.limitCents,
    currency: a.currency,
  };
}

/** A transaction as the screens receive it: no field only the engine reads. */
export function toDisplayTransaction(t: ReadTransaction): DisplayTransaction {
  return {
    transactionId: t.transactionId,
    accountId: t.accountId,
    amountCents: t.amountCents,
    currency: t.currency,
    date: t.date,
    pending: t.pending,
    name: t.name,
    merchantName: t.merchantName,
    logoUrl: t.logoUrl,
    category: t.category,
    pfcPrimary: t.pfcPrimary,
    pfcDetailed: t.pfcDetailed,
  };
}

/**
 * The read's transactions dated inside `window` (inclusive), as the screens
 * receive them, in the order they were read. `read.transactions` already
 * holds only the transactions the engine is given (usable, one copy per
 * transaction id), so the list and the figures leave out the same ones and
 * no two rows share an account and transaction id. The date check below is
 * kept as a guard.
 */
export function displayTransactions(read: BankRead, window: BankWindow): DisplayTransaction[] {
  const out: DisplayTransaction[] = [];
  for (let i = 0; i < read.transactions.length; i++) {
    const t = read.transactions[i];
    if (!isIsoDate(t.date)) continue;
    if (t.date < window.start || t.date > window.end) continue;
    out.push(toDisplayTransaction(t));
  }
  return out;
}

/**
 * The instant to give the engine as its `now`, called once the banks have been
 * read. The engine takes a bank's last update later than `now` as one of
 * unknown age and holds figures back, so a `now` from before the read would
 * lose them whenever a bank updated during it.
 *
 * `clock` is the request's clock and `clockReadAtMs` when it was read, by this
 * server's own time; the answer is `clock` moved on by the time passed since.
 * It decides no date: `today` stays the one the request took from `clock`,
 * also when midnight passed during the read.
 */
export function engineNowIso(clock: Date, clockReadAtMs: number = clock.getTime()): string {
  return new Date(clock.getTime() + (Date.now() - clockReadAtMs)).toISOString();
}

/**
 * The request-wide dates an engine input is built from, all from one `today`,
 * and the zone it was taken in (TodayBasis), which the instants of the input
 * are written in.
 */
export type EngineInputDates = {
  /** Taken after the bank read (engineNowIso); its date can be later than `today`. */
  nowIso: string;
  today: string;
  /** The window the transactions were read over. */
  readWindow: BankWindow;
  /** The cash-flow period, inside readWindow. */
  period: BankWindow;
} & TodayBasis;

/**
 * Writes each instant of the engine input in the zone `today` was taken in
 * (instantInZone), so the date the engine reads from an instant is on the
 * same calendar as `today`. With today taken in UTC the instants are given as
 * the bank wrote them. A value that cannot be written in the zone is given as
 * null, and the number of them is logged as one line with no value in it.
 */
function engineInstantWriter(dates: EngineInputDates): {
  write: (value: string | null) => string | null;
  finish: () => void;
} {
  if (dates.dateBasis !== "user_time_zone" || typeof dates.timeZone !== "string") {
    return { write: (value) => value, finish: () => {} };
  }
  let clock: ZoneClock | null;
  try {
    clock = zoneClock(dates.timeZone);
  } catch {
    clock = null;
  }
  let nulled = 0;
  return {
    write: (value) => {
      if (value === null) return null;
      const written = clock === null ? null : instantWithClock(value, clock);
      if (written === null) nulled += 1;
      return written;
    },
    finish: () => {
      if (nulled > 0) console.warn(`[finance-engine] instant_rewrite_nulled=${nulled}`);
    },
  };
}

// ---- the cash-flow engine package ---------------------------------------------

/** The input schema this adapter writes. The package refuses any other. */
export const ENGINE_INPUT_SCHEMA_VERSION = 1;

/** A stored setting that cannot be handed to the engine as it is. */
export class EngineSettingUnusable extends Error {
  readonly code: string;
  constructor(code: string) {
    super("engine setting unusable: " + code);
    this.name = "EngineSettingUnusable";
    this.code = code;
  }
}

/** The calendar date of an instant on the calendar `today` was taken on, or null. */
function dateOnBasis(epochMs: number, basis: TodayBasis): string | null {
  let date: string;
  if (basis.dateBasis === "user_time_zone") {
    try {
      const p = zoneClock(basis.timeZone)(epochMs);
      date = `${p.year}-${p.month}-${p.day}`;
    } catch {
      return null;
    }
  } else {
    date = new Date(epochMs).toISOString().slice(0, 10);
  }
  return isIsoDate(date) ? date : null;
}

/**
 * The profile the engine is given for one request, from what the user stored.
 *
 * With nothing stored the profile carries no cushion key at all, so the
 * engine applies its own default: the engine refuses a key that is present
 * with no value. With a stored floor the profile names it as the user's, with
 * the calendar date it was last set as `asOf`. That date is taken on the same
 * calendar as the request's `today` (its time zone, or UTC), and a date later
 * than `today` is given as `today`, since the engine refuses a later one; the
 * database's clock and the request's clock are not the same clock.
 *
 * Throws EngineSettingUnusable when the stored floor is not a value the table
 * accepts or its timestamp cannot be read as a date. A caller treats that as
 * a failed read of the setting, never as "nothing stored".
 */
export function engineProfileOf(setting: EngineSetting, userToday: UserToday): UserProfile {
  if (setting.kind === "default") return {};
  if (!isFloorCents(setting.cushionFloorCents)) throw new EngineSettingUnusable("floor_value");
  const epochMs = typeof setting.updatedAt === "string" ? Date.parse(setting.updatedAt) : Number.NaN;
  if (!Number.isFinite(epochMs)) throw new EngineSettingUnusable("updated_at");
  const setOn = dateOnBasis(epochMs, userToday);
  if (setOn === null) throw new EngineSettingUnusable("updated_at");
  return {
    cushionFloorCents: {
      value: setting.cushionFloorCents,
      source: "user",
      asOf: setOn > userToday.today ? userToday.today : setOn,
    },
  };
}

/**
 * When every connection's recurring read answered with no streams, recurring
 * charges are shown as unknown, never as $0: Plaid needs history to detect a
 * stream, so an empty answer does not prove there are none. "hide" also keeps
 * the safe-to-spend figure off the screens in that case. The engine holds the
 * figure back itself when it is given no outflow stream; this is the app's
 * own decision, made from the read, and does not depend on the engine's.
 */
export const SAFE_TO_SPEND_WHEN_RECURRING_ALL_EMPTY: "hide" | "show" = "hide";

/** What toPackageInput adds beyond the cash-flow engine's own fields. */
export interface PackageInputOptions {
  /**
   * true: each transaction also carries `paymentChannel` (an
   * EnginePaymentChannel, or null when unknown). Only the deposit account
   * evaluator reads it. The engine counts every key of its input in the
   * answer's input hash, read or not, so in an input built without this
   * option no transaction carries the key at all, not even as null.
   */
  paymentChannel?: boolean;
}

/**
 * The read as the engine package takes it: the fields its contract names,
 * with each account's balanceAsOf and each connection's lastSuccessfulUpdate
 * written in the zone today was taken in (engineInstantWriter), plus what
 * `opts` asks for. The read itself is not changed.
 *
 * `institutionId` and `mask` are on every account though the installed engine
 * uses neither: it pairs copies of an account by `duplicateKey` alone. A blank
 * one is null. `pendingMoves` is always empty, since the app moves no money.
 */
export function toPackageInput(
  read: BankRead,
  dates: EngineInputDates,
  opts: PackageInputOptions = {}
): CfInput {
  const instants = engineInstantWriter(dates);
  const institutionIdOf = new Map<string, string | null>();
  (read.institutionIds ?? []).forEach((id, i) => institutionIdOf.set(connectionKeyOf(i), id));
  const stream = (s: EngineRecurringStream) => ({
    streamId: s.streamId,
    label: s.label,
    frequency: s.frequency,
    averageAmountCents: s.averageAmountCents,
    lastAmountCents: s.lastAmountCents,
    currency: s.currency,
    lastDate: s.lastDate,
    predictedNextDate: s.predictedNextDate,
    isActive: s.isActive,
    status: s.status,
    accountId: s.accountId,
    pfcPrimary: s.pfcPrimary,
    pfcDetailed: s.pfcDetailed,
    transactionIds: s.transactionIds.slice(),
  });
  const input: CfInput = {
    schemaVersion: ENGINE_INPUT_SCHEMA_VERSION,
    now: dates.nowIso,
    today: dates.today,
    dateBasis: dates.dateBasis,
    currency: "USD",
    readWindow: { start: dates.readWindow.start, end: dates.readWindow.end },
    period: { start: dates.period.start, end: dates.period.end },
    accounts: read.accounts.map((a) => ({
      accountId: a.accountId,
      type: a.type,
      subtype: a.subtype,
      currentCents: a.currentCents,
      availableCents: a.availableCents,
      limitCents: a.limitCents,
      currency: a.currency,
      balanceAsOf: instants.write(a.balanceAsOf),
      duplicateKey: a.duplicateKey,
      connectionKey: a.connectionKey,
      institutionId: institutionIdOf.get(a.connectionKey) ?? null,
      mask: nonEmpty(a.mask) ? a.mask : null,
    })),
    connections: read.engineConnections.map((c) => ({
      connectionKey: c.connectionKey,
      state: c.state,
      lastSuccessfulUpdate: instants.write(c.lastSuccessfulUpdate),
      recurringRead: c.recurringRead,
      transactionsTruncated: c.transactionsTruncated,
      earliestTransactionDate: c.earliestTransactionDate,
      ...(typeof c.historicalUpdateComplete === "boolean"
        ? { historicalUpdateComplete: c.historicalUpdateComplete }
        : {}),
      ...(c.invalidTransactions
        ? {
            invalidTransactions: {
              duplicate: c.invalidTransactions.duplicate,
              invalid: c.invalidTransactions.invalid,
            },
          }
        : {}),
    })),
    transactions: read.transactions.map((t) => ({
      transactionId: t.transactionId,
      accountId: t.accountId,
      amountCents: t.amountCents,
      currency: t.currency,
      date: t.date,
      pending: t.pending,
      pfcPrimary: t.pfcPrimary,
      pfcDetailed: t.pfcDetailed,
      legacyCategory: t.category.slice(),
      merchantEntityId: t.merchantEntityId,
      ...(opts.paymentChannel === true ? { paymentChannel: t.paymentChannel } : {}),
    })),
    recurring: {
      streams: read.streams.map(stream),
      incomeStreams: read.incomeStreams.map(stream),
    },
    pendingMoves: [],
  };
  instants.finish();
  return input;
}

/**
 * The codes the engine refuses an input with: the package's closed list of
 * EngineInputError codes, held here so that only a value of this list is
 * ever logged. EngineErrorCodesMatchPackage fails to compile when the package
 * adds or removes a code.
 */
export const ENGINE_INPUT_ERROR_CODES = [
  "invalid_shape",
  "invalid_date",
  "duplicate_id",
  "invalid_read_range",
  "invalid_profile",
  "output_out_of_range",
  "invalid_pending_moves",
  "invalid_transaction_counts",
  "invalid_own_transfer_ids",
  "invalid_advice",
  "invalid_card_statements",
] as const;

/**
 * The refusal code of a thrown engine error, safe to log: its `code` when that
 * is one of ENGINE_INPUT_ERROR_CODES, else "unknown". The code is read once,
 * and a code that cannot be read is "unknown". The message is never read.
 */
export function engineInputErrorCodeOf(error: unknown): string {
  if (error === null || typeof error !== "object") return "unknown";
  let code: unknown;
  try {
    code = (error as { code?: unknown }).code;
  } catch {
    return "unknown";
  }
  for (let i = 0; i < ENGINE_INPUT_ERROR_CODES.length; i++) {
    if (code === ENGINE_INPUT_ERROR_CODES[i]) return ENGINE_INPUT_ERROR_CODES[i];
  }
  return "unknown";
}

/** The engine refused the input this adapter built: an adapter bug. */
export class EngineContractBreach extends Error {
  readonly code: string;
  constructor(code: string) {
    super("engine input refused: " + code);
    this.name = "EngineContractBreach";
    this.code = code;
  }
}

/**
 * The engine's answer lacked a field ENGINE_SUMMARY_FIELDS lists, or had it
 * with the wrong type, whether or not a screen reads that field yet.
 */
export class EngineOutputUnexpected extends Error {
  constructor(what: string) {
    super("engine output unexpected: " + what);
    this.name = "EngineOutputUnexpected";
  }
}

type Holds<T extends true> = T;
/**
 * Compile-time only: every field ENGINE_SUMMARY_FIELDS lists, read by a screen
 * or not, is in the package's declared result, with a type the field list
 * accepts. A field the package renames or retypes fails here. The runtime check (pickFields) still
 * runs: the declaration is not a guarantee about what the code returns.
 */
export type EngineResultSatisfiesScreenFields = Holds<
  [CfResult] extends [FieldsOf<typeof ENGINE_SUMMARY_FIELDS>] ? true : false
>;

/**
 * Compile-time only: the parts of the engine's advice nextActionOf reads are
 * in the package's declared result, and every kind and reason it declares is
 * one the screens have a field value for. A kind or reason the package adds
 * fails here.
 */
export type EngineAdviceSatisfiesNextAction = Holds<
  [CfResult["advice"]] extends [
    {
      pick: string | null;
      reason: ScreenNextAction["reason"];
      candidates: {
        id: string;
        kind: (typeof NEXT_ACTION_KINDS)[number];
        amountCents: number | null;
        suppressed: string | null;
      }[];
    },
  ]
    ? true
    : false
>;

/**
 * Compile-time only: the package's declared result is not `any`. Every check
 * above holds trivially against `any`, so a result type that degrades to it
 * (a broken declaration file, say) would pass them all; it fails here.
 */
export type EngineResultIsNotAny = Holds<IsAny<CfResult> extends true ? false : true>;

/**
 * True when A and B are the same union, both ways. False when either side is
 * `any`: `any` is assignable both ways to every type, so without that case a
 * package type that degrades to `any` would pass every check built on this.
 */
type SameUnion<A, B> =
  IsAny<A> extends true
    ? false
    : IsAny<B> extends true
      ? false
      : [A] extends [B]
        ? [B] extends [A]
          ? true
          : false
        : false;

/** Compile-time only: SameUnion refuses `any` on either side and accepts equal unions. */
export type SameUnionRefusesAny = Holds<
  [SameUnion<"a", any>, SameUnion<any, "a">, SameUnion<any, any>, SameUnion<"a", "a">] extends [
    false,
    false,
    false,
    true,
  ]
    ? true
    : false
>;

/**
 * Compile-time only: the codes ENGINE_INPUT_ERROR_CODES lists are exactly the
 * package's EngineInputErrorCode, both ways. A code the package adds or
 * removes fails here, and so does either side being `any`.
 */
export type EngineErrorCodesMatchPackage = Holds<
  SameUnion<(typeof ENGINE_INPUT_ERROR_CODES)[number], EngineInputErrorCode>
>;

/**
 * Compile-time only: no part of the result fields the insights are read from
 * is `any`, at any depth. The insights are read from the answer as unknown
 * and checked at run time either way; this keeps the declared shapes they are
 * written against meaningful.
 */
export type EngineInsightSourcesHaveNoAny = Holds<
  NoAnyDeep<
    Pick<
      CfResult,
      | "spendingMonthly"
      | "monthlyFinances"
      | "incomeMonthlyRegular"
      | "incomeIrregular"
      | "emergencyFund"
      | "adviceInputs"
      | "cashFlow"
    >
  >
>;

/**
 * The one place the engine is called. Its answer is unknown until checked.
 * The profile is the caller's: there is no default here, so a run never falls
 * back to the engine's defaults without the caller having said so.
 */
function callEngine(input: CfInput, profile: UserProfile): unknown {
  try {
    const answer: unknown = analyzeCashFlow(input, profile);
    return answer;
  } catch (error: unknown) {
    if (error instanceof EngineInputError) {
      throw new EngineContractBreach(engineInputErrorCodeOf(error));
    }
    throw error;
  }
}

/**
 * Account ids the engine left out as copies of an account reached through
 * another connection (its "duplicate_account_collapsed" issues), or null when
 * the answer's dataIssues cannot be read.
 */
export function collapsedAccountIds(answer: unknown): Set<string> | null {
  if (answer === null || typeof answer !== "object") return null;
  const issues = (answer as Record<string, unknown>).dataIssues;
  if (!Array.isArray(issues)) return null;
  const ids = new Set<string>();
  for (let i = 0; i < issues.length; i++) {
    const issue: unknown = issues[i];
    if (issue === null || typeof issue !== "object") return null;
    const record = issue as Record<string, unknown>;
    if (typeof record.reason !== "string") return null;
    if (record.reason !== "duplicate_account_collapsed") continue;
    if (typeof record.accountKey !== "string") return null;
    ids.add(record.accountKey);
  }
  return ids;
}

/**
 * The engine's cash total (its cashBalance indicator), or null when the
 * indicator is unavailable or cannot be read. Only the total is read: the
 * indicator's per-account entries stay on the server.
 */
export function cashBalanceCentsOf(answer: unknown): number | null {
  if (answer === null || typeof answer !== "object") return null;
  const indicator = (answer as Record<string, unknown>).cashBalance;
  if (indicator === null || typeof indicator !== "object") return null;
  const record = indicator as Record<string, unknown>;
  if (record.status !== "available") return null;
  const value = record.value;
  if (value === null || typeof value !== "object") return null;
  const cents = (value as Record<string, unknown>).cents;
  return typeof cents === "number" && isCents(cents) ? cents : null;
}

/**
 * The next step the engine picked, from its answer's `advice`: the reason,
 * and the picked candidate's kind and amount. Nothing else about the
 * candidates is read, and their ids, which can carry an account id, stay on
 * the server.
 *
 * null when that cannot be read as one consistent pick:
 *   - the advice is not an object, or its reason is not a known one;
 *   - nothing is picked under a reason that says something was;
 *   - the picked id names no candidate, or more than one;
 *   - the picked candidate's kind is not a known one, its amount is neither
 *     null nor a safe integer of cents, or it is marked as held back.
 */
export function nextActionOf(answer: unknown): ScreenNextAction | null {
  if (answer === null || typeof answer !== "object") return null;
  const advice = (answer as Record<string, unknown>).advice;
  if (advice === null || typeof advice !== "object") return null;
  const record = advice as Record<string, unknown>;
  const reason = oneOf(record.reason, SUMMARY_NEXT_ACTION_FIELDS.reason.oneOf);
  if (reason === null) return null;
  if (record.pick === null) {
    return reason === "nothing_to_do" || reason === "data_incomplete"
      ? { reason, pick: null }
      : null;
  }
  if (typeof record.pick !== "string" || !Array.isArray(record.candidates)) return null;
  let picked: Record<string, unknown> | null = null;
  for (let i = 0; i < record.candidates.length; i++) {
    const candidate: unknown = record.candidates[i];
    if (candidate === null || typeof candidate !== "object") return null;
    if ((candidate as Record<string, unknown>).id !== record.pick) continue;
    if (picked !== null) return null;
    picked = candidate as Record<string, unknown>;
  }
  if (picked === null) return null;
  const kind = oneOf(picked.kind, NEXT_ACTION_KINDS);
  if (kind === null) return null;
  if (picked.suppressed !== null) return null;
  const amountCents = picked.amountCents;
  if (!(amountCents === null || isCents(amountCents))) return null;
  return { reason, pick: { kind, amountCents } };
}

// ---- insights -----------------------------------------------------------------

/**
 * Every reason the engine can give for leaving a value out: the reason codes
 * the package declares, the reason its card interest entries carry, and
 * "no_income", which the engine gives for its monthly averages. A package
 * may declare one of the last two among its reason codes or not; the union
 * is the same either way.
 */
type EngineReason = ReasonCode | NonNullable<CardInterest["reason"]> | "no_income";

/**
 * The engine's reasons for leaving a value out, folded into the app's three
 * (InsightMissing). Keyed by every EngineReason, so a reason the package
 * adds or drops fails to compile here. Reasons the insights never meet are
 * folded into data_problem like any other. Read through foldEngineReason
 * only; the insights fold history_incomplete by its cause first
 * (reasonFoldFor).
 */
export const ENGINE_REASON_FOLD: Readonly<Record<EngineReason, InsightMissing>> = {
  insufficient_history: "not_enough_history",
  card_interest_history_short: "not_enough_history",
  history_incomplete: "data_problem",
  income_streams_unavailable: "data_problem",
  income_amount_unknown: "data_problem",
  null_balance: "data_problem",
  non_usd_account: "data_problem",
  no_regular_income_stream: "not_applicable",
  no_income: "not_applicable",
  no_essential_spending: "not_applicable",
  no_savings_account: "not_applicable",
  // Not read: the target is not part of the insights.
  no_target: "data_problem",
  connection_not_ok: "data_problem",
  duplicate_account_collapsed: "data_problem",
  insufficient_buffer_windows: "data_problem",
  invalid_transactions: "data_problem",
  no_cash_account: "data_problem",
  no_income_cycle: "data_problem",
  non_usd_present: "data_problem",
  non_usd_transaction: "data_problem",
  read_window_under_13_months: "data_problem",
  recurring_amount_unknown: "data_problem",
  recurring_empty_unknown: "data_problem",
  recurring_frequency_unknown: "data_problem",
  recurring_unavailable: "data_problem",
  stale_balance: "data_problem",
  transaction_outside_read_window: "data_problem",
  transactions_truncated: "data_problem",
  unclassified_category: "data_problem",
  unknown_account_transaction: "data_problem",
  unknown_connection: "data_problem",
};

/** An engine reason is written to the log only in this shape. */
const LOGGED_REASON = /^[a-z_]{1,64}$/;

/**
 * The app's reason for an engine reason. Anything the table does not hold as
 * its own key (an unknown string, a key every object inherits such as
 * "constructor", or a value that is not a string) is data_problem, and is
 * logged as one fixed line, `[finance-engine] reason=<code> unfolded`, where
 * <code> is the reason when it is 1 to 64 lowercase letters or underscores,
 * and `other` when it is anything else. The engine's reason is never passed
 * on, and a reason the table holds is not logged.
 */
export function foldEngineReason(reason: unknown): InsightMissing {
  if (typeof reason === "string" && Object.prototype.hasOwnProperty.call(ENGINE_REASON_FOLD, reason)) {
    return ENGINE_REASON_FOLD[reason as EngineReason];
  }
  const code = typeof reason === "string" && LOGGED_REASON.test(reason) ? reason : "other";
  console.warn(`[finance-engine] reason=${code} unfolded`);
  return "data_problem";
}

/**
 * Whether the engine calls the history incomplete only because a bank is still
 * sending its past transactions. The engine's own test for a complete
 * connection, less that one cause, must hold for every connection: read, no
 * transactions cut off or unusable, and either its history said to be complete
 * or still coming, or a transaction received, or no cash or card account that
 * would have some. `collapsed` holds the accounts the engine left out as
 * copies, which it does not count there either; null when they could not be
 * read, and then the answer is no.
 */
export function historyStillImporting(read: BankRead, collapsed: Set<string> | null): boolean {
  if (collapsed === null) return false;
  const connections = read.engineConnections;
  return (
    connections.some((c) => c.historicalUpdateComplete === false) &&
    connections.every(
      (c) =>
        c.state === "ok" &&
        !c.transactionsTruncated &&
        (c.invalidTransactions?.invalid ?? 0) < 1 &&
        (typeof c.historicalUpdateComplete === "boolean" ||
          c.earliestTransactionDate !== null ||
          !read.accounts.some(
            (a) =>
              a.connectionKey === c.connectionKey &&
              !collapsed.has(a.accountId) &&
              (a.type === "depository" || a.type === "credit")
          ))
    )
  );
}

type ReasonFold = (reason: unknown) => InsightMissing;

/**
 * foldEngineReason for one read: an incomplete history is not enough history
 * yet when a bank is only still sending it (historyStillImporting), and a data
 * problem otherwise.
 */
function reasonFoldFor(read: BankRead, collapsed: Set<string> | null): ReasonFold {
  const importing = historyStillImporting(read, collapsed);
  return (reason) =>
    importing && reason === "history_incomplete" ? "not_enough_history" : foldEngineReason(reason);
}

/**
 * Whether the engine would count a deposit stream as income, by the same
 * rule it applies to regular income: the stream is left out only when both
 * of its categories are given and the detailed one sits under a primary
 * category other than INCOME in the engine's own category table (read
 * through the package's pfcPrimaryOf), or when it names an account the
 * engine kept whose type is not depository. A detailed category the table
 * does not hold, or an account the engine was not given, does not leave it
 * out. `keptAccountTypes` is the read's accounts less those the engine left
 * out as copies.
 */
export function isIncomeLikeStream(
  stream: EngineRecurringStream,
  keptAccountTypes: ReadonlyMap<string, EngineAccount["type"]>
): boolean {
  if (stream.pfcPrimary !== null && stream.pfcDetailed !== null) {
    const primary = pfcPrimaryOf(stream.pfcDetailed);
    if (primary !== null && primary !== "INCOME") return false;
  }
  const type = stream.accountId === null ? undefined : keptAccountTypes.get(stream.accountId);
  return !(type !== undefined && type !== "depository");
}

/** What reading one section of the engine's answer gave. */
type SectionRead<T> = { ok: true; section: InsightSection<T> } | { ok: false };

function present<T>(value: T): SectionRead<T> {
  return { ok: true, section: { value, missing: null } };
}

function absent<T>(missing: InsightMissing): SectionRead<T> {
  return { ok: true, section: { value: null, missing } };
}

const UNREADABLE: { ok: false } = { ok: false };

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function centsOf(value: unknown): number | null {
  return isCents(value) ? (value as number) : null;
}

function monthsOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return null;
    out.push(value[i]);
  }
  return out;
}

/**
 * One of the engine's indicators: its value when available, its folded
 * reason when not, or unreadable when it is neither.
 */
function indicator<T>(
  raw: unknown,
  read: (value: unknown) => T | null,
  fold: ReasonFold
): SectionRead<T> {
  const record = recordOf(raw);
  if (record === null) return UNREADABLE;
  if (record.status === "unavailable") return absent(fold(record.reason));
  if (record.status !== "available") return UNREADABLE;
  const value = read(record.value);
  return value === null ? UNREADABLE : present(value);
}

function monthRowsOf(value: unknown): InsightMonthRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: InsightMonthRow[] = [];
  for (let i = 0; i < value.length; i++) {
    const r = recordOf(value[i]);
    if (r === null || typeof r.month !== "string") return null;
    const essentialCents = centsOf(r.essential);
    const lumpyCents = centsOf(r.lumpy);
    const discretionaryCents = centsOf(r.discretionary);
    const debtPaymentsCents = centsOf(r.debtPayments);
    if (
      essentialCents === null ||
      lumpyCents === null ||
      discretionaryCents === null ||
      debtPaymentsCents === null
    ) {
      return null;
    }
    rows.push({ month: r.month, essentialCents, lumpyCents, discretionaryCents, debtPaymentsCents });
  }
  return rows;
}

function averageOf(value: unknown): InsightAverage | null {
  const r = recordOf(value);
  if (r === null) return null;
  const incomeCents = centsOf(r.incomeCents);
  const spendingCents = centsOf(r.spendingCents);
  const surplusCents = centsOf(r.surplusCents);
  const savingsRateBp = centsOf(r.savingsRateBp);
  const housingRatioBp = centsOf(r.housingRatioBp);
  const debtPaymentRatioBp = centsOf(r.debtPaymentRatioBp);
  const months = monthsOf(r.months);
  if (
    incomeCents === null ||
    spendingCents === null ||
    surplusCents === null ||
    savingsRateBp === null ||
    housingRatioBp === null ||
    debtPaymentRatioBp === null ||
    months === null
  ) {
    return null;
  }
  if (!(r.fixedCostRatioBp === null || isCents(r.fixedCostRatioBp))) return null;
  return {
    incomeCents,
    spendingCents,
    surplusCents,
    savingsRateBp,
    housingRatioBp,
    debtPaymentRatioBp,
    fixedCostRatioBp: r.fixedCostRatioBp as number | null,
    months,
  };
}

function regularIncomeOf(value: unknown): { monthlyCents: number } | null {
  const monthlyCents = centsOf(value);
  return monthlyCents === null ? null : { monthlyCents };
}

function irregularIncomeOf(value: unknown): InsightIrregularIncome | null {
  const r = recordOf(value);
  if (r === null) return null;
  const lowCents = centsOf(r.p25);
  const midCents = centsOf(r.median);
  const highCents = centsOf(r.p75);
  const months = monthsOf(r.months);
  if (lowCents === null || midCents === null || highCents === null || months === null) return null;
  return { lowCents, midCents, highCents, months };
}

/** Reasons the engine gives for a savings balance it could not express in months. */
const MONTHS_COVERED_REASONS: ReadonlyArray<string> = [
  "history_incomplete",
  "insufficient_history",
  "no_essential_spending",
];

/** The engine's reason for finding no savings account among the accounts it was given. */
const NO_SAVINGS_ACCOUNT = "no_savings_account";

/**
 * The emergency fund. With no savings account among the banks read it is not
 * applicable rather than a balance of 0; insightsOf makes it a data problem
 * when a bank was not read. When the balance is known but the months it
 * covers are not, the reason is read from the indicator's own issues.
 */
function emergencyFundOf(raw: unknown, fold: ReasonFold): SectionRead<InsightEmergencyFund> {
  const record = recordOf(raw);
  if (record === null) return UNREADABLE;
  if (record.status === "unavailable") return absent(fold(record.reason));
  if (record.status !== "available") return UNREADABLE;
  const issues = record.dataIssues;
  if (!Array.isArray(issues)) return UNREADABLE;
  const reasons: string[] = [];
  for (let i = 0; i < issues.length; i++) {
    const issue = recordOf(issues[i]);
    if (issue === null || typeof issue.reason !== "string") return UNREADABLE;
    reasons.push(issue.reason);
  }
  if (reasons.indexOf(NO_SAVINGS_ACCOUNT) >= 0) return absent("not_applicable");
  const value = recordOf(record.value);
  if (value === null) return UNREADABLE;
  const currentCents = centsOf(value.currentCents);
  if (currentCents === null) return UNREADABLE;
  if (value.monthsTimes100 !== null) {
    const monthsCoveredTimes100 = centsOf(value.monthsTimes100);
    if (monthsCoveredTimes100 === null) return UNREADABLE;
    return present({ currentCents, monthsCoveredTimes100, monthsMissing: null });
  }
  let monthsMissing: InsightMissing = "data_problem";
  for (let i = 0; i < reasons.length; i++) {
    if (MONTHS_COVERED_REASONS.indexOf(reasons[i]) >= 0) {
      monthsMissing = fold(reasons[i]);
      break;
    }
  }
  return present({ currentCents, monthsCoveredTimes100: null, monthsMissing });
}

/**
 * The interest on each card the engine was given. With no card at all it is
 * not applicable, rather than an empty list; insightsOf makes it a data
 * problem when a bank was not read, since a card may sit on that bank.
 */
function cardInterestOf(raw: unknown, fold: ReasonFold): SectionRead<InsightCardInterest[]> {
  const inputs = recordOf(raw);
  if (inputs === null || !Array.isArray(inputs.cardInterest)) return UNREADABLE;
  if (inputs.cardInterest.length === 0) return absent("not_applicable");
  const cards: InsightCardInterest[] = [];
  for (let i = 0; i < inputs.cardInterest.length; i++) {
    const c = recordOf(inputs.cardInterest[i]);
    if (c === null || typeof c.accountId !== "string") return UNREADABLE;
    const months = monthsOf(c.months);
    if (months === null) return UNREADABLE;
    if (c.interestCents === null) {
      cards.push({ accountId: c.accountId, interestCents: null, missing: fold(c.reason), months });
      continue;
    }
    const interestCents = centsOf(c.interestCents);
    if (interestCents === null) return UNREADABLE;
    cards.push({ accountId: c.accountId, interestCents, missing: null, months });
  }
  return present(cards);
}

/** The deposit's amount as the engine reads it: average, else last, in US dollars only. */
function depositAmountCents(s: EngineRecurringStream): number | null {
  if (s.currency !== ENGINE_CURRENCY) return null;
  if (s.averageAmountCents !== null) return Math.abs(s.averageAmountCents);
  if (s.lastAmountCents !== null) return Math.abs(s.lastAmountCents);
  return null;
}

/**
 * The read's recurring deposits the engine counts toward regular income:
 * those not on an account the engine left out as a copy that are mature,
 * active, of a known frequency, and counted as income by the engine's rule
 * (isIncomeLikeStream). Data problem when any connection's recurring read was
 * not answered; not applicable when none is left. No stream or account id is
 * sent.
 */
function recurringDepositsOf(
  read: BankRead,
  collapsed: Set<string> | null
): SectionRead<InsightRecurringDeposit[]> {
  if (collapsed === null) return UNREADABLE;
  if (!read.engineConnections.every(recurringWasAnswered)) return absent("data_problem");
  const keptAccountTypes = new Map<string, EngineAccount["type"]>();
  for (let i = 0; i < read.accounts.length; i++) {
    const a = read.accounts[i];
    if (!collapsed.has(a.accountId)) keptAccountTypes.set(a.accountId, a.type);
  }
  const deposits: InsightRecurringDeposit[] = [];
  for (let i = 0; i < read.incomeStreams.length; i++) {
    const s = read.incomeStreams[i];
    if (s.accountId !== null && collapsed.has(s.accountId)) continue;
    if (s.status !== "MATURE" || !s.isActive || s.frequency === "UNKNOWN") continue;
    if (!isIncomeLikeStream(s, keptAccountTypes)) continue;
    deposits.push({
      name: s.label === UNNAMED_STREAM_LABEL ? null : s.label,
      frequency: s.frequency,
      amountCents: depositAmountCents(s),
    });
  }
  return deposits.length === 0 ? absent("not_applicable") : present(deposits);
}

function countCentsOf(value: unknown): { count: number; cents: number } | null {
  const r = recordOf(value);
  if (r === null) return null;
  const count = centsOf(r.count);
  const cents = centsOf(r.cents);
  return count === null || cents === null ? null : { count, cents };
}

/** What the display window's cash flow leaves out, from the engine's own counts. */
function leftOutOf(raw: unknown): SectionRead<InsightLeftOut> {
  const flow = recordOf(raw);
  if (flow === null) return UNREADABLE;
  const excluded = recordOf(flow.excluded);
  if (excluded === null) return UNREADABLE;
  const transfers = countCentsOf(excluded.betweenAccounts);
  const cardPayments = countCentsOf(excluded.cardPayments);
  const refundsCents = centsOf(flow.refundsCents);
  if (transfers === null || cardPayments === null || refundsCents === null) return UNREADABLE;
  return present({ transfers, cardPayments, refundsCents });
}

/**
 * The insights of one engine answer over `read`, read from the answer as
 * unknown. A section that cannot be read is sent as a data problem and logged
 * as one fixed line naming the section, with no value, reason or id in it;
 * the other sections, and the figures, are not affected. When a connection
 * of the read was not read (everyConnectionRead, the test the summary's cash
 * total is held back on), every section is sent as a data problem, value or
 * reason alike: that connection adds nothing to the engine's input, so a
 * value would be that of the remaining banks only, and a reason such as no
 * savings account may not hold for the bank not read. null only when the
 * whole does not fit its field list, logged as the fixed line
 * `[finance-engine] insights=unreadable cause=shape`.
 */
export function insightsOf(answer: unknown, read: BankRead): RouteInsights | null {
  const root = recordOf(answer) ?? {};
  const everyRead = everyConnectionRead(read.connections);
  const collapsed = collapsedAccountIds(answer);
  const fold = reasonFoldFor(read, collapsed);
  const sectionOf = <T>(name: string, got: SectionRead<T>): InsightSection<T> => {
    if (!got.ok) {
      console.warn(`[finance-engine] insight=${name} unreadable`);
      return { value: null, missing: "data_problem" };
    }
    return everyRead ? got.section : { value: null, missing: "data_problem" };
  };
  const insights: RouteInsights = {
    monthlyFlow: {
      months: sectionOf("monthlyFlow.months", indicator(root.spendingMonthly, monthRowsOf, fold)),
      average: sectionOf("monthlyFlow.average", indicator(root.monthlyFinances, averageOf, fold)),
      regularIncome: sectionOf(
        "monthlyFlow.regularIncome",
        indicator(root.incomeMonthlyRegular, regularIncomeOf, fold)
      ),
      irregularIncome: sectionOf(
        "monthlyFlow.irregularIncome",
        indicator(root.incomeIrregular, irregularIncomeOf, fold)
      ),
    },
    emergencyFund: sectionOf("emergencyFund", emergencyFundOf(root.emergencyFund, fold)),
    cardInterest: sectionOf("cardInterest", cardInterestOf(root.adviceInputs, fold)),
    recurringDeposits: sectionOf("recurringDeposits", recurringDepositsOf(read, collapsed)),
    leftOut: sectionOf("leftOut", leftOutOf(root.cashFlow)),
  };
  // Picked once more, as a whole, so nothing beyond the listed fields is sent.
  const checked = pickFields(SUMMARY_INSIGHTS_FIELDS, insights);
  if (!checked.ok) {
    console.warn("[finance-engine] insights=unreadable cause=shape");
    return null;
  }
  return checked.value as RouteInsights;
}

/**
 * The engine's reason for holding safe-to-spend back when it was given no
 * outflow stream at all.
 */
export const RECURRING_EMPTY_REASON = "recurring_empty_unknown";

/** Characters a held-back reason may carry into the log; anything else is removed. */
const HIDDEN_REASON_STRIP = /[^a-z0-9_]/g;
const HIDDEN_REASON_MAX_LENGTH = 64;

function hiddenReasonCode(reason: unknown): string {
  if (typeof reason !== "string") return "other";
  const code = reason.replace(HIDDEN_REASON_STRIP, "").slice(0, HIDDEN_REASON_MAX_LENGTH);
  return code === "" ? "other" : code;
}

/**
 * The log line for a safe-to-spend figure held back from the screens, or null
 * when it is not held back. The first that applies names the reason:
 *   - the engine did not compute the figure: the engine's reason, with every
 *     character outside [a-z0-9_] removed and cut to 64 characters ("other"
 *     when it is not a string or nothing is left);
 *   - the engine computed it but says it may not be shown: engine_not_showable;
 *   - the app holds it back itself (`appHidden`): app_recurring_all_empty.
 * A bank that was not read is not a reason here: the screens say so from the
 * connection statuses. No amount, id or other value of the user is written.
 */
export function safeToSpendHiddenLogLine(
  safeToSpend: { status: unknown; reason: unknown },
  engineShowable: boolean,
  appHidden: boolean
): string | null {
  let code: string;
  if (safeToSpend.status !== "computed") code = hiddenReasonCode(safeToSpend.reason);
  else if (!engineShowable) code = "engine_not_showable";
  else if (appHidden) code = "app_recurring_all_empty";
  else return null;
  return `[finance-engine] safe_to_spend=hidden reason=${code}`;
}

/** Every connection answered its recurring read, and none returned a stream. */
export function recurringAllEmpty(connections: EngineConnection[]): boolean {
  return connections.length > 0 && connections.every((c) => c.recurringRead === "empty");
}

/**
 * Every connection of the read was read. The same test the screens use to
 * name the banks their figures leave out (banksNotRead), so a total or an
 * insight passed on under it is never one the screens also call incomplete.
 */
export function everyConnectionRead(connections: BankConnectionStatus[]): boolean {
  return banksNotRead(connections).length === 0;
}

/**
 * Runs the engine package over a read and returns the summary the screens
 * receive: the fields SCREEN_SUMMARY_FIELDS lists (some of which no screen
 * reads yet), picked from the engine's answer, with three decisions of the
 * app's own on top:
 *   - recurring charges are unknown (null, no items) when every connection's
 *     recurring read was empty, and safe-to-spend follows
 *     SAFE_TO_SPEND_WHEN_RECURRING_ALL_EMPTY;
 *   - credit utilization is the app's, over the read's accounts less those
 *     the engine left out as copies;
 *   - the engine's cash total is passed on only when the engine held
 *     safe-to-spend back for RECURRING_EMPTY_REASON, the one case where the
 *     screens show cash without a safe-to-spend figure, and every connection
 *     of the read was read (everyConnectionRead); otherwise it is null. A
 *     connection that was not read adds nothing to the engine's input, so
 *     the total would be the cash of the remaining banks only. The engine's
 *     reason alone does not rule that out: it follows the recurring reads it
 *     is given, not whether each connection was read.
 * The next step the engine picked (nextActionOf) is added beside them. One
 * that cannot be read is sent as null and logged as a fixed line with no
 * value in it; it never fails the figures.
 * `profile` is what the user chose for the engine (engineProfileOf); an empty
 * one runs the engine on its defaults.
 * Throws EngineContractBreach when the engine refuses the input or the
 * profile, and EngineOutputUnexpected when its answer lacks a field
 * ENGINE_SUMMARY_FIELDS lists.
 */
export function runCashFlowEngine(
  read: BankRead,
  dates: EngineInputDates,
  profile: UserProfile
): RouteSummary {
  return runCashFlowEngineWithInsights(read, dates, profile).summary;
}

/**
 * Runs the engine package once over a read and returns both the summary
 * (exactly as runCashFlowEngine returns it) and the insights of the same
 * answer (insightsOf). The insights never fail the summary: when building
 * them throws they are null, logged as the fixed line
 * `[finance-engine] insights=unreadable cause=threw error=<name>`
 * (loggedErrorName); no message, stack or value of the error is logged.
 * Throws as runCashFlowEngine does.
 */
export function runCashFlowEngineWithInsights(
  read: BankRead,
  dates: EngineInputDates,
  profile: UserProfile
): { summary: RouteSummary; insights: RouteInsights | null } {
  const run = runEngineOnce(read, dates, profile);
  return { summary: run.summary, insights: run.insights };
}

/** One engine run over a read: its answer, and the summary and insights read from it. */
function runEngineOnce(
  read: BankRead,
  dates: EngineInputDates,
  profile: UserProfile
): { answer: unknown; summary: RouteSummary; insights: RouteInsights | null } {
  const answer = callEngine(toPackageInput(read, dates), profile);
  const summary = summaryOf(answer, read);
  let insights: RouteInsights | null;
  try {
    insights = insightsOf(answer, read);
  } catch (error: unknown) {
    console.warn(`[finance-engine] insights=unreadable cause=threw error=${loggedErrorName(error)}`);
    insights = null;
  }
  return { answer, summary, insights };
}

/**
 * The nearest expected recurring charge: its date, what is due that day, and
 * how many charges that is. Read by the chat only; no screen receives it.
 */
export interface NextRecurringCharge {
  date: string;
  /** The charges due that day, added up; null when one of them has no known amount. */
  cents: number | null;
  count: number;
}

/**
 * The nearest expected recurring charge of one engine answer, read from the
 * answer as unknown. A charge counts only when the engine had an expected
 * date for it (not today's date used in its place) and that date has not
 * passed. The amount is what the charge takes each time, not its monthly
 * equivalent. Only dates, amounts and a count are read: never a charge's
 * label or id.
 *
 * null when there is no such charge, when the answer's recurring part cannot
 * be read, or when every connection's recurring read was empty, the case in
 * which the summary shows recurring charges as unknown.
 */
export function nextRecurringChargeOf(answer: unknown, read: BankRead): NextRecurringCharge | null {
  if (recurringAllEmpty(read.engineConnections)) return null;
  const recurring = recordOf(recordOf(answer)?.recurring);
  if (recurring === null || !Array.isArray(recurring.items)) return null;
  let next: NextRecurringCharge | null = null;
  for (let i = 0; i < recurring.items.length; i++) {
    const item = recordOf(recurring.items[i]);
    if (item === null) continue;
    if (item.nextDateAssumedToday !== false || item.pastDue !== false) continue;
    const date: unknown = item.nextDate;
    if (!isEngineDate(date)) continue;
    const cents = centsOf(item.basisCents);
    if (next === null || date < next.date) {
      next = { date, cents, count: 1 };
    } else if (date === next.date) {
      next = {
        date: next.date,
        cents: next.cents === null || cents === null ? null : next.cents + cents,
        count: next.count + 1,
      };
    }
  }
  if (next !== null && next.cents !== null && !isCents(next.cents)) {
    return { date: next.date, cents: null, count: next.count };
  }
  return next;
}

/**
 * One engine run for the chat: the summary and the insights exactly as
 * runCashFlowEngineWithInsights returns them, and the nearest expected
 * recurring charge of the same answer (nextRecurringChargeOf). A next charge
 * that cannot be read is null and never fails the rest. Throws as
 * runCashFlowEngine does.
 */
export function runCashFlowEngineForChat(
  read: BankRead,
  dates: EngineInputDates,
  profile: UserProfile
): {
  summary: RouteSummary;
  insights: RouteInsights | null;
  nextRecurring: NextRecurringCharge | null;
} {
  const run = runEngineOnce(read, dates, profile);
  let nextRecurring: NextRecurringCharge | null;
  try {
    nextRecurring = nextRecurringChargeOf(run.answer, read);
  } catch (error: unknown) {
    console.warn(
      `[finance-engine] next_recurring=unreadable cause=threw error=${loggedErrorName(error)}`
    );
    nextRecurring = null;
  }
  return { summary: run.summary, insights: run.insights, nextRecurring };
}

/** An error's name is written to the log only in this shape. */
const LOGGED_ERROR_NAME = /^[A-Za-z]{1,40}$/;

/**
 * The `name` of a thrown object when it is 1 to 40 ASCII letters, else
 * "other". Nothing else of the error is read, and a name that cannot be read
 * is "other".
 */
export function loggedErrorName(error: unknown): string {
  if (error === null || typeof error !== "object") return "other";
  let name: unknown;
  try {
    name = (error as { name?: unknown }).name;
  } catch {
    return "other";
  }
  return typeof name === "string" && LOGGED_ERROR_NAME.test(name) ? name : "other";
}

/** The summary of one engine answer over `read` (see runCashFlowEngine). */
function summaryOf(answer: unknown, read: BankRead): RouteSummary {
  const picked = pickFields(ENGINE_SUMMARY_FIELDS, answer);
  if (!picked.ok) throw new EngineOutputUnexpected("summary fields");
  const collapsed = collapsedAccountIds(answer);
  if (collapsed === null) throw new EngineOutputUnexpected("dataIssues");
  const engine = picked.value as FieldsOf<typeof ENGINE_SUMMARY_FIELDS>;

  const allEmpty = recurringAllEmpty(read.engineConnections);
  const creditAccounts: EngineAccount[] = [];
  for (let i = 0; i < read.accounts.length; i++) {
    const a = read.accounts[i];
    if (collapsed.has(a.accountId)) continue;
    creditAccounts.push({
      accountId: a.accountId,
      type: a.type,
      subtype: a.subtype,
      currentCents: a.currentCents,
      availableCents: a.availableCents,
      limitCents: a.limitCents,
      currency: a.currency,
      balanceAsOf: a.balanceAsOf,
      fetchedAt: a.fetchedAt,
      duplicateKey: a.duplicateKey,
      connectionKey: a.connectionKey,
    });
  }

  const appHidden = allEmpty && SAFE_TO_SPEND_WHEN_RECURRING_ALL_EMPTY === "hide";
  const hiddenLine = safeToSpendHiddenLogLine(
    engine.safeToSpend,
    engine.coverage.safeToSpendShowable,
    appHidden
  );

  const summary = {
    coverage: {
      safeToSpendShowable: engine.coverage.safeToSpendShowable && !appHidden,
    },
    cashFlow: engine.cashFlow,
    safeToSpend: engine.safeToSpend,
    recurring: allEmpty ? { totalMonthlyCents: null, items: [] } : engine.recurring,
    creditUtilization: creditUtilizationOf(creditAccounts, ENGINE_CURRENCY),
    cashBalanceCents:
      engine.safeToSpend.reason === RECURRING_EMPTY_REASON && everyConnectionRead(read.connections)
        ? cashBalanceCentsOf(answer)
        : null,
  };
  // Picked once more, as a whole, so the app's own parts carry nothing
  // SCREEN_SUMMARY_FIELDS does not list either. The list sends some fields no
  // screen reads yet.
  const checked = pickFields(SCREEN_SUMMARY_FIELDS, summary);
  if (!checked.ok) throw new EngineOutputUnexpected("screen summary");
  // Written only for a summary that is sent.
  if (hiddenLine !== null) console.info(hiddenLine);
  // Picked by its own list, so only the listed fields of it are sent.
  const next = pickFields({ orNull: SUMMARY_NEXT_ACTION_FIELDS }, nextActionOf(answer));
  const nextAction = next.ok ? (next.value as ScreenNextAction | null) : null;
  if (nextAction === null) console.warn("[finance-engine] next_action=unreadable");
  return { ...(checked.value as ScreenSummary), nextAction };
}
