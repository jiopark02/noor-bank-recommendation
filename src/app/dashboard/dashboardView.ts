// =============================================================================
// What the dashboard draws, decided from one load of the finance summary.
//
// Pure: the page passes in what it holds and lays out what comes back. Every
// sentence and every amount comes from bankSummaryView and planView or from
// the sentences below; nothing here formats an amount or adds one up. The
// rules, executed by dashboardView.test.ts and dashboardEmptyFrames.test.ts:
//   - While loading, after a failed load and with no bank connected, no
//     amount is drawn anywhere, and a failed load is one fixed sentence, never
//     text from the server.
//   - The Coming up and Net worth blocks are answered in every state, so the
//     page draws their frames and titles whether or not there is data. An
//     empty block says what is missing; while loading it is blank. With no
//     bank connected only the status card says how to connect one, and the
//     two blocks share one short sentence, so the ask is not repeated.
//   - The status card is dashboardStatus's: one amount the summary sent and
//     the breakdown it may open to, every amount in it one the summary sent;
//     or a sentence with no amount, when nothing is free to spend (it then
//     opens to the safety floor alone) or the figure is held back.
//   - The charges coming up are comingUp's, over the figure's period, counted
//     from today on the calendar of the zone the request carried. When it
//     lists none, comingUpEmpty says whether there are none, none listed
//     (whatever the reason), or none known yet, and each has its own
//     sentence. When the figures leave a bank out, the block also draws
//     Money's note naming it (comingUpMissingNote), with rows or without.
//   - The update line is counted in that zone too, the same rule as Money and
//     Plan (connectionsUpdatedLine). A bank that needs signing in again adds
//     one Reconnect link to that line, whatever the status says, and to the
//     sentence drawn when no bank could be read.
//   - A bank that was not read for a cause the summary gives is told by that
//     cause's sentence (unreadCauseNotes): under the update line when other
//     banks were read, and in place of the sentence for no bank read when
//     every bank has such a cause.
//   - What the user owns and owes is the Plan screen's figure, from the same
//     function (planNetWorth), as one number (netWorthFigure). When that
//     figure has no line to draw, a sentence here says why, and the accounts
//     left out of it are still listed.
// =============================================================================

import {
  DASHBOARD_RECONNECT,
  calendarDayIn,
  comingUp,
  comingUpEmpty,
  connectionsUpdatedLine,
  dashboardStatus,
  missingBanksNote,
  unreadCauseNotes,
  type BankView,
  type ComingUpRow,
  type DashboardLink,
  type DashboardStatus,
  type ScreenNextAction,
  type ScreenSummaryResponse,
} from "@/lib/bankSummaryView";
import {
  NET_WORTH_LABEL,
  netWorthFigure,
  planNetWorth,
  type NetWorthFigure,
  type PlanAccount,
} from "@/lib/planView";

export const DASHBOARD_LOADING = "Loading your bank data...";
/** The same sentence Money draws for a failed load (moneyView's MONEY_LOAD_FAILED). */
export const DASHBOARD_NOT_READ = "We couldn't read any of your banks just now.";
export const DASHBOARD_NO_CONNECTION =
  "Connect a bank to see what you can spend and what you own and owe.";
export const DASHBOARD_CONNECT_LINK: DashboardLink = { href: "/money", label: "Go to Money" };
export const COMING_UP_TITLE = "Coming up";
/** The Net worth block's title, drawn in every state. */
export const NET_WORTH_TITLE = NET_WORTH_LABEL;

/**
 * The Coming up and Net worth blocks with no bank connected. One short
 * sentence for both: the status card above already asks for a bank and links
 * to Money, and each block's title says what will show up. The plan screen's
 * blocks say the same with no bank connected.
 */
export const BLOCK_NO_CONNECTION = "Shows up once a bank is connected.";
export const COMING_UP_NO_CONNECTION = BLOCK_NO_CONNECTION;
export const COMING_UP_NOT_READ = "We couldn't read your recurring charges just now.";
export const COMING_UP_UNKNOWN =
  "We can't tell your recurring charges yet; they show up once your bank has enough history.";
export const COMING_UP_NONE = "No recurring charges found in your bank history.";
/**
 * comingUpEmpty's not_soon: true whether the charges fall after the period,
 * are past due, have no expected date, or are pending or paid. It names no
 * period, since the screen may show none.
 */
export const COMING_UP_NOT_SOON = "None of your recurring charges has a date coming up soon.";

export const NET_WORTH_NO_CONNECTION = BLOCK_NO_CONNECTION;
export const NET_WORTH_NOT_READ = "We couldn't read what you own and owe just now.";
export const NET_WORTH_NONE_COUNTED =
  "We have no account to count yet; connect a checking, savings, card, loan or investment account in Money.";
export const NET_WORTH_BANKS_NOT_READ =
  "We couldn't read every bank, so this can't be added up yet; check your banks in Money.";

/**
 * What the Coming up block draws under its title:
 *   rows  - the charges, then `allLabel` linking to `href`
 *   line  - one sentence saying what is missing, then `link` when not null
 *   blank - nothing (while loading)
 */
export type ComingUpBlock =
  | { kind: "rows"; rows: ComingUpRow[]; allLabel: string; href: string }
  | { kind: "line"; line: string; link: DashboardLink | null }
  | { kind: "blank" };

/**
 * What the Net worth block draws under its title: netWorthFigure's amount or
 * lines, each followed by its `notCounted` lines, or nothing (blank, while
 * loading). Never hidden: a figure with nothing to draw is given a sentence.
 */
export type NetWorthBlock = Exclude<NetWorthFigure, { kind: "hidden" }> | { kind: "blank" };

/**
 *   loading     - draw `line`, no amount
 *   none        - no bank connected: draw `line` and `link`, no amount
 *   unavailable - the load failed, or no bank could be read: draw `line`
 *                 and its Reconnect link when not null, no amount
 *   ready       - draw the update line with its Reconnect link, each of
 *                 `notes` under it, and the status card
 * Every kind carries `comingUp` and `netWorth`, drawn in their own frames
 * under the status. Only unavailable and ready carry a Reconnect link: while
 * loading and with no bank connected there is no bank to sign in to again.
 */
export type DashboardMoney =
  | { kind: "loading"; line: string; comingUp: ComingUpBlock; netWorth: NetWorthBlock }
  | { kind: "none"; line: string; link: DashboardLink; comingUp: ComingUpBlock; netWorth: NetWorthBlock }
  | {
      kind: "unavailable";
      line: string;
      /** Drawn beside the sentence while a bank needs signing in again. */
      reconnect: DashboardLink | null;
      comingUp: ComingUpBlock;
      netWorth: NetWorthBlock;
    }
  | {
      kind: "ready";
      /** How fresh the figures are; null when no bank was read. */
      updated: string | null;
      /** Drawn at the end of the update line while a bank needs signing in again. */
      reconnect: DashboardLink | null;
      /** Why some banks were not read, one sentence per cause; usually empty. */
      notes: string[];
      status: DashboardStatus;
      comingUp: ComingUpBlock;
      netWorth: NetWorthBlock;
    };

export interface DashboardInput {
  view: BankView;
  /** The summary answer of this load; null until one arrives. */
  response: ScreenSummaryResponse | null;
  /** The same answer's account list (parsePlanAccounts); null when it did not fit. */
  planAccounts: PlanAccount[] | null;
  nextAction: ScreenNextAction | null;
  /** The time zone the summary request carried. */
  timeZone: string | null;
  /** When the screen is drawn; the charges coming up are counted from its day. */
  now: Date;
}

function comingUpSays(line: string): ComingUpBlock {
  return { kind: "line", line, link: null };
}

/**
 * What is said when no figure could be drawn: DASHBOARD_NOT_READ, or the
 * causes' own sentences when banks answered and every one has a cause. A
 * failed load lists no action, so it is always DASHBOARD_NOT_READ.
 */
function notReadLine(view: BankView, response: ScreenSummaryResponse | null): string {
  if (view.actions.length === 0 || response === null) return DASHBOARD_NOT_READ;
  const { notes, others } = unreadCauseNotes(response.connections);
  return notes.length > 0 && others.length === 0 ? notes.join(" ") : DASHBOARD_NOT_READ;
}

function netWorthSays(line: string, notCounted: string[] = []): NetWorthBlock {
  return { kind: "lines", lines: [line], notCounted };
}

export function dashboardMoney(input: DashboardInput): DashboardMoney {
  const { view, response } = input;
  if (view.figures === "loading") {
    return { kind: "loading", line: DASHBOARD_LOADING, comingUp: { kind: "blank" }, netWorth: { kind: "blank" } };
  }
  if (view.figures === "none") {
    return {
      kind: "none",
      line: DASHBOARD_NO_CONNECTION,
      link: DASHBOARD_CONNECT_LINK,
      comingUp: comingUpSays(COMING_UP_NO_CONNECTION),
      netWorth: netWorthSays(NET_WORTH_NO_CONNECTION),
    };
  }
  // A failed load lists no action, so this is null then; a load where no bank
  // could be read still lists the banks that need signing in again.
  const reconnect = view.actions.some((a) => a.kind === "relink") ? DASHBOARD_RECONNECT : null;
  if (view.figures !== "ready" || response === null || response.summary === null) {
    return {
      kind: "unavailable",
      line: notReadLine(view, response),
      reconnect,
      comingUp: comingUpSays(COMING_UP_NOT_READ),
      netWorth: netWorthSays(NET_WORTH_NOT_READ),
    };
  }
  const summary = response.summary;
  const coming = comingUp(summary, calendarDayIn(input.now, input.timeZone));
  const worth = planNetWorth(response.connections, input.planAccounts, summary);
  const figure = netWorthFigure(worth);
  return {
    kind: "ready",
    updated: connectionsUpdatedLine(response.connections, input.timeZone),
    reconnect,
    notes: unreadCauseNotes(response.connections).notes,
    status: dashboardStatus(view, summary, input.nextAction),
    comingUp:
      coming === null
        ? comingUpLine(comingUpEmpty(summary))
        : { kind: "rows", rows: coming.rows, allLabel: coming.allLabel, href: "/money" },
    // A figure with nothing to draw is either no account to count or only
    // banks that were not read; planNetWorth's kind tells which.
    netWorth:
      figure.kind !== "hidden"
        ? figure
        : netWorthSays(worth.kind === "empty" ? NET_WORTH_NONE_COUNTED : NET_WORTH_BANKS_NOT_READ, figure.notCounted),
  };
}

/**
 * The line drawn in the Coming up block under its rows or its sentence when
 * the figures leave a bank out: Money's own note (missingBanksNote), under the
 * same rule Money follows, which draws it whenever the figures are ready
 * whether or not there are rows. null in every other state, and when every
 * bank was read.
 */
export function comingUpMissingNote(money: DashboardMoney, view: BankView): string | null {
  if (money.kind !== "ready" || money.comingUp.kind === "blank") return null;
  return missingBanksNote(view.missingFrom);
}

function comingUpLine(empty: ReturnType<typeof comingUpEmpty>): ComingUpBlock {
  if (empty.kind === "unknown") return comingUpSays(COMING_UP_UNKNOWN);
  if (empty.kind === "none") return comingUpSays(COMING_UP_NONE);
  return { kind: "line", line: COMING_UP_NOT_SOON, link: { href: "/money", label: empty.allLabel } };
}
