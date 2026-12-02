// =============================================================================
// What the dashboard draws, decided from one load of the finance summary.
//
// Pure: the page passes in what it holds and lays out what comes back. Every
// sentence and every amount comes from bankSummaryView and planView; nothing
// here formats an amount or adds one up. The rules, executed by
// dashboardView.test.ts:
//   - While loading, after a failed load and with no bank connected, no
//     amount is drawn anywhere, and a failed load is one fixed sentence, never
//     text from the server.
//   - The status card is dashboardStatus's: one amount the summary sent, in
//     one of three states.
//   - The charges coming up are comingUp's, over the figure's period, counted
//     from today on the calendar of the zone the request carried.
//   - The update line is counted in that zone too, the same rule as Money and
//     Plan (connectionsUpdatedLine). A bank that needs signing in again adds
//     one Reconnect link to that line, whatever the status says, and to the
//     sentence drawn when no bank could be read.
//   - What the user owns and owes is the Plan screen's figure, from the same
//     function (planNetWorth), as one number (netWorthFigure).
// =============================================================================

import {
  DASHBOARD_RECONNECT,
  calendarDayIn,
  comingUp,
  connectionsUpdatedLine,
  dashboardStatus,
  type BankView,
  type ComingUpRow,
  type DashboardLink,
  type DashboardStatus,
  type ScreenNextAction,
  type ScreenSummaryResponse,
} from "@/lib/bankSummaryView";
import { netWorthFigure, planNetWorth, type NetWorthFigure, type PlanAccount } from "@/lib/planView";

export const DASHBOARD_LOADING = "Loading your bank data...";
/** The same sentence Money draws for a failed load (moneyView's MONEY_LOAD_FAILED). */
export const DASHBOARD_NOT_READ = "We couldn't read any of your banks just now.";
export const DASHBOARD_NO_CONNECTION =
  "Connect a bank to see what you can spend and what you own and owe.";
export const DASHBOARD_CONNECT_LINK: DashboardLink = { href: "/money", label: "Go to Money" };
export const COMING_UP_TITLE = "Coming up";

/**
 *   loading     - draw `line`, no amount
 *   none        - no bank connected: draw `line` and `link`, no amount
 *   unavailable - the load failed, or no bank could be read: draw `line`
 *                 and its Reconnect link when not null, no amount
 *   ready       - draw the update line with its Reconnect link, the status
 *                 card, the charges coming up and the net worth, each that
 *                 is not null
 * Only unavailable and ready carry a Reconnect link: while loading and with
 * no bank connected there is no bank to sign in to again.
 */
export type DashboardMoney =
  | { kind: "loading"; line: string }
  | { kind: "none"; line: string; link: DashboardLink }
  | {
      kind: "unavailable";
      line: string;
      /** Drawn beside the sentence while a bank needs signing in again. */
      reconnect: DashboardLink | null;
    }
  | {
      kind: "ready";
      /** How fresh the figures are; null when no bank was read. */
      updated: string | null;
      /** Drawn at the end of the update line while a bank needs signing in again. */
      reconnect: DashboardLink | null;
      status: DashboardStatus;
      comingUp: { rows: ComingUpRow[]; allLabel: string; href: string } | null;
      netWorth: NetWorthFigure;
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

export function dashboardMoney(input: DashboardInput): DashboardMoney {
  const { view, response } = input;
  if (view.figures === "loading") return { kind: "loading", line: DASHBOARD_LOADING };
  if (view.figures === "none") {
    return { kind: "none", line: DASHBOARD_NO_CONNECTION, link: DASHBOARD_CONNECT_LINK };
  }
  // A failed load lists no action, so this is null then; a load where no bank
  // could be read still lists the banks that need signing in again.
  const reconnect = view.actions.some((a) => a.kind === "relink") ? DASHBOARD_RECONNECT : null;
  if (view.figures !== "ready" || response === null || response.summary === null) {
    return { kind: "unavailable", line: DASHBOARD_NOT_READ, reconnect };
  }
  const summary = response.summary;
  const coming = comingUp(summary, calendarDayIn(input.now, input.timeZone));
  return {
    kind: "ready",
    updated: connectionsUpdatedLine(response.connections, input.timeZone),
    reconnect,
    status: dashboardStatus(view, summary, input.nextAction),
    comingUp: coming === null ? null : { rows: coming.rows, allLabel: coming.allLabel, href: "/money" },
    netWorth: netWorthFigure(planNetWorth(response.connections, input.planAccounts, summary)),
  };
}
