// =============================================================================
// What the dashboard and the money screen may show from a finance summary.
//
// Pure and client-safe: besides types it imports only the sentence for a
// failed re-link, from relinkNotice.ts, which itself imports nothing. This
// file is loaded on the server too, so it must not import, directly or through
// another file, anything that reads the session. Both screens decide through
// here, so the rules below are executed by tests rather than read from page
// source:
//   - A figure is shown only for a summary that arrived in this load; while
//     loading, or after a failed load, no dollar amount is drawn.
//   - Safe-to-spend is shown only when the engine says it may be: every bank
//     connection was read (a bank that could not be read may hold a card
//     balance the number would miss) and the figure was computed.
//   - Each connection that was not read gets one action: re-link for a login
//     problem, wait while Plaid is still importing, retry otherwise. A bank
//     that kept updating, or whose last update is not known, is told as that
//     instead when the body says so (unreadCauseOf), with nothing to press.
//   - Unknown recurring charges render as "Unknown", never as $0.00.
//   - Figures or a transaction list over a period that may be incomplete
//     carry one line saying so.
//   - A response body missing a field its field list names is a failed read,
//     whether or not a screen reads that field yet.
//   - The transaction list is checked apart from the figures: a missing or
//     wrong-shaped list fails the list only, never the figures, and is never
//     drawn as an empty list.
//   - The next step the engine picked is checked apart from the figures too:
//     a missing or wrong-shaped one means no next step is shown, and the
//     figures stay.
//   - A linked bank's status label on the money screen says what the summary
//     of this load read from that bank; with no summary, or no match for the
//     bank in it, no label is drawn.
//   - The date a screen gives its figures is the oldest last update among
//     the banks read, on the calendar of the time zone the request carried;
//     a bank read with no last update says so instead of a date.
// Data issues in the summary (for example, transactions in Plaid's catch-all
// category) are information about the figures, not a connection problem: they
// create no action and do not hide safe-to-spend.
// =============================================================================

import type {
  BankCompleteness,
  BankConnectionStatus,
  DisplayTransaction,
  FinanceSummaryResponse,
  RouteInsights,
  UnreadCause,
} from "./plaidEngineAdapter";
import { relinkNoticeMessage, type RelinkNotice } from "./relinkNotice";

/**
 *   ready       - a summary for a connected bank arrived; show its numbers.
 *   none        - no active connection; no figure is drawn.
 *   unavailable - the load failed, or no bank could be read; numbers unknown.
 *   loading     - connected, no answer yet.
 */
export type MoneyDisplayState = "ready" | "none" | "unavailable" | "loading";

export type SummaryFetchState = "idle" | "loading" | "loaded" | "failed";

export interface BankAction {
  kind: "relink" | "wait" | "retry" | "updating" | "unconfirmed";
  itemId: string;
  institutionName: string;
}

export interface BankView {
  figures: MoneyDisplayState;
  showSafeToSpend: boolean;
  actions: BankAction[];
  /**
   * Names of the banks the shown figures leave out, one per connection that
   * was not read, in response order (duplicates kept once). Empty unless the
   * figures are ready.
   */
  missingFrom: string[];
}

export const UNNAMED_BANK = "Your bank";

/**
 * Days of income and spending the screens show, counting today. The summary
 * route computes the cash flow over exactly this window, so the label the
 * screens draw and the figures under it cannot disagree.
 */
export const DISPLAY_WINDOW_DAYS = 90;

/** The heading over the figures and the list that cover DISPLAY_WINDOW_DAYS. */
export const DISPLAY_WINDOW_LABEL = `Last ${DISPLAY_WINDOW_DAYS} days`;

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A calendar date (YYYY-MM-DD) as "Nov 1", exactly as given. It is read and
 * formatted on the UTC axis: read as local time, a date west of UTC would
 * show as the day before. Anything that is not such a date is returned as is.
 */
export function formatCalendarDay(isoDate: string): string {
  if (!CALENDAR_DATE.test(isoDate)) return isoDate;
  const date = new Date(isoDate + "T00:00:00Z");
  if (isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

// An instant as the summary sends one: seconds required, a fraction of any
// length, and a zone of "Z" or ±hh:mm.
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * An instant's milliseconds since the epoch, or null for anything else. Read
 * here rather than by Date.parse, whose handling of a fraction that is not
 * three digits long differs between browsers. "Z" and an offset that name
 * the same moment give the same number.
 */
export function instantMillis(value: string): number | null {
  const m = INSTANT.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (year < 1000 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const midnight = new Date(Date.UTC(year, month - 1, day));
  if (midnight.getUTCMonth() !== month - 1 || midnight.getUTCDate() !== day) return null;
  const millis = m[7] === undefined ? 0 : Number((m[7] + "00").slice(0, 3));
  let at = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  if (m[8] !== undefined) {
    const offsetHours = Number(m[9]);
    const offsetMinutes = Number(m[10]);
    if (offsetHours > 23 || offsetMinutes > 59) return null;
    const sign = m[8] === "+" ? 1 : -1;
    at -= sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  return at;
}

/** A calendar day in a time zone: a key to compare days by, and the day as "Nov 27". */
function dayIn(at: number, timeZone: string | null): { key: string; label: string } {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "short",
      day: "numeric",
    }).formatToParts(new Date(at));
    const part = (type: string) => {
      for (let i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
      return "";
    };
    return {
      key: `${part("year")}-${part("month")}-${part("day")}`,
      label: `${part("month")} ${part("day")}`,
    };
  };
  if (timeZone !== null) {
    try {
      return read(timeZone);
    } catch {
      // A zone this browser does not know: the UTC calendar instead.
    }
  }
  return read("UTC");
}

/**
 * An instant as the calendar day it falls on in `timeZone` ("Nov 27"), or
 * null when it is not an instant. A zone that is null, or that the browser
 * does not know, reads the day on the UTC calendar.
 */
export function formatInstantDay(value: string, timeZone: string | null): string | null {
  const at = instantMillis(value);
  return at === null ? null : dayIn(at, timeZone).label;
}

/**
 * Said when a bank that was read has no last update time: the value it sent
 * was not a usable instant and was dropped on the way. (A bank that sent none,
 * or whose time could not be read, is not one that was read.) The sentence
 * names no cause. It is said whether one bank or several were read, so it does
 * not count banks. Money and Plan both show it.
 */
export const UPDATE_TIME_UNKNOWN = "Update time unavailable.";

/**
 * The one line saying how fresh the figures are, from the banks the summary
 * read. Banks that were not read are named elsewhere and are not counted.
 *   - a bank read with no last update (or one that is not an instant) means
 *     the age of the figures is not known: UPDATE_TIME_UNKNOWN;
 *   - every bank updated on the same day: "Updated Nov 27";
 *   - otherwise the bank with the oldest update, by name: "Chase updated
 *     Nov 24". On a tie the first in the summary's order is named.
 * Days are counted in `timeZone`, the zone the summary request carried.
 * null when no bank was read.
 */
export function connectionsUpdatedLine(
  connections: ScreenSummaryResponse["connections"],
  timeZone: string | null
): string | null {
  let any = false;
  let oldest: { at: number; name: string } | null = null;
  const days: string[] = [];
  for (let i = 0; i < connections.length; i++) {
    const c = connections[i];
    if (c.status !== "ok") continue;
    any = true;
    const at = c.lastSuccessfulUpdate === null ? null : instantMillis(c.lastSuccessfulUpdate);
    if (at === null) return UPDATE_TIME_UNKNOWN;
    const day = dayIn(at, timeZone).key;
    if (days.indexOf(day) < 0) days.push(day);
    if (oldest === null || at < oldest.at) {
      oldest = { at, name: c.institutionName || UNNAMED_BANK };
    }
  }
  if (!any || oldest === null) return null;
  const label = dayIn(oldest.at, timeZone).label;
  return days.length === 1 ? `Updated ${label}` : `${oldest.name} updated ${label}`;
}

/**
 * Tells a screen whether an answer belongs to its latest request. A screen
 * calls begin() when it starts a load and draws an answer only while
 * isCurrent(token) holds, so an earlier request that answers late can never
 * cover a later one.
 */
export interface RequestGate {
  begin(): number;
  isCurrent(token: number): boolean;
}

export function createRequestGate(): RequestGate {
  let latest = 0;
  return {
    begin: () => {
      latest += 1;
      return latest;
    },
    isCurrent: (token) => token === latest,
  };
}

/**
 * The browser's IANA time zone, sent with the summary request so the server
 * can count dates in the user's calendar. null when the browser does not say;
 * the server then falls back to UTC.
 */
export function browserTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone !== "" ? zone : null;
  } catch {
    return null;
  }
}

/**
 * The cause a summary gives for a connection that was not read, or null. A
 * cause counts only beside the status it goes with. A body without one, or
 * with a value this module does not know, gives null, and the screens say
 * what the status alone says.
 */
export function unreadCauseOf(c: { status: string; cause?: unknown }): UnreadCause | null {
  if (c.status === "failed" && c.cause === "updating") return "updating";
  if (c.status === "syncing" && c.cause === "update_unknown") return "update_unknown";
  return null;
}

function actionFor(c: BankConnectionStatus): BankAction | null {
  const institutionName = c.institutionName || UNNAMED_BANK;
  const cause = unreadCauseOf(c);
  if (cause === "updating") return { kind: "updating", itemId: c.itemId, institutionName };
  if (cause === "update_unknown") return { kind: "unconfirmed", itemId: c.itemId, institutionName };
  switch (c.status) {
    case "ok":
      return null;
    case "login_required":
      return { kind: "relink", itemId: c.itemId, institutionName };
    case "syncing":
      return { kind: "wait", itemId: c.itemId, institutionName };
    default:
      return { kind: "retry", itemId: c.itemId, institutionName };
  }
}

/** The routes' wording for "no active connection"; the screens match on it. */
const NO_ACTIVE_CONNECTION = /no active bank connection/i;

export function isNoActiveConnectionMessage(message: string | null): boolean {
  return message !== null && NO_ACTIVE_CONNECTION.test(message);
}

/**
 * decideBankView's inputs for a screen that learns about connections from its
 * own connection list and loads the summary separately:
 *   - while the connection list is still loading, the screen is loading (it
 *     must not show "no connection" zeros yet);
 *   - a failed connection list or a failed summary load is a failed load;
 *   - the summary route's "no active connection" answer means none, not failed.
 */
export function summaryLoadInputs(input: {
  connectionsLoading: boolean;
  connectionsFailed: boolean;
  hasActiveConnection: boolean;
  loadError: string | null;
  hasData: boolean;
}): { hasActiveConnection: boolean; fetchState: SummaryFetchState } {
  if (input.connectionsFailed) {
    return { hasActiveConnection: true, fetchState: "failed" };
  }
  if (input.connectionsLoading) {
    return { hasActiveConnection: true, fetchState: "loading" };
  }
  if (isNoActiveConnectionMessage(input.loadError)) {
    return { hasActiveConnection: false, fetchState: "idle" };
  }
  return {
    hasActiveConnection: input.hasActiveConnection,
    fetchState: input.loadError !== null ? "failed" : input.hasData ? "loaded" : "loading",
  };
}

/**
 * Names of the connections that were not read, in order, each name once
 * (unnamed banks share UNNAMED_BANK).
 */
export function banksNotRead(connections: BankConnectionStatus[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < connections.length; i++) {
    if (connections[i].status === "ok") continue;
    const name = connections[i].institutionName || UNNAMED_BANK;
    if (names.indexOf(name) < 0) names.push(name);
  }
  return names;
}

/** Names as one phrase: "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function updatingSentence(names: string[]): string {
  return names.length === 1
    ? `${names[0]} is updating its information right now. Check back in a few minutes.`
    : `${joinNames(names)} are updating their information right now. Check back in a few minutes.`;
}

function updateUnknownSentence(names: string[]): string {
  return names.length === 1
    ? `We can't tell when ${names[0]} last updated, so its accounts aren't included here.`
    : `We can't tell when ${joinNames(names)} last updated, so their accounts aren't included here.`;
}

/**
 * The connections that were not read, by whether the summary says why:
 *   notes   one sentence for the banks that kept updating, then one for the
 *           banks whose last update is not known; none for a cause no bank has
 *   others  the names of the rest (banksNotRead's names and order)
 * Each name is said once in a sentence and once in `others`.
 */
export function unreadCauseNotes(connections: BankConnectionStatus[]): {
  notes: string[];
  others: string[];
} {
  const having = (cause: UnreadCause | null) =>
    banksNotRead(connections.filter((c) => unreadCauseOf(c) === cause));
  const updating = having("updating");
  const unknown = having("update_unknown");
  const notes: string[] = [];
  if (updating.length > 0) notes.push(updatingSentence(updating));
  if (unknown.length > 0) notes.push(updateUnknownSentence(unknown));
  return { notes, others: having(null) };
}

export function decideBankView(input: {
  hasActiveConnection: boolean;
  fetchState: SummaryFetchState;
  response: ScreenSummaryResponse | null;
}): BankView {
  const nothing: BankView = {
    figures: "loading",
    showSafeToSpend: false,
    actions: [],
    missingFrom: [],
  };

  if (input.fetchState === "failed") return { ...nothing, figures: "unavailable" };
  if (!input.hasActiveConnection) return { ...nothing, figures: "none" };
  if (input.fetchState !== "loaded" || input.response === null) return nothing;

  const actions: BankAction[] = [];
  const connections = input.response.connections;
  for (let i = 0; i < connections.length; i++) {
    const action = actionFor(connections[i]);
    if (action) actions.push(action);
  }

  const summary = input.response.summary;
  if (summary === null) {
    return { figures: "unavailable", showSafeToSpend: false, actions, missingFrom: [] };
  }

  // Whether safe-to-spend may be shown is the engine's decision, made from
  // the same connections; the screen only follows it.
  return {
    figures: "ready",
    showSafeToSpend: summary.coverage.safeToSpendShowable,
    actions,
    missingFrom: banksNotRead(connections),
  };
}

/**
 * What the user owes on credit accounts, from the engine's per-account credit
 * entries: every credit account in the summary currency, with or without a
 * limit, whatever the safe-to-spend policy says about reserving card balances.
 * A credit balance (money owed to the user) counts as 0, as in the engine's
 * own aggregate. null when any such account reported no balance: an unknown
 * card balance is not read as 0.
 */
export function creditUsedCents(summary: ScreenSummary): number | null {
  const entries = summary.creditUtilization.accounts;
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const cents = entries[i].balanceCents;
    if (cents === null) return null;
    total += Math.max(0, cents);
  }
  return total;
}

/**
 * A credit account's utilization as a whole percent, from the engine's own
 * ratio. null when the engine could not measure it (no limit, no balance,
 * another currency) — the screen draws no bar then.
 */
export function utilizationPercent(summary: ScreenSummary, accountId: string): number | null {
  const entries = summary.creditUtilization.accounts;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].accountId !== accountId) continue;
    const bp = entries[i].ratioBasisPoints;
    return bp === null ? null : Math.round(bp / 100);
  }
  return null;
}

/** One line naming the banks the figures leave out, or null when none are. */
export function missingBanksNote(missingFrom: string[]): string | null {
  if (missingFrom.length === 0) return null;
  if (missingFrom.length === 1) return `Doesn't include ${missingFrom[0]}`;
  const head = missingFrom.slice(0, -1).join(", ");
  return `Doesn't include ${head} or ${missingFrom[missingFrom.length - 1]}`;
}

/**
 * One line for transactions over a period that may be incomplete: a bank
 * whose transactions were cut off at the page limit, or a bank that was not
 * read. It does not say which, because the period alone does not tell. null
 * for a complete period, and for no period at all.
 */
export function incompletePeriodNote(completeness: BankCompleteness | null): string | null {
  if (completeness === null || completeness === "complete") return null;
  return "May not include every transaction from this period.";
}

/** The incomplete-period line for the shown figures; null unless they are ready. */
export function summaryPeriodNote(
  view: BankView,
  response: ScreenSummaryResponse | null
): string | null {
  if (view.figures !== "ready" || response === null || response.summary === null) return null;
  return incompletePeriodNote(response.summary.cashFlow.period.completeness);
}

/** What to tell the user about one connection that was not read. */
export function describeBankAction(action: BankAction): string {
  switch (action.kind) {
    case "relink":
      return `${action.institutionName} needs you to sign in again.`;
    case "wait":
      return `${action.institutionName} is still importing your transactions. Check back shortly.`;
    case "updating":
      return updatingSentence([action.institutionName]);
    case "unconfirmed":
      return updateUnknownSentence([action.institutionName]);
    default:
      return `We couldn't reach ${action.institutionName} just now. Try again in a moment.`;
  }
}

export interface BankActionLine {
  action: BankAction;
  /** Shown under this line only: the re-link of this bank did not go through. */
  relinkError: string | null;
}

/**
 * The action lines to draw, with a failed re-link attached to the line of the
 * bank it was for, in the sentence for why it failed. A failed re-link is
 * about that bank only: every line stays, including that bank's re-link line
 * (so it can be tried again), and it does not touch the figures — it is never
 * an input to summaryLoadInputs or decideBankView.
 */
export function bankActionLines(
  actions: BankAction[],
  relinkNotice: RelinkNotice | null
): BankActionLine[] {
  return actions.map((action) => ({
    action,
    relinkError:
      relinkNotice !== null &&
      action.kind === "relink" &&
      action.itemId === relinkNotice.itemId
        ? relinkNoticeMessage(relinkNotice.kind, action.institutionName)
        : null,
  }));
}

// ---- the linked-bank list -------------------------------------------------------

export const CONNECTION_STATUS_LABEL_OK = "Connected";
export const CONNECTION_STATUS_LABEL_LOGIN_REQUIRED = "Sign-in needed";
export const CONNECTION_STATUS_LABEL_SYNCING = "Importing";
export const CONNECTION_STATUS_LABEL_FAILED = "Couldn't reach";
export const CONNECTION_STATUS_LABEL_UPDATING = "Updating";
export const CONNECTION_STATUS_LABEL_UPDATE_UNKNOWN = "Not included";

/**
 * The short label for what a summary said about one connection, its cause
 * (unreadCauseOf) before its status, or null for any value that is not one of
 * the summary's statuses. Decided by a switch, never by a lookup in an
 * object: a value such as "constructor" has no label.
 */
export function connectionStatusLabel(status: string, cause?: unknown): string | null {
  const known = unreadCauseOf({ status, cause });
  if (known === "updating") return CONNECTION_STATUS_LABEL_UPDATING;
  if (known === "update_unknown") return CONNECTION_STATUS_LABEL_UPDATE_UNKNOWN;
  switch (status) {
    case "ok":
      return CONNECTION_STATUS_LABEL_OK;
    case "login_required":
      return CONNECTION_STATUS_LABEL_LOGIN_REQUIRED;
    case "syncing":
      return CONNECTION_STATUS_LABEL_SYNCING;
    case "failed":
      return CONNECTION_STATUS_LABEL_FAILED;
    default:
      return null;
  }
}

export interface LinkedBankRow {
  itemId: string;
  institutionName: string;
  /** null: draw no status line for this bank. */
  statusLabel: string | null;
}

/**
 * The rows of the money screen's linked-bank list: one row for every listed
 * connection, in the list's order, whatever is known about it. A row is never
 * left out, so every listed bank keeps its place and its remove control.
 *
 * A row's status label says what the summary of this load read from that bank,
 * matched by item id. It is null when there is no summary (still loading, or
 * the load failed), when the summary names no connection with that item id,
 * and when the status it names is not one this module knows. The stored status
 * of a listed connection is not an input: the parameter type does not carry
 * it.
 */
export function linkedBankRows(
  connections: ReadonlyArray<{ itemId: string; institutionName: string }>,
  response: ScreenSummaryResponse | null
): LinkedBankRow[] {
  const rows: LinkedBankRow[] = [];
  for (let i = 0; i < connections.length; i++) {
    const itemId = connections[i].itemId;
    let statusLabel: string | null = null;
    if (response !== null) {
      for (let j = 0; j < response.connections.length; j++) {
        const c: BankConnectionStatus = response.connections[j];
        if (c.itemId !== itemId) continue;
        statusLabel = connectionStatusLabel(c.status, c.cause);
        break;
      }
    }
    rows.push({ itemId, institutionName: connections[i].institutionName, statusLabel });
  }
  return rows;
}

// ---- response shape -----------------------------------------------------------

//
// The fields the route sends in each response body are listed once, below.
// Every field the two screens and this module read is among them; some listed
// fields are sent before any screen reads them. The same list gives both the
// check a 2xx body must pass and the type the screens receive, so:
//   - a body missing a listed field, or carrying it with the wrong type, is a
//     failed read (null), never something drawn as $NaN or a crash;
//   - a field the screens read that is not listed is a type error, because
//     the screens only ever see the listed type;
//   - fields that are not listed may be present and are ignored, except a
//     connection's `cause`: it is optional, so it is not listed, and it is
//     read only through unreadCauseOf, which takes anything unknown as none.
// RouteBodiesSatisfyScreenFields fails to compile when a listed field
// disagrees with what the routes declare they send.

type FieldLeaf = "string" | "number" | "boolean" | "string|null" | "number|null";

/**
 * A field list. `oneOf`, `listOf` and `orNull` are reserved words of this
 * notation, so no response field may be listed under one of those names.
 */
export type FieldSpec =
  | FieldLeaf
  | { readonly oneOf: readonly string[] }
  | { readonly listOf: FieldSpec }
  | { readonly orNull: FieldSpec }
  | { readonly [field: string]: FieldSpec };

/** The type a field list describes. */
export type FieldsOf<S> = S extends "string"
  ? string
  : S extends "number"
    ? number
    : S extends "boolean"
      ? boolean
      : S extends "string|null"
        ? string | null
        : S extends "number|null"
          ? number | null
          : S extends { readonly oneOf: readonly (infer U)[] }
            ? U
            : S extends { readonly listOf: infer E }
              ? FieldsOf<E>[]
              : S extends { readonly orNull: infer E }
                ? FieldsOf<E> | null
                : { -readonly [K in keyof S]: FieldsOf<S[K]> };

const CONNECTION_FIELDS = {
  itemId: "string",
  institutionName: "string|null",
  status: { oneOf: ["ok", "login_required", "syncing", "failed"] },
  // When the bank last sent its transactions; null when it is not known.
  lastSuccessfulUpdate: "string|null",
} as const;

const COMPLETENESS = { oneOf: ["complete", "possibly_truncated", "unknown"] } as const;

const TRANSACTION_FIELDS = {
  transactionId: "string",
  accountId: "string",
  amountCents: "number",
  date: "string",
  pending: "boolean",
  name: "string",
  merchantName: "string|null",
  // Plaid's primary personal finance category, such as "FOOD_AND_DRINK".
  pfcPrimary: "string|null",
} as const;

/**
 * The part of a summary that comes from the cash-flow engine. The route builds
 * a summary by picking exactly these fields from the engine's answer
 * (pickFields), so a field the engine adds never reaches the browser.
 */
export const ENGINE_SUMMARY_FIELDS = {
  coverage: { safeToSpendShowable: "boolean" },
  // Of the display window's cash flow only its completeness is listed; its
  // income and spending totals are not listed, so they are not sent.
  cashFlow: {
    period: { completeness: COMPLETENESS },
  },
  safeToSpend: {
    status: { oneOf: ["computed", "unavailable"] },
    reason: "string|null",
    amountCents: "number|null",
    // What the figure keeps back for the horizon: amountCents is the cash
    // less pending moves less this. null when the figure could not be
    // computed.
    keepCents: "number|null",
    // All three are null when the figure could not be computed. The screens
    // read the horizon's end and rule, keepCents and every total (the
    // dashboard's breakdown of the figure draws them). The horizon's start
    // and length, and the cushion, essential and discretionary inputs are
    // sent, but the screens do not read them yet.
    // The totals are each rounded to the cent on their own, while keepCents
    // rounds the sum of the buffer, essential and discretionary amounts up
    // once, so the totals other than spendableCashCents and pendingMovesCents
    // can add up to a few cents more or less than keepCents. A screen that
    // must match the figure to the cent uses keepCents.
    horizon: {
      orNull: {
        from: "string",
        to: "string",
        days: "number",
        rule: { oneOf: ["next_income_date", "end_of_calendar_month"] },
      },
    },
    totals: {
      orNull: {
        spendableCashCents: "number",
        upcomingRecurringCents: "number",
        reservedCreditCents: "number",
        bufferCents: "number",
        essentialCents: "number",
        discretionaryCents: "number",
        lastYearReserveCents: "number",
        plannedExpensesCents: "number",
        pendingMovesCents: "number",
        cushionFloorCents: "number",
        nextCycleDeficitCents: "number",
        detectedTransfersCents: "number",
      },
    },
    // Only the aggregate inputs: no per-row list of the engine's inputs is
    // sent. windowDays is null when no spending window was measured.
    inputs: {
      orNull: {
        cushionFloor: {
          cents: "number",
          source: { oneOf: ["user", "default"] },
          asOf: "string|null",
        },
        essential: { cents: "number", days: "number", windowDays: "number|null" },
        discretionary: { cents: "number", days: "number", windowDays: "number|null" },
      },
    },
  },
  recurring: {
    totalMonthlyCents: "number|null",
    items: {
      listOf: {
        streamId: "string",
        label: "string",
        // null when the charge's amount or frequency is not known.
        monthlyCents: "number|null",
        nextDate: "string|null",
        // The engine had no expected date and used today's.
        nextDateAssumedToday: "boolean",
        pastDue: "boolean",
        // What is known about a payment since an expected date that has
        // passed: "counted" when the engine took that payment as made,
        // "pending" when only a pending transaction has appeared, and
        // "unconfirmed" when a posted transaction has but the engine did not
        // take it as the payment. null when the date has not passed, or
        // nothing has appeared since.
        paymentSincePredicted: { orNull: { oneOf: ["counted", "pending", "unconfirmed"] } },
      },
    },
  },
} as const;

/** The part of a summary the app computes itself. */
export const CREDIT_UTILIZATION_FIELDS = {
  accounts: {
    listOf: {
      accountId: "string",
      balanceCents: "number|null",
      ratioBasisPoints: "number|null",
    },
  },
} as const;

/**
 * Every summary field the route sends. It holds every field the dashboard,
 * the money screen and this module read; some of its fields no screen reads
 * yet.
 */
export const SCREEN_SUMMARY_FIELDS = {
  ...ENGINE_SUMMARY_FIELDS,
  creditUtilization: CREDIT_UTILIZATION_FIELDS,
  // The cash total, sent only when both hold: safe-to-spend was held back
  // because no bank reported a recurring charge, and every connection was
  // read. null in every other case.
  cashBalanceCents: "number|null",
} as const;

/**
 * The fields of a summary body the route sends and the screens check. It
 * holds every field the dashboard, the money screen and this module read from
 * one; some of its fields no screen reads yet.
 */
export const SUMMARY_RESPONSE_FIELDS = {
  connections: { listOf: CONNECTION_FIELDS },
  accounts: {
    listOf: {
      accountId: "string",
      type: "string",
      name: "string",
      institutionName: "string|null",
      mask: "string|null",
      currentCents: "number|null",
      availableCents: "number|null",
      limitCents: "number|null",
    },
  },
  summary: { orNull: SCREEN_SUMMARY_FIELDS },
} as const;

/**
 * The money screen's transaction list, the `transactions` field of a summary
 * body. Checked apart from SUMMARY_RESPONSE_FIELDS: the route sends it only
 * to a request that asks for it, and a bad list must not fail the figures.
 */
export const SUMMARY_TRANSACTIONS_FIELDS = { listOf: TRANSACTION_FIELDS } as const;

/** The kinds of next step the cash-flow engine can pick. */
export const NEXT_ACTION_KINDS = [
  "fix_connection",
  "cover_bills",
  "move_to_checking",
  "move_to_emergency",
  "pay_card",
  "review_recurring",
  "safe_spend",
] as const;

/**
 * The one next step the engine picked, the `nextAction` field of a summary:
 * why it was picked, and the picked step's kind and amount. `pick` is null
 * when the engine picked nothing. Checked apart from SCREEN_SUMMARY_FIELDS,
 * like the transaction list: a bad next step must not fail the figures.
 * Nothing else the engine says about its candidates is sent.
 */
export const SUMMARY_NEXT_ACTION_FIELDS = {
  reason: { oneOf: ["best", "kept_current", "data_incomplete", "nothing_to_do"] },
  pick: {
    orNull: {
      kind: { oneOf: NEXT_ACTION_KINDS },
      // null for a step that has no amount.
      amountCents: "number|null",
    },
  },
} as const;

export type ScreenNextAction = FieldsOf<typeof SUMMARY_NEXT_ACTION_FIELDS>;

/**
 * Why a section of the summary's insights has no value:
 *   not_enough_history - the banks have not sent enough history yet;
 *   data_problem       - what the banks sent could not be used as it is
 *                        (an incomplete read, or an answer that could not be
 *                        read). When a bank was not read, every section is a
 *                        data problem, so no section carries the figures of
 *                        the remaining banks as if they were the whole;
 *   not_applicable     - every bank was read, and the section has nothing of
 *                        its own kind to show.
 */
export const INSIGHT_MISSING = ["not_enough_history", "data_problem", "not_applicable"] as const;
export type InsightMissing = (typeof INSIGHT_MISSING)[number];

/** How often a recurring deposit arrives, as Plaid reports it. */
export const INSIGHT_FREQUENCIES = [
  "WEEKLY",
  "BIWEEKLY",
  "SEMI_MONTHLY",
  "MONTHLY",
  "ANNUALLY",
  "UNKNOWN",
] as const;

const INSIGHT_MISSING_FIELD = { orNull: { oneOf: INSIGHT_MISSING } } as const;
const MONTH_LIST = { listOf: "string" } as const;
const COUNT_CENTS = { count: "number", cents: "number" } as const;

/**
 * The `insights` field of a summary body: figures read from the same engine
 * answer as the summary, grouped by section. Every section has the same shape, `{ value, missing }`,
 * and exactly one of the two is null; when a bank was not read, every section
 * has no value (InsightMissing). Amounts are integer cents (USD), ratios
 * basis points written `…Bp`, months "YYYY-MM". Checked apart from
 * SUMMARY_RESPONSE_FIELDS, like the transaction list: a bad section must not
 * fail the figures.
 */
export const SUMMARY_INSIGHTS_FIELDS = {
  monthlyFlow: {
    // One row per full calendar month counted.
    months: {
      value: {
        orNull: {
          listOf: {
            month: "string",
            essentialCents: "number",
            lumpyCents: "number",
            discretionaryCents: "number",
            debtPaymentsCents: "number",
          },
        },
      },
      missing: INSIGHT_MISSING_FIELD,
    },
    // Monthly averages over the months listed in it.
    average: {
      value: {
        orNull: {
          incomeCents: "number",
          spendingCents: "number",
          surplusCents: "number",
          savingsRateBp: "number",
          housingRatioBp: "number",
          debtPaymentRatioBp: "number",
          fixedCostRatioBp: "number|null",
          months: MONTH_LIST,
        },
      },
      missing: INSIGHT_MISSING_FIELD,
    },
    // Income from recurring deposits the bank reports as regular, per month.
    regularIncome: {
      value: { orNull: { monthlyCents: "number" } },
      missing: INSIGHT_MISSING_FIELD,
    },
    // Income outside those deposits, per month: the lower quartile, the
    // median and the upper quartile over the months listed.
    irregularIncome: {
      value: {
        orNull: {
          lowCents: "number",
          midCents: "number",
          highCents: "number",
          months: MONTH_LIST,
        },
      },
      missing: INSIGHT_MISSING_FIELD,
    },
  },
  // Savings balances, and how many months of essential spending they cover,
  // times 100. Exactly one of monthsCoveredTimes100 and monthsMissing is null.
  emergencyFund: {
    value: {
      orNull: {
        currentCents: "number",
        monthsCoveredTimes100: "number|null",
        monthsMissing: INSIGHT_MISSING_FIELD,
      },
    },
    missing: INSIGHT_MISSING_FIELD,
  },
  // Interest charged on each card over the last three full months. accountId
  // is the card's accountId in the body's accounts. Exactly one of
  // interestCents and missing is null on each card.
  cardInterest: {
    value: {
      orNull: {
        listOf: {
          accountId: "string",
          interestCents: "number|null",
          months: MONTH_LIST,
          missing: INSIGHT_MISSING_FIELD,
        },
      },
    },
    missing: INSIGHT_MISSING_FIELD,
  },
  // Recurring deposits the engine counts toward regular income: mature,
  // active and of a known frequency. name is null when the bank gave
  // the deposit no name; amountCents is positive, or null when not known in
  // US dollars.
  recurringDeposits: {
    value: {
      orNull: {
        listOf: {
          name: "string|null",
          frequency: { oneOf: INSIGHT_FREQUENCIES },
          amountCents: "number|null",
        },
      },
    },
    missing: INSIGHT_MISSING_FIELD,
  },
  // What the cash flow of the display window does not count as income or
  // spending: money moved under a transfer category, and card payments. The
  // refunds are counted: refundsCents is what they took off the window's
  // spending, which is already net of them.
  leftOut: {
    value: {
      orNull: {
        transfers: COUNT_CENTS,
        cardPayments: COUNT_CENTS,
        refundsCents: "number",
      },
    },
    missing: INSIGHT_MISSING_FIELD,
  },
} as const;

export type ScreenInsights = FieldsOf<typeof SUMMARY_INSIGHTS_FIELDS>;

export type ScreenSummaryResponse = FieldsOf<typeof SUMMARY_RESPONSE_FIELDS>;
/** The engine's part of a summary, as the route sends it and the screens receive it. */
export type EngineSummaryFields = FieldsOf<typeof ENGINE_SUMMARY_FIELDS>;
export type ScreenSummary = NonNullable<ScreenSummaryResponse["summary"]>;
export type ScreenTransaction = FieldsOf<typeof TRANSACTION_FIELDS>;

type Holds<T extends true> = T;
/** Compile-time only: what the route declares it sends has every listed field. */
export type RouteBodiesSatisfyScreenFields = Holds<
  [FinanceSummaryResponse] extends [ScreenSummaryResponse] ? true : false
>;
/** Compile-time only: each transaction the route sends has every listed field. */
export type RouteTransactionsSatisfyScreenFields = Holds<
  [DisplayTransaction] extends [ScreenTransaction] ? true : false
>;

/** Compile-time only: the next step the route declares it sends fits its field list. */
export type RouteNextActionSatisfiesScreenFields = Holds<
  [NonNullable<FinanceSummaryResponse["summary"]>["nextAction"]] extends [ScreenNextAction | null]
    ? true
    : false
>;

/** Compile-time only: the insights the route builds fit their field list. */
export type RouteInsightsSatisfyScreenFields = Holds<
  [RouteInsights] extends [ScreenInsights] ? true : false
>;

/** Compile-time only: no part of the insights the route builds is `any`. */
export type RouteInsightsHaveNoAny = Holds<NoAnyDeep<RouteInsights>>;

/** True only for `any`. */
export type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * True when no part of T, at any depth, is `any`. RouteBodiesSatisfyScreenFields
 * holds trivially for a field typed `any`, so this guard keeps the route's
 * declared body free of it: a body typed from an untyped source fails to
 * compile here instead of passing every check above.
 */
export type NoAnyDeep<T> =
  IsAny<T> extends true
    ? false
    : T extends readonly (infer E)[]
      ? NoAnyDeep<E>
      : T extends object
        ? false extends { [K in keyof T]-?: NoAnyDeep<T[K]> }[keyof T]
          ? false
          : true
        : true;

/** Compile-time only: no part of the summary body the route declares is `any`. */
export type RouteBodyHasNoAny = Holds<NoAnyDeep<FinanceSummaryResponse>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && isFinite(value);
}

/** Whether a value has every field a list names, each with its listed type. */
export function fitsFields(spec: FieldSpec, value: unknown): boolean {
  if (typeof spec === "string") {
    switch (spec) {
      case "string":
        return typeof value === "string";
      case "number":
        return isFiniteNumber(value);
      case "boolean":
        return typeof value === "boolean";
      case "string|null":
        return value === null || typeof value === "string";
      case "number|null":
        return value === null || isFiniteNumber(value);
    }
    return false;
  }
  const node = spec as {
    oneOf?: readonly string[];
    listOf?: FieldSpec;
    orNull?: FieldSpec;
  };
  if (node.oneOf !== undefined) {
    return typeof value === "string" && node.oneOf.indexOf(value) >= 0;
  }
  if (node.listOf !== undefined) {
    const element = node.listOf;
    return Array.isArray(value) && value.every((v) => fitsFields(element, v));
  }
  if (node.orNull !== undefined) {
    return value === null || fitsFields(node.orNull, value);
  }
  if (!isRecord(value)) return false;
  const fields = spec as { readonly [field: string]: FieldSpec };
  return Object.keys(fields).every((key) => fitsFields(fields[key], value[key]));
}

/** The outcome of pickFields: the copy, or a value that did not fit the list. */
export type Picked = { ok: true; value: unknown } | { ok: false };

/**
 * A copy of `value` holding only the fields `spec` lists, each checked as
 * fitsFields checks it. Fields the list does not name are left out at every
 * depth, so whatever else a source carries never travels further. A value
 * that does not fit the list gives `{ ok: false }`.
 */
export function pickFields(spec: FieldSpec, value: unknown): Picked {
  if (typeof spec === "string" || (spec as { oneOf?: unknown }).oneOf !== undefined) {
    return fitsFields(spec, value) ? { ok: true, value } : { ok: false };
  }
  const node = spec as { listOf?: FieldSpec; orNull?: FieldSpec };
  if (node.listOf !== undefined) {
    if (!Array.isArray(value)) return { ok: false };
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const element = pickFields(node.listOf, value[i]);
      if (!element.ok) return { ok: false };
      out.push(element.value);
    }
    return { ok: true, value: out };
  }
  if (node.orNull !== undefined) {
    return value === null ? { ok: true, value: null } : pickFields(node.orNull, value);
  }
  if (!isRecord(value)) return { ok: false };
  const fields = spec as { readonly [field: string]: FieldSpec };
  const out: Record<string, unknown> = {};
  const keys = Object.keys(fields);
  for (let i = 0; i < keys.length; i++) {
    const field = pickFields(fields[keys[i]], value[keys[i]]);
    if (!field.ok) return { ok: false };
    out[keys[i]] = field.value;
  }
  return { ok: true, value: out };
}

/**
 * A summary response body, or null when it lacks a field its field list names
 * or carries one with the wrong type, whether or not a screen reads that field
 * yet. A wrong-shaped 2xx is a failed read, never an empty one: read as empty
 * it would show $0.00 as if it were the user's real figure.
 */
export function parseFinanceSummaryResponse(value: unknown): ScreenSummaryResponse | null {
  if (!fitsFields(SUMMARY_RESPONSE_FIELDS, value)) return null;
  const body = value as ScreenSummaryResponse;
  if (body.summary === null) return body;
  // Every screen draws recurring charges from this body, so ordering them
  // here (orderRecurringItems) puts every list on the screens in that order.
  return {
    ...body,
    summary: {
      ...body.summary,
      recurring: {
        ...body.summary.recurring,
        items: orderRecurringItems(body.summary.recurring.items),
      },
    },
  };
}

/**
 * The transaction list of a summary body, or null when the body carries none
 * or carries one with a missing or wrongly typed field. null is never an
 * empty list: the screen says the list could not be loaded instead.
 */
export function parseSummaryTransactions(body: unknown): ScreenTransaction[] | null {
  if (!isRecord(body)) return null;
  const list = body.transactions;
  return fitsFields(SUMMARY_TRANSACTIONS_FIELDS, list) ? (list as ScreenTransaction[]) : null;
}

/**
 * The next step a summary body carries, or null when the body has no
 * summary, the summary carries no next step, or the next step has a missing
 * or wrongly typed field. Only the listed fields are returned. null never
 * changes how the figures are read.
 */
export function parseSummaryNextAction(body: unknown): ScreenNextAction | null {
  if (!isRecord(body) || !isRecord(body.summary)) return null;
  const next = body.summary.nextAction;
  if (next === null || next === undefined) return null;
  const picked = pickFields(SUMMARY_NEXT_ACTION_FIELDS, next);
  return picked.ok ? (picked.value as ScreenNextAction) : null;
}

/** Exactly one of a value and the reason it is missing is null. */
function oneOfTwoNull(value: unknown, missing: unknown): boolean {
  return (value === null) !== (missing === null);
}

/** Every section, and every pair inside one, has exactly one of its two null. */
function insightsPairsHold(insights: ScreenInsights): boolean {
  const flow = insights.monthlyFlow;
  const sections: Array<{ value: unknown; missing: unknown }> = [
    flow.months,
    flow.average,
    flow.regularIncome,
    flow.irregularIncome,
    insights.emergencyFund,
    insights.cardInterest,
    insights.recurringDeposits,
    insights.leftOut,
  ];
  for (let i = 0; i < sections.length; i++) {
    if (!oneOfTwoNull(sections[i].value, sections[i].missing)) return false;
  }
  const fund = insights.emergencyFund.value;
  if (fund !== null && !oneOfTwoNull(fund.monthsCoveredTimes100, fund.monthsMissing)) return false;
  const cards = insights.cardInterest.value;
  if (cards !== null) {
    for (let i = 0; i < cards.length; i++) {
      if (!oneOfTwoNull(cards[i].interestCents, cards[i].missing)) return false;
    }
  }
  return true;
}

/**
 * The insights a summary body carries, or null when it carries none, or when
 * any part of them has a missing or wrongly typed field, or a value and its
 * missing reason that are both null or both set. Only the listed fields are
 * returned. null never changes how the figures are read.
 */
export function parseSummaryInsights(body: unknown): ScreenInsights | null {
  if (!isRecord(body)) return null;
  const raw = body.insights;
  if (raw === null || raw === undefined) return null;
  const picked = pickFields(SUMMARY_INSIGHTS_FIELDS, raw);
  if (!picked.ok) return null;
  const insights = picked.value as ScreenInsights;
  return insightsPairsHold(insights) ? insights : null;
}

const CATEGORY_CODE = /^[A-Z][A-Z_]{0,63}$/;

/**
 * A transaction's primary category as words: "FOOD_AND_DRINK" reads "Food and
 * drink". null when the bank gave none, or gave something that is not such a
 * code, so no raw value is drawn.
 */
export function transactionCategoryLabel(txn: { pfcPrimary: string | null }): string | null {
  const code = txn.pfcPrimary;
  if (code === null || !CATEGORY_CODE.test(code)) return null;
  const words = code.toLowerCase().split("_").filter((w) => w !== "").join(" ");
  if (words === "") return null;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Shown in place of the transaction list when the list could not be read. */
export const TRANSACTIONS_UNAVAILABLE = "We couldn't load your transactions just now.";

/**
 *   rows        - draw these rows (possibly none)
 *   unavailable - the figures are shown but the list could not be read; say so
 *   hidden      - the figures are not shown, so neither is any row
 */
export type TransactionListView =
  | { kind: "rows"; rows: ScreenTransaction[] }
  | { kind: "unavailable" }
  | { kind: "hidden" };

/**
 * What the list area shows. It follows the figures (no rows unless they are
 * ready) and never feeds back into them: a list that could not be read
 * changes this area only.
 */
export function transactionListView(
  view: BankView,
  list: ScreenTransaction[] | null
): TransactionListView {
  if (view.figures !== "ready") return { kind: "hidden" };
  if (list === null) return { kind: "unavailable" };
  return { kind: "rows", rows: list };
}

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

/** Integer cents as US dollars. */
export function formatCents(cents: number): string {
  return USD.format(cents / 100);
}

/**
 * Net spending with its sign decided once, from the value: money out (0 or
 * more) reads "-$X", and net money back (refunds above spending) reads "+$X".
 * Never two signs.
 */
export function formatSpending(cents: number): string {
  return cents >= 0 ? `-${formatCents(cents)}` : `+${formatCents(-cents)}`;
}

/** A balance that may be missing: null renders as a dash, never as $0.00. */
export function formatCentsOrDash(cents: number | null): string {
  return cents === null ? "—" : formatCents(cents);
}

/** Monthly recurring total: null (unknown) renders as "Unknown", never as $0.00. */
export function formatMonthlyOrUnknown(cents: number | null): string {
  return cents === null ? "Unknown" : formatCents(cents);
}

// ---- spendable cash and safe-to-spend -----------------------------------------

/**
 *   amount          - the spendable cash safe-to-spend was computed from
 *   no_cash_account - no checking-type account is linked
 *   unknown         - safe-to-spend could not be computed for another reason,
 *                     so the cash behind it is not drawn as a value
 */
export type SpendableCashTile =
  | { kind: "amount"; cents: number }
  | { kind: "no_cash_account" }
  | { kind: "unknown" };

/**
 * The cash behind safe-to-spend. With no summary (no connection) the zero is
 * true. A summary whose safe-to-spend was not computed has no amount: the
 * cash it would have used is not known to be complete or fresh. The one
 * exception is a figure held back only because no bank reported a recurring
 * charge: the balances are known then, so the amount is the cash total the
 * summary carries for that case, when it carries one. No screen draws it
 * now; the engine-flow tests read it to hold when that cash total is sent.
 */
export function spendableCashTile(summary: ScreenSummary | null): SpendableCashTile {
  if (summary === null) return { kind: "amount", cents: 0 };
  const s = summary.safeToSpend;
  if (s.status === "computed" && s.totals !== null) {
    return { kind: "amount", cents: s.totals.spendableCashCents };
  }
  if (
    s.status !== "computed" &&
    s.reason === "recurring_empty_unknown" &&
    summary.cashBalanceCents !== null
  ) {
    return { kind: "amount", cents: summary.cashBalanceCents };
  }
  if (s.reason === "no_cash_account") return { kind: "no_cash_account" };
  return { kind: "unknown" };
}

export const NO_CASH_ACCOUNT_HINT = "Link a checking account to see your cash balance.";

/**
 * Why a safe-to-spend figure is not shown, or null when it is.
 *   banks_not_read     - a connection was not read
 *   no_cash_account    - no cash account is linked
 *   balance_unknown    - a balance is missing or has not updated recently
 *   recurring_unknown  - recurring charges could not be read or are unknown
 *   history_incomplete - the transaction history is not complete yet
 *   pay_cycles_short   - the pay history does not cover two full pay cycles
 *   payday_unconfirmed - the next payday cannot be confirmed
 *   other              - any other reason
 */
export type SafeToSpendHidden =
  | "banks_not_read"
  | "no_cash_account"
  | "balance_unknown"
  | "recurring_unknown"
  | "history_incomplete"
  | "pay_cycles_short"
  | "payday_unconfirmed"
  | "other";

export function safeToSpendHiddenReason(
  view: BankView,
  summary: ScreenSummary
): SafeToSpendHidden | null {
  const s = summary.safeToSpend;
  if (view.showSafeToSpend && s.status === "computed" && s.horizon !== null && s.totals !== null) {
    return null;
  }
  if (view.actions.length > 0) return "banks_not_read";
  if (s.status === "computed") {
    return summary.recurring.totalMonthlyCents === null ? "recurring_unknown" : "other";
  }
  switch (s.reason) {
    case "no_cash_account":
      return "no_cash_account";
    case "null_balance":
    case "stale_balance":
      return "balance_unknown";
    case "recurring_unavailable":
    case "recurring_empty_unknown":
    case "recurring_amount_unknown":
      return "recurring_unknown";
    case "history_incomplete":
      return "history_incomplete";
    case "insufficient_buffer_windows":
      return "pay_cycles_short";
    case "no_income_cycle":
      return "payday_unconfirmed";
    default:
      return "other";
  }
}

/**
 * What the dashboard says when it gives no spending figure, by reason: a fact
 * about the data or about the user's own accounts, naming no amount. A bank
 * that was not read has its own sentence (SAFE_TO_SPEND_BANKS_NOT_READ).
 */
export const HIDDEN_SAFE_TO_SPEND_ANSWER: Readonly<
  Record<Exclude<SafeToSpendHidden, "banks_not_read">, string>
> = {
  no_cash_account: "No checking account is linked, so there is no spending number.",
  balance_unknown: "A balance isn't up to date yet, so there is no spending number.",
  recurring_unknown: "Recurring charges aren't known yet, so there is no spending number.",
  history_incomplete: "The transaction history isn't complete yet, so there is no spending number.",
  pay_cycles_short:
    "Your pay history doesn't show two full pay cycles yet, so there is no spending number.",
  payday_unconfirmed: "Your next payday can't be confirmed yet, so there is no spending number.",
  other: "A spending number can't be worked out from these accounts yet.",
};

/** Said in place of the figure when a bank was not read. */
export const SAFE_TO_SPEND_BANKS_NOT_READ =
  "Not every bank was read, so there is no spending number yet.";

/** Plain code-unit order, the same on every platform and in every locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The order recurring charges are drawn in: the largest monthly amount
 * first, charges with no known amount after every charge with one, then by
 * label, then by stream id, so the order is the same for the same charges
 * whatever order they arrived in.
 */
export function compareRecurringItems(
  a: { streamId: string; label: string; monthlyCents: number | null },
  b: { streamId: string; label: string; monthlyCents: number | null }
): number {
  if (a.monthlyCents !== b.monthlyCents) {
    if (a.monthlyCents === null) return 1;
    if (b.monthlyCents === null) return -1;
    return b.monthlyCents - a.monthlyCents;
  }
  return compareText(a.label, b.label) || compareText(a.streamId, b.streamId);
}

/** A copy of `items` in the order the screens draw recurring charges in. */
export function orderRecurringItems<
  T extends { streamId: string; label: string; monthlyCents: number | null },
>(items: readonly T[]): T[] {
  return items.slice().sort(compareRecurringItems);
}

/**
 *   date    - draw the charge's expected date
 *   pending - draw PAYMENT_PENDING_LABEL in place of the date
 *   none    - draw no line
 */
export type RecurringDateLine = "date" | "pending" | "none";

/** Shown in place of a passed expected date while its payment is still pending. */
export const PAYMENT_PENDING_LABEL = "Payment pending";

/**
 * The line under a recurring charge's name. A date is drawn only when the
 * engine expected one: a date it filled in with today because it had none is
 * not shown. For a date that has passed, the line follows what is known about
 * the payment since: taken as made, no line; only a pending transaction so
 * far, the pending label instead of the date; a posted transaction the engine
 * did not take as the payment, or nothing at all, the date stays.
 */
export function recurringDateLine(item: {
  nextDate: string | null;
  nextDateAssumedToday: boolean;
  paymentSincePredicted: "counted" | "pending" | "unconfirmed" | null;
}): RecurringDateLine {
  if (item.nextDate === null || item.nextDateAssumedToday) return "none";
  if (item.paymentSincePredicted === "counted") return "none";
  if (item.paymentSincePredicted === "pending") return "pending";
  return "date";
}

// ---- the dashboard's status card and the charges coming up -----------------------

/** A link drawn on the dashboard: where the user can do something. It changes nothing. */
export interface DashboardLink {
  href: string;
  label: string;
}

/** The one place the dashboard sends a bank that needs signing in again. */
export const DASHBOARD_RECONNECT: DashboardLink = { href: "/money", label: "Reconnect" };

/** One line of the keep-back breakdown: its words, and an amount the summary sent. */
export interface BreakdownLine {
  label: string;
  /** The amount as the summary sent it, sign included. */
  cents: number;
  /**
   * `cents`, formatted once. A line that carries a mark formats its absolute
   * value, so the sign is drawn once.
   */
  amount: string;
  /** Present only on a line whose amount is taken away: what to draw before the amount. */
  takenAway?: TakenAwayMark;
  /**
   * Present only on the safety floor's line, and only when the summary sent
   * the floor the figure was computed with: that floor, and whether the user
   * chose it or it is the engine's default. A screen offers the choice of
   * floor on the line that carries this, and on no other.
   */
  floor?: FloorInUse;
}

/** The safety floor a figure was computed with, as the summary sent it. */
export interface FloorInUse {
  cents: number;
  source: "user" | "default";
}

/** Drawn before an amount that is taken away: the mark shown, and the words a screen reader says instead. */
export interface TakenAwayMark {
  shown: string;
  spoken: string;
}

export const TAKEN_AWAY: TakenAwayMark = { shown: "− ", spoken: "minus " };

/**
 * The mark on a taken-away line whose amount is below 0: taking it away adds
 * its absolute value back, so the line says plus and draws that value.
 */
export const ADDED_BACK: TakenAwayMark = { shown: "+ ", spoken: "plus " };

/** A breakdown line whose amount is taken away. */
export type TakenAwayLine = BreakdownLine & { takenAway: TakenAwayMark };

/**
 * How the safe-to-spend figure was reached, from amounts the summary sent:
 *   spendable     - the cash the figure starts from
 *   approvedMoves - taken away: moves the user approved; null when 0
 *   keptBack      - taken away: what the figure keeps back. Its amount is
 *                   keepCents, never the sum of `kept`
 *   kept          - the parts of what is kept back, each one of the summary's
 *                   totals; a part of 0 is left out, except the safety floor.
 *                   The safety floor's line also carries `floor`, the floor
 *                   in use and its source, when the summary sent the
 *                   figure's inputs
 *   result        - the safe-to-spend amount, "Free to spend"; it is 0 or
 *                   more, since a figure below 0 has no breakdown
 *   note          - said under the lines whenever they are drawn: each part
 *                   is rounded on its own, so the parts need not add up to
 *                   keptBack to the cent
 * spendable less approvedMoves less keptBack is result, as the engine
 * computed it; nothing here is added up. The lines taken away carry
 * `takenAway`, and no other line does, so a screen draws the mark from the
 * line and decides nothing itself.
 */
export interface KeepBreakdown {
  spendable: BreakdownLine;
  approvedMoves: TakenAwayLine | null;
  keptBack: TakenAwayLine;
  kept: BreakdownLine[];
  result: BreakdownLine;
  note: string;
}

export const KEEP_BREAKDOWN_NOTE =
  "Each line is rounded on its own, so the lines can add up to a few cents more or less than the total.";

const SAFETY_FLOOR_LINE_LABEL = "Safety floor";

/** The parts of what is kept back, in the order they are drawn. */
const KEPT_PARTS: ReadonlyArray<{
  cents: (t: KeptTotals) => number;
  label: string;
  always: boolean;
  /** True on the safety floor's part: its line carries the floor in use. */
  floor?: true;
}> = [
  { cents: (t) => t.upcomingRecurringCents, label: "Upcoming recurring bills", always: false },
  { cents: (t) => t.reservedCreditCents, label: "Credit cards", always: false },
  {
    cents: (t) => t.essentialCents,
    label: "Essential spending, including a share of taxes and insurance",
    always: false,
  },
  { cents: (t) => t.discretionaryCents, label: "Your usual other spending", always: false },
  { cents: (t) => t.bufferCents, label: "Extra for a heavier-than-usual stretch", always: false },
  { cents: (t) => t.lastYearReserveCents, label: "Costs you had around this time last year", always: false },
  { cents: (t) => t.plannedExpensesCents, label: "Planned expenses", always: false },
  { cents: (t) => t.nextCycleDeficitCents, label: "What your next paycheck won't cover", always: false },
  { cents: (t) => t.detectedTransfersCents, label: "Transfers that look like they repeat", always: false },
  { cents: (t) => t.cushionFloorCents, label: SAFETY_FLOOR_LINE_LABEL, always: true, floor: true },
];

type KeptTotals = NonNullable<ScreenSummary["safeToSpend"]["totals"]>;

function breakdownLine(label: string, cents: number): BreakdownLine {
  return { label, cents, amount: formatCents(cents) };
}

// The amount is drawn without its own sign: the mark carries it, so a line
// never reads as a minus mark before a negative amount.
function takenAwayLine(label: string, cents: number): TakenAwayLine {
  return cents < 0
    ? { label, cents, amount: formatCents(-cents), takenAway: ADDED_BACK }
    : { label, cents, amount: formatCents(cents), takenAway: TAKEN_AWAY };
}

/**
 * The floor the figure was computed with and its source, from the figure's
 * inputs, or null when they do not carry one in the expected shape. Read
 * field by field: a summary that reached this far without its inputs draws
 * the breakdown with no choice of floor, it does not fail the card.
 */
function floorInUse(inputs: unknown): FloorInUse | null {
  if (typeof inputs !== "object" || inputs === null) return null;
  const sent: unknown = (inputs as { cushionFloor?: unknown }).cushionFloor;
  if (typeof sent !== "object" || sent === null) return null;
  const cents: unknown = (sent as { cents?: unknown }).cents;
  const source: unknown = (sent as { source?: unknown }).source;
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) return null;
  if (source !== "user" && source !== "default") return null;
  return { cents, source };
}

/**
 * What the card keeps when it says nothing is free to spend: the safety floor
 * alone, so a floor set too high can still be changed.
 *   line           - the floor in use: the user's own setting or the default
 *   spendableCents - for the choice of floor to compare with, never drawn: the
 *                    lines beside it would give back the size of the figure
 */
export interface FloorSetting {
  line: BreakdownLine & { floor: FloorInUse };
  spendableCents: number;
}

/** The floor setting of a computed figure, or null when the summary sent no floor in use. */
function floorSetting(totals: KeptTotals, inputs: unknown): FloorSetting | null {
  const floor = floorInUse(inputs);
  if (floor === null) return null;
  return {
    line: { ...breakdownLine(SAFETY_FLOOR_LINE_LABEL, floor.cents), floor },
    spendableCents: totals.spendableCashCents,
  };
}

/**
 * The engine's pick when it is a shortfall in checking with an amount above
 * zero (cover_bills or move_to_checking), or null.
 */
function shortfallPick(
  next: ScreenNextAction | null
): { kind: "cover_bills" | "move_to_checking"; amountCents: number } | null {
  const pick = next === null ? null : next.pick;
  if (
    pick !== null &&
    (pick.kind === "cover_bills" || pick.kind === "move_to_checking") &&
    pick.amountCents !== null &&
    pick.amountCents > 0
  ) {
    return { kind: pick.kind, amountCents: pick.amountCents };
  }
  return null;
}

/**
 * The amount of the engine's pick when it is a move into savings
 * (move_to_emergency) with an amount above zero, or null. Whether the card
 * draws it also depends on the free-to-spend amount (dashboardStatus).
 */
function savingsMoveCents(next: ScreenNextAction | null): number | null {
  const pick = next === null ? null : next.pick;
  if (pick !== null && pick.kind === "move_to_emergency" && pick.amountCents !== null && pick.amountCents > 0) {
    return pick.amountCents;
  }
  return null;
}

/**
 * The keep-back breakdown under the status line, or null when none is drawn:
 * the figure was not computed, the engine does not allow it to be shown, any
 * amount it needs was not sent, the engine picked a shortfall in checking
 * (the card then states the shortfall, which the breakdown does not explain),
 * or the figure is below 0 (its size is not said, and the lines would give it
 * back).
 */
export function keepBreakdown(
  summary: ScreenSummary,
  next: ScreenNextAction | null
): KeepBreakdown | null {
  const s = summary.safeToSpend;
  if (s.status !== "computed" || !summary.coverage.safeToSpendShowable) return null;
  if (s.amountCents === null || s.keepCents === null || s.totals === null) return null;
  if (s.amountCents < 0 || shortfallPick(next) !== null) return null;
  const totals = s.totals;
  const kept: BreakdownLine[] = [];
  for (let i = 0; i < KEPT_PARTS.length; i++) {
    const part = KEPT_PARTS[i];
    const cents = part.cents(totals);
    if (cents === 0 && !part.always) continue;
    const line = breakdownLine(part.label, cents);
    // The floor in use is read from the figure's own inputs, which name its
    // source; without them the line is drawn as before and offers no choice.
    if (part.floor === true) {
      const floor = floorInUse(s.inputs);
      if (floor !== null) line.floor = floor;
    }
    kept.push(line);
  }
  return {
    spendable: breakdownLine("Spendable cash", totals.spendableCashCents),
    approvedMoves:
      totals.pendingMovesCents === 0
        ? null
        : takenAwayLine("Moves you've approved", totals.pendingMovesCents),
    keptBack: takenAwayLine("Kept back", s.keepCents),
    kept,
    result: breakdownLine("Free to spend", s.amountCents),
    note: KEEP_BREAKDOWN_NOTE,
  };
}

/**
 * The status card at the top of the dashboard. Every amount in it is one
 * amount the summary sent, formatted once; nothing is added or taken away.
 *   short     - draw a status dot and `line`; `action` is a link row under it
 *               to where the move can be made
 *   free      - draw a status dot and `line`; `action`, present only when the
 *               engine picked a move into savings whose amount is above zero
 *               and not above the free-to-spend amount, is a link row under
 *               it to where the user can make that move themselves
 *   nothing   - draw a grey dot and `line`, which names no amount; `floor`,
 *               when not null, is what the status line opens to: the safety
 *               floor and the choice of it, and no other amount
 *   held_back - draw a grey dot and `line`, which names no amount
 * `breakdown`, when not null, is what the status line opens to (keepBreakdown).
 */
export type DashboardStatus =
  | { kind: "short"; line: string; action: DashboardLink; breakdown: null }
  | { kind: "free"; line: string; action?: DashboardLink; breakdown: KeepBreakdown | null }
  | { kind: "nothing"; line: string; floor: FloorSetting | null }
  | { kind: "held_back"; line: string };

/**
 * The status, decided in this order:
 *   1. The figure may not be shown (safeToSpendHiddenReason), or the engine
 *      sent no amount: held back, with the sentence for the reason.
 *   2. The engine's pick is a shortfall in checking (cover_bills or
 *      move_to_checking) with an amount above zero: short by that amount,
 *      with the move as the action. It is the one shortfall amount on the
 *      card; the safe-to-spend amount is not drawn beside it.
 *   3. Otherwise the safe-to-spend amount. Below 0, nothing is free to
 *      spend, said with no amount and no action: the figure also keeps back
 *      everyday spending, a buffer and the safety floor, so its size is not
 *      money the user lacks for bills. 0 or more is free to spend, which
 *      carries the engine's move into savings (move_to_emergency) as its
 *      action when the move's amount is above zero and not above the
 *      free-to-spend amount; a larger move would contradict the line above
 *      it, so it is left out, never cut down to fit.
 * The engine picks a shortfall only when it computed the figure, so rule 1
 * never hides a shortfall the figure would have shown.
 *
 * The date is the figure's horizon: "until" the next income date, which the
 * figure does not include, and "through" the month's last day, which it does.
 * The action names no account: the engine sends none to the browser, and it
 * takes a move from savings only from a savings-type account.
 */
export function dashboardStatus(
  view: BankView,
  summary: ScreenSummary,
  next: ScreenNextAction | null
): DashboardStatus {
  const s = summary.safeToSpend;
  const reason = safeToSpendHiddenReason(view, summary);
  if (reason === "banks_not_read") return { kind: "held_back", line: SAFE_TO_SPEND_BANKS_NOT_READ };
  if (reason !== null) return { kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER[reason] };
  if (s.amountCents === null || s.horizon === null || s.totals === null) {
    return { kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER.other };
  }
  const day = formatCalendarDay(s.horizon.to);
  const pick = shortfallPick(next);
  if (pick !== null) {
    const amount = formatCents(pick.amountCents);
    return {
      kind: "short",
      line: `${amount} short by ${day}`,
      action: {
        href: "/money",
        label: pick.kind === "move_to_checking" ? `Move ${amount} from savings` : `Add ${amount} to checking`,
      },
      // The shortfall is bills against the cash in checking; the breakdown
      // of what safe-to-spend keeps back does not explain it.
      breakdown: null,
    };
  }
  const word = s.horizon.rule === "next_income_date" ? "until" : "through";
  if (s.amountCents < 0) {
    return {
      kind: "nothing",
      line: `Nothing free to spend ${word} ${day}`,
      floor: floorSetting(s.totals, s.inputs),
    };
  }
  const breakdown = keepBreakdown(summary, next);
  const line = `${formatCents(s.amountCents)} free to spend ${word} ${day}`;
  const toSavings = savingsMoveCents(next);
  // Compared only: the two amounts come from different parts of the
  // engine's answer, and the card draws neither changed.
  if (toSavings === null || toSavings > s.amountCents) return { kind: "free", line, breakdown };
  return {
    kind: "free",
    line,
    action: { href: "/money", label: `Move ${formatCents(toSavings)} to savings` },
    breakdown,
  };
}

/** One charge coming up: its first letter, name, expected date and amount. */
export interface ComingUpRow {
  key: string;
  initial: string;
  name: string;
  date: string;
  amount: string;
}

/** At most this many charges are listed; the rest are on the money screen. */
export const COMING_UP_ROWS = 3;

/** Without a safe-to-spend horizon, charges this many days ahead are listed. */
export const COMING_UP_DEFAULT_DAYS = 30;

/** A recurring charge's amount as the money screen writes it. */
export function monthlyAmountLabel(monthlyCents: number | null): string {
  return monthlyCents === null ? "Amount unknown" : `${formatCents(monthlyCents)} a month`;
}

/** The first character of a name, upper-cased, kept whole when it is a surrogate pair. */
export function nameInitial(name: string): string {
  const t = name.trim();
  if (t === "") return "?";
  const code = t.charCodeAt(0);
  const first = code >= 0xd800 && code <= 0xdbff && t.length > 1 ? t.slice(0, 2) : t.charAt(0);
  return first.toUpperCase();
}

/** A calendar date (YYYY-MM-DD) plus `days`, on the UTC axis. */
function addDays(isoDate: string, days: number): string {
  const at = new Date(isoDate + "T00:00:00Z").getTime() + days * 86_400_000;
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * Today as a calendar date (YYYY-MM-DD) in `timeZone`, the zone the summary
 * request carried. A zone that is null, or that the browser does not know,
 * reads the day on the UTC calendar.
 */
export function calendarDayIn(at: Date, timeZone: string | null): string {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const part = (type: string) => {
      for (let i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
      return "";
    };
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
  if (timeZone !== null) {
    try {
      return read(timeZone);
    } catch {
      // A zone this browser does not know: the UTC calendar instead.
    }
  }
  return read("UTC");
}

/**
 * The recurring charges expected from today to the end of the safe-to-spend
 * horizon, by date, at most COMING_UP_ROWS. Only the period is decided here;
 * no amount is added up.
 *   - A charge is listed only with a date the engine expected that has not
 *     passed (recurringDateLine is "date" and the charge is not past due).
 *   - The period ends at the horizon: before the next income date, which the
 *     figure does not include, and on the month's last day, which it does.
 *     With no horizon (the figure held back) it ends COMING_UP_DEFAULT_DAYS
 *     after today.
 *   - Charges on the same day keep the money screen's order.
 * null when no charge falls in the period; comingUpEmpty says why. `total` is the number of
 * recurring charges the money screen lists.
 */
export function comingUp(
  summary: ScreenSummary,
  today: string
): { rows: ComingUpRow[]; total: number; allLabel: string } | null {
  const horizon = summary.safeToSpend.horizon;
  const end = horizon === null ? addDays(today, COMING_UP_DEFAULT_DAYS) : horizon.to;
  const endIncluded = horizon === null || horizon.rule !== "next_income_date";
  const items = summary.recurring.items.filter((item) => {
    if (recurringDateLine(item) !== "date" || item.pastDue || item.nextDate === null) return false;
    if (item.nextDate < today) return false;
    return endIncluded ? item.nextDate <= end : item.nextDate < end;
  });
  if (items.length === 0) return null;
  const ordered = items.slice().sort((a, b) => {
    const da = a.nextDate as string;
    const db = b.nextDate as string;
    return da < db ? -1 : da > db ? 1 : compareRecurringItems(a, b);
  });
  const total = summary.recurring.items.length;
  return {
    rows: ordered.slice(0, COMING_UP_ROWS).map((item) => ({
      key: item.streamId,
      initial: nameInitial(item.label),
      name: item.label,
      date: formatCalendarDay(item.nextDate as string),
      amount: monthlyAmountLabel(item.monthlyCents),
    })),
    total,
    allLabel: allInMoneyLabel(total),
  };
}

function allInMoneyLabel(total: number): string {
  return `All ${total} in Money`;
}

/**
 * Why comingUp listed nothing, told apart the way the money screen's spend
 * tab tells its recurring list apart (moneyView's spendTab):
 *   unknown  - the recurring total is unknown: the charges could not be told
 *              yet, which is not the same as having none
 *   none     - the total is known and no recurring charge was found
 *   not_soon - charges were found, but comingUp listed none of them;
 *              `allLabel` is the same link text comingUp gives
 * Meant for a summary comingUp returned null for; it does not look at dates.
 * So not_soon covers every reason comingUp leaves a charge out: a date after
 * the period, a date that has passed, no expected date, a payment pending or
 * already taken as made. A sentence drawn for it must hold in each of them.
 */
export function comingUpEmpty(
  summary: ScreenSummary
): { kind: "unknown" } | { kind: "none" } | { kind: "not_soon"; allLabel: string } {
  const recurring = summary.recurring;
  if (recurring.totalMonthlyCents === null) return { kind: "unknown" };
  if (recurring.items.length === 0) return { kind: "none" };
  return { kind: "not_soon", allLabel: allInMoneyLabel(recurring.items.length) };
}
