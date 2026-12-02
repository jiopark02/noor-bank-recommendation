// =============================================================================
// What the money screen's four tabs show, from one finance summary.
//
// Pure: it imports only the shared summary and plan modules. Every sentence
// and every amount string the tabs draw is written here, so these rules are
// executed by tests rather than read from page source:
//   - No tab draws a dollar amount unless the figures are ready; with no bank
//     connected a tab says so in words, never with $0.
//   - A failed load is one fixed sentence; what the server said is not drawn.
//   - Accounts are grouped, and what the user owns and owes is added up, by
//     the plan's own rules (planView), so the two screens never disagree.
//   - Cash flow reads the summary's insights only: the monthly averages over
//     full months, regular deposits and other income. It never reads the
//     display window's figures, and it is never an empty tab.
//   - Dates are written "Nov 27" everywhere on the screen.
// =============================================================================

import {
  DISPLAY_WINDOW_LABEL,
  PAYMENT_PENDING_LABEL,
  TRANSACTIONS_UNAVAILABLE,
  connectionsUpdatedLine,
  formatCalendarDay,
  formatCents,
  formatCentsOrDash,
  formatMonthlyOrUnknown,
  formatSpending,
  isNoActiveConnectionMessage,
  missingBanksNote,
  recurringDateLine,
  summaryPeriodNote,
  transactionCategoryLabel,
  transactionListView,
  utilizationPercent,
  type BankView,
  type MoneyDisplayState,
  type ScreenInsights,
  type ScreenSummary,
  type ScreenSummaryResponse,
  type ScreenTransaction,
} from "@/lib/bankSummaryView";
import {
  NET_WORTH_UNAVAILABLE,
  NOT_ENOUGH_HISTORY,
  OVERDRAWN_LABEL,
  PLAN_DATA_PROBLEM_NOTE,
  netWorthMissingLines,
  netWorthView,
  planAccountGroups,
  planNetWorth,
  planSpendingChart,
  sectionView,
  type NetWorthView,
  type SpendingChart,
  type PlanAccount,
  type PlanAccountGroupKey,
} from "@/lib/planView";

// ---- sentences ---------------------------------------------------------------

export const MONEY_LOAD_FAILED = "We couldn't read any of your banks just now.";
export const MONEY_NO_CONNECTION = "Connect a bank to see your money.";
export const CASH_FLOW_NOT_COUNTED =
  "Moves between your own accounts and card payments aren't counted as spending, and refunds are already taken off.";
/**
 * The monthly averages are not applicable when every bank was read and
 * nothing counted as income over the months counted (the engine's
 * no_income). Money moved between the user's own accounts and refunds are
 * not income, so the sentence does not say that no money came in.
 */
export const CASH_FLOW_NO_INCOME =
  "We didn't find income in these accounts over the last few full months, so there's no monthly average yet. If your pay goes to another bank, connecting it fills this in.";
export const RATES_NOT_AVAILABLE = "Rates, minimum payments and due dates aren't available yet.";
export const NO_DEBT_LINKED = "No credit cards or loans are linked.";
export const RECURRING_UNKNOWN = "We couldn't read your recurring charges yet.";
export const RECURRING_UNKNOWN_HINT = "Recurring charges show up once your bank has enough history.";
export const RECURRING_NONE = "No recurring charges found.";
/** The months card interest is counted over; a card counted over any other span gets no line. */
export const CARD_INTEREST_MONTHS = 3;

// ---- the screen around the tabs -------------------------------------------------

/**
 * The box shown when the figures could not be loaded: one fixed sentence,
 * whatever the server or the browser said, so a 401's "Unauthorized" never
 * reaches the screen. null when the figures did load, and when the answer was
 * that no bank is connected (that is not a failure).
 */
export function moneyLoadFailedLine(figures: MoneyDisplayState, error: string | null): string | null {
  if (figures !== "unavailable") return null;
  return isNoActiveConnectionMessage(error) ? null : MONEY_LOAD_FAILED;
}

/** The line under the header saying how fresh the figures are; null unless they are ready. */
export function moneyUpdatedLine(
  view: BankView,
  response: ScreenSummaryResponse | null,
  timeZone: string | null
): string | null {
  if (view.figures !== "ready" || response === null) return null;
  return connectionsUpdatedLine(response.connections, timeZone);
}

/**
 *   loading     - no answer yet: draw a loading mark, no amount
 *   none        - no bank connected: draw `line`, no amount
 *   unavailable - the load failed: draw nothing; the screen's box says so
 *   ready       - draw `value`
 */
export type TabView<T> =
  | { kind: "loading" }
  | { kind: "none"; line: string }
  | { kind: "unavailable" }
  | { kind: "ready"; value: T };

function tabOf<T>(
  view: BankView,
  response: ScreenSummaryResponse | null,
  build: (response: ScreenSummaryResponse, summary: ScreenSummary) => T
): TabView<T> {
  if (view.figures === "loading") return { kind: "loading" };
  if (view.figures === "none") return { kind: "none", line: MONEY_NO_CONNECTION };
  if (view.figures !== "ready" || response === null || response.summary === null) {
    return { kind: "unavailable" };
  }
  return { kind: "ready", value: build(response, response.summary) };
}

type ScreenAccount = ScreenSummaryResponse["accounts"][number];

function screenAccountOf(response: ScreenSummaryResponse, accountId: string): ScreenAccount | null {
  for (let i = 0; i < response.accounts.length; i++) {
    if (response.accounts[i].accountId === accountId) return response.accounts[i];
  }
  return null;
}

/** "Chase, ending in 1234": the bank and the last digits, with a comma. */
function accountDetail(account: { institutionName: string | null; mask: string | null }): string | null {
  const bank = account.institutionName !== null && account.institutionName.trim() !== "" ? account.institutionName : null;
  const mask = account.mask !== null && account.mask.trim() !== "" ? `ending in ${account.mask}` : null;
  if (bank !== null && mask !== null) return `${bank}, ${mask}`;
  return bank ?? mask;
}

/** "32% of the $5,000.00 limit", from the engine's ratio; null when either part is unknown. */
export function cardLimitLine(summary: ScreenSummary, account: ScreenAccount | null): string | null {
  if (account === null || account.limitCents === null) return null;
  const percent = utilizationPercent(summary, account.accountId);
  if (percent === null) return null;
  return `${percent}% of the ${formatCents(account.limitCents)} limit`;
}

// ---- Accounts -------------------------------------------------------------------

export interface AccountRow {
  id: string;
  name: string;
  detail: string | null;
  /** The balance, or "Overdrawn by $X" for a checking or savings account below zero. */
  amount: string;
  /** A second line: what is available, or how much of a card's limit is used. */
  note: string | null;
}

export interface AccountGroupView {
  key: PlanAccountGroupKey;
  title: string;
  /** The group's figure as the total added it up; null when no total was added up. */
  total: string | null;
  rows: AccountRow[];
}

export interface AccountsTabValue {
  netWorth: NetWorthView;
  groups: AccountGroupView[];
}

/**
 * The accounts tab: what the user owns and owes, as the plan screen says it,
 * then the accounts in the plan's four groups. An overdrawn account is listed
 * with cash and named overdrawn; the cash total is the plan's cash, which
 * leaves it out. `planAccounts` null (an account list that did not fit its
 * fields) draws the plan's unavailable line and no group.
 */
export function accountsTab(
  view: BankView,
  response: ScreenSummaryResponse | null,
  planAccounts: PlanAccount[] | null
): TabView<AccountsTabValue> {
  return tabOf(view, response, (r, summary) => {
    const worth = planNetWorth(r.connections, planAccounts, summary);
    const netWorth = netWorthView(worth);
    if (planAccounts === null) return { netWorth, groups: [] };
    const grouped = planAccountGroups(planAccounts, worth);
    const groups = grouped.groups.map(
      (g): AccountGroupView => ({
        key: g.key,
        title: g.label,
        total: g.totalCents === null ? null : formatCents(g.totalCents),
        rows: g.accounts.map(({ account, overdrawn }): AccountRow => {
          const screen = screenAccountOf(r, account.accountId);
          let note: string | null = null;
          if (g.key === "credit_cards") {
            note = cardLimitLine(summary, screen);
          } else if (g.key === "cash" && !overdrawn && screen !== null && screen.availableCents !== null) {
            note = `${formatCents(screen.availableCents)} available`;
          }
          return {
            id: account.accountId,
            name: account.name,
            detail: accountDetail(account),
            amount:
              overdrawn && account.currentCents !== null
                ? `Overdrawn by ${formatCents(-account.currentCents)}`
                : formatCentsOrDash(account.currentCents),
            note,
          };
        }),
      })
    );
    return { netWorth, groups };
  });
}

// ---- Cash flow -------------------------------------------------------------------

export interface CashFlowTabValue {
  /** Never empty. */
  lines: string[];
}

type Average = NonNullable<ScreenInsights["monthlyFlow"]["average"]["value"]>;

function averageLines(average: Average): string[] {
  const n = average.months.length;
  if (n === 0) return [NOT_ENOUGH_HISTORY];
  const over = n === 1 ? "Over the last month" : `Over the last ${n} months`;
  const each = n === 1 ? "" : " each month";
  const income = formatCents(average.incomeCents);
  const lines: string[] = [];
  if (average.spendingCents < 0) {
    // Refunds above spending: no negative amount is written out.
    lines.push(`${over}, ${income} came in${each}, and refunds came to more than spending.`);
  } else {
    lines.push(`${over}, ${income} came in${each} and ${formatCents(average.spendingCents)} went out.`);
  }
  lines.push(
    average.surplusCents >= 0
      ? `${formatCents(average.surplusCents)} was left over${each}.`
      : `${formatCents(-average.surplusCents)} more went out than came in${each}.`
  );
  return lines;
}

/**
 * The cash flow tab, from the insights only. The monthly averages decide the
 * tab: their value gives the sentences, not enough history and a data
 * problem give one line each, and not applicable (no income found) gives
 * CASH_FLOW_NO_INCOME, so the tab is never empty. Regular deposits and other
 * income add a line each when they have a value; the median of other income
 * is not shown, and other income that tops out at or below zero has no line.
 */
export function cashFlowTab(view: BankView, insights: ScreenInsights | null): TabView<CashFlowTabValue> {
  if (view.figures === "loading") return { kind: "loading" };
  if (view.figures === "none") return { kind: "none", line: MONEY_NO_CONNECTION };
  if (view.figures !== "ready") return { kind: "unavailable" };
  if (insights === null) return { kind: "ready", value: { lines: [PLAN_DATA_PROBLEM_NOTE] } };

  const flow = insights.monthlyFlow;
  const average = sectionView(flow.average);
  if (average.kind === "not_enough_history") return { kind: "ready", value: { lines: [NOT_ENOUGH_HISTORY] } };
  if (average.kind === "data_problem") return { kind: "ready", value: { lines: [PLAN_DATA_PROBLEM_NOTE] } };
  if (average.kind === "hidden") return { kind: "ready", value: { lines: [CASH_FLOW_NO_INCOME] } };

  const lines = averageLines(average.value);
  if (average.value.months.length === 0) return { kind: "ready", value: { lines } };

  const regular = flow.regularIncome.value;
  if (regular !== null && regular.monthlyCents > 0) {
    lines.push(`${formatCents(regular.monthlyCents)} a month came from regular deposits.`);
  }
  const other = flow.irregularIncome.value;
  if (other !== null && other.highCents > 0) {
    lines.push(
      other.lowCents > 0
        ? `Other income was usually between ${formatCents(other.lowCents)} and ${formatCents(other.highCents)} a month.`
        : `Other income was usually up to ${formatCents(other.highCents)} a month.`
    );
  }
  lines.push(CASH_FLOW_NOT_COUNTED);
  return { kind: "ready", value: { lines } };
}

// ---- Spend -----------------------------------------------------------------------

export interface RecurringRow {
  id: string;
  label: string;
  amount: string;
  /** The expected date, the pending label, or nothing (recurringRowDateLine). */
  dateLine: string | null;
}

export interface TransactionRow {
  key: string;
  name: string;
  /** The date, the category and whether it is pending, joined with commas. */
  detail: string;
  amount: string;
}

export interface SpendTabValue {
  windowLabel: string;
  missingNote: string | null;
  periodNote: string | null;
  recurring:
    | { kind: "unknown"; lines: string[] }
    | { kind: "none"; line: string }
    | { kind: "items"; total: string; items: RecurringRow[] };
  transactions: { kind: "rows"; rows: TransactionRow[] } | { kind: "unavailable"; line: string };
}

/**
 * The line under a recurring charge. Which line it is, if any, is decided by
 * recurringDateLine only; a date that has passed is not called the next one.
 */
export function recurringRowDateLine(
  item: Parameters<typeof recurringDateLine>[0] & { pastDue: boolean }
): string | null {
  const line = recurringDateLine(item);
  if (line === "pending") return PAYMENT_PENDING_LABEL;
  if (line === "date" && item.nextDate !== null) {
    return `${item.pastDue ? "Was expected " : "Next expected "}${formatCalendarDay(item.nextDate)}`;
  }
  return null;
}

function transactionRow(txn: ScreenTransaction): TransactionRow {
  const parts = [formatCalendarDay(txn.date)];
  const category = transactionCategoryLabel(txn);
  if (category !== null) parts.push(category);
  if (txn.pending) parts.push("Pending");
  return {
    key: `${txn.accountId}:${txn.transactionId}`,
    name: txn.merchantName || txn.name,
    detail: parts.join(", "),
    amount: formatSpending(txn.amountCents),
  };
}

/**
 * The spend tab: recurring charges, in the summary's order, and the display
 * window's transactions. Unknown recurring charges are said in words, never
 * $0. A list that could not be read says so; it is never drawn as empty.
 */
export function spendTab(
  view: BankView,
  response: ScreenSummaryResponse | null,
  list: ScreenTransaction[] | null
): TabView<SpendTabValue> {
  return tabOf(view, response, (r, summary) => {
    const recurring = summary.recurring;
    const listView = transactionListView(view, list);
    return {
      windowLabel: DISPLAY_WINDOW_LABEL,
      missingNote: missingBanksNote(view.missingFrom),
      periodNote: summaryPeriodNote(view, r),
      recurring:
        recurring.totalMonthlyCents === null
          ? { kind: "unknown", lines: [RECURRING_UNKNOWN, RECURRING_UNKNOWN_HINT] }
          : recurring.items.length === 0
            ? { kind: "none", line: RECURRING_NONE }
            : {
                kind: "items",
                total: `${formatMonthlyOrUnknown(recurring.totalMonthlyCents)} a month`,
                items: recurring.items.map(
                  (item): RecurringRow => ({
                    id: item.streamId,
                    label: item.label,
                    amount:
                      item.monthlyCents === null ? "Amount unknown" : `${formatCents(item.monthlyCents)} a month`,
                    dateLine: recurringRowDateLine(item),
                  })
                ),
              },
      transactions:
        listView.kind === "rows"
          ? { kind: "rows", rows: listView.rows.map(transactionRow) }
          : { kind: "unavailable", line: TRANSACTIONS_UNAVAILABLE },
    };
  });
}

/**
 * The monthly spending chart at the top of the spend tab: the plan screen's
 * chart (planSpendingChart) over the same insights, unchanged. The tab draws
 * it only with rows, or with the sentence that there is not enough history
 * yet; any other kind draws nothing.
 */
export function spendChart(insights: ScreenInsights | null): SpendingChart {
  return planSpendingChart(insights);
}

// ---- Debt ------------------------------------------------------------------------

export interface DebtRow {
  id: string;
  name: string;
  detail: string | null;
  amount: string;
  /** Lines under the amount: a card's limit used and its interest. */
  notes: string[];
}

export interface DebtTabValue {
  /**
   * What the user owes in total, or what keeps it from being added up. Empty
   * only when a total was added up, it is zero, and emptyLine is set; a reason
   * the total is missing stays beside emptyLine.
   */
  totalLines: string[];
  cards: DebtRow[];
  loans: DebtRow[];
  overdrawn: { title: string; rows: DebtRow[] } | null;
  /** Said once when any card or loan is listed; null otherwise. */
  ratesLine: string | null;
  /** Said when nothing owed is linked at all. */
  emptyLine: string | null;
}

/**
 * The interest line for one card, from the insights' card interest over the
 * last three full months. A card counted over any other number of months, or
 * whose interest is missing, gets no line.
 */
export function cardInterestLine(insights: ScreenInsights | null, accountId: string): string | null {
  if (insights === null || insights.cardInterest.value === null) return null;
  const cards = insights.cardInterest.value;
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.accountId !== accountId) continue;
    if (card.interestCents === null || card.months.length !== CARD_INTEREST_MONTHS) return null;
    return card.interestCents > 0
      ? `${formatCents(card.interestCents)} interest in the last 3 months`
      : "No interest charged in the last 3 months";
  }
  return null;
}

/**
 * The debt tab: what the user owes in total (the plan's figure), each card
 * with its balance, its limit used and its interest, each loan's balance,
 * and any overdrawn account. Rates, minimum payments and due dates are not
 * known, which is said once rather than as an empty field on every row.
 */
export function debtTab(
  view: BankView,
  response: ScreenSummaryResponse | null,
  planAccounts: PlanAccount[] | null,
  insights: ScreenInsights | null
): TabView<DebtTabValue> {
  return tabOf(view, response, (r, summary) => {
    const worth = planNetWorth(r.connections, planAccounts, summary);
    let totalLines: string[];
    if (worth.kind === "total") totalLines = [`You owe ${formatCents(worth.oweCents)} in total.`];
    else if (worth.kind === "missing") totalLines = netWorthMissingLines(worth);
    else if (worth.kind === "unavailable") totalLines = [NET_WORTH_UNAVAILABLE];
    else totalLines = [];

    const cards: DebtRow[] = [];
    const loans: DebtRow[] = [];
    const overdrawnRows: DebtRow[] = [];
    if (planAccounts !== null) {
      const grouped = planAccountGroups(planAccounts, worth);
      for (let g = 0; g < grouped.groups.length; g++) {
        const group = grouped.groups[g];
        for (let i = 0; i < group.accounts.length; i++) {
          const { account, overdrawn } = group.accounts[i];
          const row: DebtRow = {
            id: account.accountId,
            name: account.name,
            detail: accountDetail(account),
            amount: formatCentsOrDash(account.currentCents),
            notes: [],
          };
          if (group.key === "credit_cards") {
            const limit = cardLimitLine(summary, screenAccountOf(r, account.accountId));
            if (limit !== null) row.notes.push(limit);
            const interest = cardInterestLine(insights, account.accountId);
            if (interest !== null) row.notes.push(interest);
            cards.push(row);
          } else if (group.key === "loans") {
            loans.push(row);
          } else if (overdrawn && account.currentCents !== null) {
            overdrawnRows.push({ ...row, amount: formatCents(-account.currentCents) });
          }
        }
      }
    }
    const anyDebt = cards.length > 0 || loans.length > 0;
    // A total that owes something is never said beside "nothing linked": the
    // amount owed is said alone. Without a total the empty line stays.
    const totalOwes = worth.kind === "total" && worth.oweCents > 0;
    const emptyLine =
      anyDebt || overdrawnRows.length > 0 || planAccounts === null || totalOwes ? null : NO_DEBT_LINKED;
    // With nothing owed linked and a total worked out to zero owed, the empty
    // line says so alone: no "$0.00 in total" beside it. A line saying why no
    // total could be worked out ("No balance reported for …") stays beside the
    // empty line.
    const zeroTotalBesideEmpty = emptyLine !== null && worth.kind === "total" && worth.oweCents === 0;
    return {
      totalLines: zeroTotalBesideEmpty ? [] : totalLines,
      cards,
      loans,
      overdrawn: overdrawnRows.length > 0 ? { title: OVERDRAWN_LABEL, rows: overdrawnRows } : null,
      ratesLine: anyDebt ? RATES_NOT_AVAILABLE : null,
      emptyLine,
    };
  });
}
