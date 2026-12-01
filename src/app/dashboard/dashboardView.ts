// =============================================================================
// What the dashboard draws, decided from one load of the finance summary.
//
// Pure: the page passes in what it holds and lays out what comes back. Every
// sentence and every amount comes from bankSummaryView and planView; nothing
// here formats an amount or adds one up. The rules, executed by
// dashboardView.test.ts:
//   - While loading, after a failed load and with no bank connected, no
//     amount is drawn anywhere.
//   - The safe-to-spend sentence is drawn only with an amount the engine
//     sent (safeToSpendView).
//   - The next step carries at most one link, and a link only goes
//     somewhere (nextStepLink).
//   - The update line is counted in the time zone the summary request
//     carried, the same rule as Money and Plan (connectionsUpdatedLine).
//   - What the user owns and owes is the Plan screen's figure, from the same
//     functions (planNetWorth, netWorthView).
// =============================================================================

import {
  connectionsUpdatedLine,
  nextActionCard,
  nextStepLink,
  safeToSpendView,
  type BankView,
  type NextStepLink,
  type SafeToSpendView,
  type ScreenNextAction,
  type ScreenSummaryResponse,
} from "@/lib/bankSummaryView";
import { netWorthView, planNetWorth, type NetWorthView, type PlanAccount } from "@/lib/planView";

export const DASHBOARD_LOADING = "Loading your bank data...";
export const DASHBOARD_NOT_READ = "We couldn't read any of your banks just now.";
export const DASHBOARD_NO_CONNECTION =
  "Connect a bank to see what you can spend and what you own and owe.";
export const DASHBOARD_CONNECT_LINK: NextStepLink = { href: "/money", label: "Go to Money" };

/** Today in the browser's own calendar, as the page title: "Tuesday, December 1". */
export function todayHeading(now: Date): string {
  return now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

export interface DashboardNextStep {
  text: string;
  link: NextStepLink | null;
}

/**
 *   loading     - draw `line`, no amount
 *   none        - no bank connected: draw `line` and `link`, no amount
 *   unavailable - the load failed: draw `line`, no amount
 *   ready       - draw each part that is not null or hidden
 */
export type DashboardMoney =
  | { kind: "loading"; line: string }
  | { kind: "none"; line: string; link: NextStepLink }
  | { kind: "unavailable"; line: string }
  | {
      kind: "ready";
      nextStep: DashboardNextStep | null;
      spend: SafeToSpendView;
      /** How fresh the figures are; null when no bank was read. */
      updated: string | null;
      netWorth: NetWorthView;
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
  /** The text the failed load ended with, if any. */
  error: string | null;
}

export function dashboardMoney(input: DashboardInput): DashboardMoney {
  const { view, response } = input;
  if (view.figures === "loading") return { kind: "loading", line: DASHBOARD_LOADING };
  if (view.figures === "none") {
    return { kind: "none", line: DASHBOARD_NO_CONNECTION, link: DASHBOARD_CONNECT_LINK };
  }
  if (view.figures !== "ready" || response === null || response.summary === null) {
    return { kind: "unavailable", line: input.error ?? DASHBOARD_NOT_READ };
  }
  const summary = response.summary;
  const card = nextActionCard(view, summary, input.nextAction);
  return {
    kind: "ready",
    nextStep:
      card.kind === "line" ? { text: card.text, link: nextStepLink(card, input.nextAction) } : null,
    spend: safeToSpendView(view, summary),
    updated: connectionsUpdatedLine(response.connections, input.timeZone),
    netWorth: netWorthView(planNetWorth(response.connections, input.planAccounts, summary)),
  };
}
