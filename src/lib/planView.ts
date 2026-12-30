// =============================================================================
// The figures the plan, dashboard and money screens read from a finance
// summary: what the user owns and owes, the ratios, and the spending months.
//
// Pure and client-safe: it imports only from bankSummaryView.ts and types.
// The plan screen's sheet (src/app/plan/planSheet.ts) composes these
// functions and writes its own sentences. The rules below are executed by
// tests rather than read from page source:
//   - What the user owns and owes is added up only when every bank was read,
//     every counted account reported a balance, no loan, investment or
//     brokerage account is below zero, and no two counted accounts look like
//     the same account seen twice. Otherwise no total is drawn, only what is
//     missing.
//   - Credit cards are taken from the summary's own credit entries
//     (creditUsedCents), so a card the engine counted once is counted once
//     here.
//   - An account not in US dollars, with no currency, or of an unknown type,
//     is left out of the total and named on its own line.
//   - A checking or savings account below zero is money owed to the bank, so
//     it is listed with what the user owes, never as a negative amount owned.
//   - Accounts listed by group (planAccountGroups) are grouped by the same
//     rules the total adds them up by, and each group's figure is the total's
//     own; an overdrawn account listed with cash is not part of the cash.
//   - A spending bar draws only the parts above zero; every part's amount is
//     still written out for screen readers.
//   - The parts listed under a total always add up to that total.
//   - A missing figure is never drawn as $0.
//   - Ratios are the engine's own, in whole percent; nothing here divides one
//     amount by another to make a ratio. Whether a ratio's line is shown, and
//     which way it reads, follows the whole percent it shows.
// =============================================================================

import type { DisplayAccount } from "./plaidEngineAdapter";
import {
  banksNotRead,
  connectionsUpdatedLine,
  creditUsedCents,
  formatCents,
  isNoActiveConnectionMessage,
  joinNames,
  parseFinanceSummaryResponse,
  parseSummaryInsights,
  pickFields,
  unreadCauseNotes,
  type FieldsOf,
  type InsightMissing,
  type ScreenInsights,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "./bankSummaryView";

// ---- sentences ---------------------------------------------------------------

export const PLAN_NO_CONNECTION = "Connect a bank to see your plan.";
export const PLAN_LOAD_FAILED = "We couldn't load your plan just now.";
export const PLAN_TRY_AGAIN = "Try again";
export const PLAN_DATA_PROBLEM_NOTE =
  "Some of your bank data couldn't be used, so parts of this page are missing.";
export const NOT_ENOUGH_HISTORY = "Not enough history yet.";
export const NET_WORTH_UNAVAILABLE = "We couldn't work out what you own and owe just now.";
export const FLOW_BLOCK_TITLE = "Money in and out";
export const CUSHION_BLOCK_TITLE = "Savings cushion";
export const SPENDING_CHART_TITLE = "Spending by month";
export const SPENDING_CHART_NOTE = "Uncategorized spending isn't included.";
/** In place of the spending chart when its months could not be used. */
export const SPENDING_CHART_DATA_PROBLEM = "We couldn't work out your monthly spending from your bank data.";
/** A month whose refunds were larger than its spending. */
export const SPENDING_REFUNDS_EXCEEDED = "Refunds were more than spending";
/**
 * Written after the amount of a series whose refunds were larger than its
 * spending, so the amount itself carries no minus sign.
 */
export const SPENDING_BACK = "back";
/** A month whose refunds and spending came to exactly the same. */
export const SPENDING_REFUNDS_MATCHED = "Refunds matched spending";
/** A month with nothing spent and nothing refunded. */
export const SPENDING_NONE = "No spending";
/** Every series of every month shown is zero, so there is no bar to draw. */
export const SPENDING_NONE_IN_MONTHS = "No spending in these months.";
/**
 * No month shown has a series above zero, but some series is below zero:
 * refunds were larger than the spending they came with.
 */
export const SPENDING_REFUNDS_EXCEEDED_IN_MONTHS = "Refunds were more than spending in these months.";

export const CASH_LABEL = "Cash";
export const INVESTMENTS_LABEL = "Investments";
export const CREDIT_CARDS_LABEL = "Credit cards";
export const LOANS_LABEL = "Loans";
export const OVERDRAWN_LABEL = "Overdrawn accounts";

/** The four series of the spending chart, in the order they are stacked. */
export const SPENDING_SERIES = [
  { key: "essentialCents", label: "Essentials" },
  { key: "lumpyCents", label: "One-off costs" },
  { key: "discretionaryCents", label: "Flexible" },
  { key: "debtPaymentsCents", label: "Loan payments" },
] as const;

export type SpendingSeriesKey = (typeof SPENDING_SERIES)[number]["key"];

/** How many of the latest full months the spending chart shows. */
export const SPENDING_CHART_MONTHS = 6;

// ---- the accounts the plan reads ----------------------------------------------

/**
 * The fields of each account in a summary body the plan reads. Checked apart
 * from the fields the other screens read: a wrong-shaped list fails what the
 * user owns and owes only, never the rest of the screen.
 */
export const PLAN_ACCOUNT_FIELDS = {
  listOf: {
    accountId: "string",
    type: "string",
    name: "string",
    currentCents: "number|null",
    currency: "string|null",
    institutionName: "string|null",
    subtype: "string|null",
    mask: "string|null",
  },
} as const;

export type PlanAccount = FieldsOf<typeof PLAN_ACCOUNT_FIELDS>[number];

type Holds<T extends true> = T;
/** Compile-time only: each account the route declares it sends has every listed field. */
export type RouteAccountsSatisfyPlanFields = Holds<
  [DisplayAccount] extends [PlanAccount] ? true : false
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The accounts of a summary body, or null when the list does not fit its fields. */
export function parsePlanAccounts(body: unknown): PlanAccount[] | null {
  if (!isRecord(body)) return null;
  const picked = pickFields(PLAN_ACCOUNT_FIELDS, body.accounts);
  return picked.ok ? (picked.value as PlanAccount[]) : null;
}

// ---- the answer ----------------------------------------------------------------

export type PlanSummaryAnswer =
  | {
      kind: "loaded";
      response: ScreenSummaryResponse;
      /** null: the accounts list did not fit its fields. */
      accounts: PlanAccount[] | null;
      /** null: the body carried no insights, or they did not fit their fields. */
      insights: ScreenInsights | null;
    }
  | { kind: "none" }
  | { kind: "failed" };

/**
 * What one answer from the summary route means for the plan screen. The
 * route's "no active connection" answer is no connection, not a failure; any
 * other error, and a 2xx body missing a field the screens read, is a failure.
 */
export function planSummaryAnswer(ok: boolean, body: unknown): PlanSummaryAnswer {
  if (!ok) {
    const error = isRecord(body) && typeof body.error === "string" ? body.error : null;
    return isNoActiveConnectionMessage(error) ? { kind: "none" } : { kind: "failed" };
  }
  const response = parseFinanceSummaryResponse(body);
  if (response === null) return { kind: "failed" };
  return {
    kind: "loaded",
    response,
    accounts: parsePlanAccounts(body),
    insights: parseSummaryInsights(body),
  };
}

// ---- what the user owns and owes -------------------------------------------------

export type NotCountedReason = "not_usd" | "currency_unknown" | "type_unknown";

export interface NotCounted {
  name: string;
  reason: NotCountedReason;
}

export type PlanNetWorth =
  | {
      kind: "total";
      cashCents: number;
      investmentsCents: number;
      overdrawnCents: number;
      creditCardsCents: number;
      loansCents: number;
      ownCents: number;
      oweCents: number;
      netCents: number;
      /** Whether any counted account is of each kind, so a kind with none draws no line. */
      held: { cash: boolean; investments: boolean; creditCards: boolean; loans: boolean };
      notCounted: NotCounted[];
    }
  | {
      kind: "missing";
      /** Banks that were not read. */
      banks: string[];
      /** Counted accounts that reported no balance. */
      accounts: string[];
      /** Counted accounts that look like the same account seen twice. */
      lookAlike: string[];
      /** Loan, investment and brokerage accounts with a balance below zero. */
      belowZero: string[];
      notCounted: NotCounted[];
    }
  | { kind: "empty"; notCounted: NotCounted[] }
  | { kind: "unavailable" };

const OWNED_TYPES = ["depository", "investment", "brokerage"];
const OWED_TYPES = ["credit", "loan"];
/** Types whose balance has no meaning below zero here: no total is drawn then. */
export const NEVER_BELOW_ZERO_TYPES: readonly string[] = ["loan", "investment", "brokerage"];

function isCountedType(type: string): boolean {
  return OWNED_TYPES.indexOf(type) >= 0 || OWED_TYPES.indexOf(type) >= 0;
}

/**
 * Where one account goes, by the rules planNetWorth adds up by:
 *   - no currency, another currency than US dollars, or a type other than
 *     depository, investment, brokerage, credit or loan: not counted, with
 *     the reason;
 *   - checking and savings below zero: overdrawn, money owed to the bank;
 *   - checking and savings at or above zero, or with no balance: cash;
 *   - investment and brokerage: investments; credit: credit cards; loan:
 *     loans.
 */
export type PlanAccountKind =
  | { counted: "cash" | "overdrawn" | "investments" | "credit_cards" | "loans" }
  | { notCounted: NotCountedReason };

export function planAccountKind(a: PlanAccount): PlanAccountKind {
  if (a.currency === null) return { notCounted: "currency_unknown" };
  if (a.currency !== "USD") return { notCounted: "not_usd" };
  if (!isCountedType(a.type)) return { notCounted: "type_unknown" };
  if (a.type === "depository") {
    return { counted: a.currentCents !== null && a.currentCents < 0 ? "overdrawn" : "cash" };
  }
  if (a.type === "credit") return { counted: "credit_cards" };
  if (a.type === "loan") return { counted: "loans" };
  return { counted: "investments" };
}

function nonEmpty(value: string | null): value is string {
  return value !== null && value.trim() !== "";
}

/**
 * What two accounts must share to look like the same account: the bank's
 * name, the type and subtype, the last digits and the account name, every
 * one present. The engine matches copies on the same parts, so every copy it
 * counts once has the same key here. null when any part is missing.
 */
export function lookAlikeKey(a: PlanAccount): string | null {
  const parts = [a.institutionName, a.type, a.subtype, a.mask, a.name];
  for (let i = 0; i < parts.length; i++) {
    if (!nonEmpty(parts[i])) return null;
  }
  return JSON.stringify(parts);
}

function pushOnce(list: string[], value: string): void {
  if (list.indexOf(value) < 0) list.push(value);
}

/**
 * What the user owns and owes, decided in this order:
 *   1. an account with no currency, or in another currency than US dollars,
 *      is not counted, each named with its own reason;
 *   2. an account of any type but depository, investment, brokerage, credit
 *      or loan is not counted;
 *   3. a bank that was not read, or no summary, means no total;
 *   4. credit cards are the summary's credit figure; an unknown one means no
 *      total;
 *   5. a counted account other than a card with no balance means no total;
 *   6. two counted accounts other than cards that look alike mean no total;
 *   7. a loan, investment or brokerage account below zero means no total;
 *      (4 to 7 are gathered together, so every reason is named at once)
 *   8. with nothing counted at all there is nothing to add up;
 *   9. otherwise checking and savings at or above zero are cash and below
 *      zero are overdrawn, investment and brokerage are investments, loans
 *      are loans; owned is cash plus investments, owed is cards plus loans
 *      plus overdrawn, and the net is owned less owed.
 * A list that did not fit its fields is unavailable before any of this.
 */
export function planNetWorth(
  connections: ScreenSummaryResponse["connections"],
  accounts: PlanAccount[] | null,
  summary: ScreenSummary | null
): PlanNetWorth {
  if (accounts === null) return { kind: "unavailable" };

  const notCounted: NotCounted[] = [];
  const counted: PlanAccount[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    const kind = planAccountKind(a);
    if ("notCounted" in kind) notCounted.push({ name: a.name, reason: kind.notCounted });
    else counted.push(a);
  }

  const banks = banksNotRead(connections);
  if (banks.length > 0 || summary === null) {
    return { kind: "missing", banks, accounts: [], lookAlike: [], belowZero: [], notCounted };
  }

  const missingBalances: string[] = [];
  const lookAlike: string[] = [];
  const belowZero: string[] = [];

  const creditCardsCents = creditUsedCents(summary);
  if (creditCardsCents === null) {
    for (let i = 0; i < counted.length; i++) {
      if (counted[i].type === "credit" && counted[i].currentCents === null) {
        pushOnce(missingBalances, counted[i].name);
      }
    }
  }

  const others = counted.filter((a) => a.type !== "credit");
  for (let i = 0; i < others.length; i++) {
    if (others[i].currentCents === null) pushOnce(missingBalances, others[i].name);
  }

  const seen = new Map<string, number>();
  for (let i = 0; i < others.length; i++) {
    const key = lookAlikeKey(others[i]);
    if (key === null) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (let i = 0; i < others.length; i++) {
    const key = lookAlikeKey(others[i]);
    if (key !== null && (seen.get(key) ?? 0) > 1) pushOnce(lookAlike, others[i].name);
  }

  for (let i = 0; i < others.length; i++) {
    const cents = others[i].currentCents;
    if (NEVER_BELOW_ZERO_TYPES.indexOf(others[i].type) >= 0 && cents !== null && cents < 0) {
      pushOnce(belowZero, others[i].name);
    }
  }

  if (
    creditCardsCents === null ||
    missingBalances.length > 0 ||
    lookAlike.length > 0 ||
    belowZero.length > 0
  ) {
    return { kind: "missing", banks: [], accounts: missingBalances, lookAlike, belowZero, notCounted };
  }

  if (counted.length === 0) return { kind: "empty", notCounted };

  let cashCents = 0;
  let investmentsCents = 0;
  let overdrawnCents = 0;
  let loansCents = 0;
  const held = { cash: false, investments: false, creditCards: false, loans: false };
  for (let i = 0; i < counted.length; i++) {
    if (counted[i].type === "credit") held.creditCards = true;
  }
  for (let i = 0; i < others.length; i++) {
    const a = others[i];
    const cents = a.currentCents as number;
    const kind = planAccountKind(a);
    if (!("counted" in kind)) continue;
    if (kind.counted === "cash") {
      cashCents += cents;
      held.cash = true;
    } else if (kind.counted === "overdrawn") overdrawnCents += -cents;
    else if (kind.counted === "loans") {
      loansCents += cents;
      held.loans = true;
    } else if (kind.counted === "investments") {
      investmentsCents += cents;
      held.investments = true;
    }
  }
  const ownCents = cashCents + investmentsCents;
  const oweCents = creditCardsCents + loansCents + overdrawnCents;
  return {
    kind: "total",
    cashCents,
    investmentsCents,
    overdrawnCents,
    creditCardsCents,
    loansCents,
    ownCents,
    oweCents,
    netCents: ownCents - oweCents,
    held,
    notCounted,
  };
}

/** The one sentence about what the user owns and owes, from the net. */
export function netWorthSentence(netCents: number): string {
  return netCents >= 0
    ? `You own ${formatCents(netCents)} more than you owe.`
    : `You owe ${formatCents(-netCents)} more than you own.`;
}

/**
 * The sentence for a total. When nothing is owed there is nothing to compare
 * against, so it says only what the user owns, $0.00 included; otherwise it
 * is netWorthSentence. With nothing owed the net is what the user owns and
 * never below zero: an overdrawn balance is owed, and an investment below
 * zero gives no total.
 */
export function netWorthTotalSentence(total: Extract<PlanNetWorth, { kind: "total" }>): string {
  if (total.oweCents === 0) return `You own ${formatCents(total.netCents)}.`;
  return netWorthSentence(total.netCents);
}

export function notCountedLine(item: NotCounted): string {
  if (item.reason === "not_usd") return `Not counted: ${item.name} (not in US dollars)`;
  if (item.reason === "currency_unknown") return `Not counted: ${item.name} (currency unknown)`;
  return `Not counted: ${item.name} (account type unknown)`;
}

/**
 * What to say when no total is drawn. A bank that was not read is named in
 * the line at the top of the screen, so it adds no line here.
 */
export function netWorthMissingLines(
  missing: Extract<PlanNetWorth, { kind: "missing" }>
): string[] {
  const lines: string[] = [];
  for (let i = 0; i < missing.accounts.length; i++) {
    lines.push(`No balance reported for ${missing.accounts[i]}.`);
  }
  for (let i = 0; i < missing.lookAlike.length; i++) {
    lines.push(
      `${missing.lookAlike[i]} shows up more than once, so we can't add up your accounts yet.`
    );
  }
  for (let i = 0; i < missing.belowZero.length; i++) {
    lines.push(
      `${missing.belowZero[i]} has a balance below zero, so we can't add up your accounts yet.`
    );
  }
  if (lines.length === 0 && missing.banks.length === 0) lines.push(NET_WORTH_UNAVAILABLE);
  return lines;
}

export interface CompositionPart {
  label: string;
  amount: string;
}

export interface CompositionSide {
  heading: string;
  cents: number;
  /** Bar width against the larger side, 0 to 100. */
  barPercent: number;
  parts: CompositionPart[];
}

/**
 * The two sides under the sentence, each with its parts and its bar. A kind
 * is listed when an account of that kind is counted or its amount is not 0,
 * so the parts still add up to their side; an account of that kind with a
 * balance of $0.00 keeps its line. The overdrawn line is listed only when
 * something is overdrawn. When the user owes nothing, a counted card or loan
 * at $0.00 included, there is no owe side at all (null), so no heading, bar
 * or line is drawn for it.
 */
export function netWorthComposition(
  total: Extract<PlanNetWorth, { kind: "total" }>
): { own: CompositionSide; owe: CompositionSide | null } {
  const scale = Math.max(total.ownCents, total.oweCents, 0);
  const bar = (cents: number) => (scale === 0 ? 0 : (Math.max(0, cents) / scale) * 100);
  const part = (label: string, cents: number): CompositionPart => ({
    label,
    amount: formatCents(cents),
  });
  const listed = (isHeld: boolean, cents: number) => isHeld || cents !== 0;
  const ownParts: CompositionPart[] = [];
  if (listed(total.held.cash, total.cashCents)) ownParts.push(part(CASH_LABEL, total.cashCents));
  if (listed(total.held.investments, total.investmentsCents)) {
    ownParts.push(part(INVESTMENTS_LABEL, total.investmentsCents));
  }
  const oweParts: CompositionPart[] = [];
  if (listed(total.held.creditCards, total.creditCardsCents)) {
    oweParts.push(part(CREDIT_CARDS_LABEL, total.creditCardsCents));
  }
  if (listed(total.held.loans, total.loansCents)) oweParts.push(part(LOANS_LABEL, total.loansCents));
  if (total.overdrawnCents > 0) oweParts.push(part(OVERDRAWN_LABEL, total.overdrawnCents));
  return {
    own: {
      heading: `You own ${formatCents(total.ownCents)}`,
      cents: total.ownCents,
      barPercent: bar(total.ownCents),
      parts: ownParts,
    },
    owe:
      total.oweCents === 0
        ? null
        : {
            heading: `You owe ${formatCents(total.oweCents)}`,
            cents: total.oweCents,
            barPercent: bar(total.oweCents),
            parts: oweParts,
          },
  };
}

// ---- the accounts, grouped ------------------------------------------------------

export type PlanAccountGroupKey = "cash" | "investments" | "credit_cards" | "loans";

export interface PlanAccountGroup {
  key: PlanAccountGroupKey;
  label: string;
  /**
   * The group's total as planNetWorth added it up, or null when no total was
   * added up. Cash is the cash total alone: an overdrawn account is listed in
   * the cash group but owed, so it is never part of this figure.
   */
  totalCents: number | null;
  /** The group's accounts, in the order the summary sent them. */
  accounts: Array<{ account: PlanAccount; overdrawn: boolean }>;
}

export interface PlanAccountGroups {
  /** The groups that hold an account, in the order cash, investments, cards, loans. */
  groups: PlanAccountGroup[];
  /** Accounts left out of the total, each with its reason. */
  notCounted: NotCounted[];
}

const GROUP_ORDER: Array<{ key: PlanAccountGroupKey; label: string }> = [
  { key: "cash", label: CASH_LABEL },
  { key: "investments", label: INVESTMENTS_LABEL },
  { key: "credit_cards", label: CREDIT_CARDS_LABEL },
  { key: "loans", label: LOANS_LABEL },
];

/**
 * The accounts in the same four groups, and by the same rules
 * (planAccountKind), that planNetWorth adds up. An overdrawn checking or
 * savings account is listed with cash, marked overdrawn. Each group's total is
 * taken from `worth`, never added up again here, so the two never disagree.
 */
export function planAccountGroups(accounts: PlanAccount[], worth: PlanNetWorth): PlanAccountGroups {
  const lists: Record<PlanAccountGroupKey, PlanAccountGroup["accounts"]> = {
    cash: [],
    investments: [],
    credit_cards: [],
    loans: [],
  };
  const notCounted: NotCounted[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    const kind = planAccountKind(a);
    if ("notCounted" in kind) {
      notCounted.push({ name: a.name, reason: kind.notCounted });
    } else if (kind.counted === "overdrawn") {
      lists.cash.push({ account: a, overdrawn: true });
    } else {
      lists[kind.counted].push({ account: a, overdrawn: false });
    }
  }
  const total = worth.kind === "total" ? worth : null;
  const totals: Record<PlanAccountGroupKey, number | null> = {
    cash: total ? total.cashCents : null,
    investments: total ? total.investmentsCents : null,
    credit_cards: total ? total.creditCardsCents : null,
    loans: total ? total.loansCents : null,
  };
  const groups: PlanAccountGroup[] = [];
  for (let i = 0; i < GROUP_ORDER.length; i++) {
    const { key, label } = GROUP_ORDER[i];
    if (lists[key].length === 0) continue;
    groups.push({ key, label, totalCents: totals[key], accounts: lists[key] });
  }
  return { groups, notCounted };
}

// ---- indicators ----------------------------------------------------------------

export type SectionView<T> =
  | { kind: "value"; value: T }
  | { kind: "data_problem" }
  | { kind: "not_enough_history" }
  | { kind: "hidden" };

function missingView(missing: InsightMissing | null): SectionView<never> {
  if (missing === "not_enough_history") return { kind: "not_enough_history" };
  if (missing === "not_applicable") return { kind: "hidden" };
  return { kind: "data_problem" };
}

/** One section of the insights: its value, or what to do about its missing reason. */
export function sectionView<T>(section: { value: T | null; missing: InsightMissing | null }): SectionView<T> {
  if (section.value !== null) return { kind: "value", value: section.value };
  return missingView(section.missing);
}

/**
 * A ratio in basis points as a whole percent, halves rounded away from zero
 * so a ratio and its negative round to the same size. Never -0.
 */
export function percentOf(bp: number): number {
  const size = Math.round(Math.abs(bp) / 100);
  return size === 0 ? 0 : bp < 0 ? -size : size;
}

export interface PlanIndicators {
  /** Some section the screen reads could not be used; say so at the top. */
  dataProblem: boolean;
  /** Lines of the money-in-and-out block; empty hides the block. */
  flow: string[];
  /** Lines of the savings-cushion block; empty hides the block. */
  cushion: string[];
}

function flowLines(average: NonNullable<ScreenInsights["monthlyFlow"]["average"]["value"]>): string[] {
  const n = average.months.length;
  if (n === 0) return [NOT_ENOUGH_HISTORY];
  const income = formatCents(average.incomeCents);
  const lines = [
    n === 1
      ? `On average, ${income} a month came in over the last full month.`
      : `On average, ${income} a month came in over the last ${n} full months.`,
  ];
  // Each line is decided by the whole percent it shows, never by the ratio
  // before rounding: a rate that rounds to 0 reads as keeping 0%, and a
  // loan-payment share that rounds to 0 or below is not shown.
  const kept = percentOf(average.savingsRateBp);
  lines.push(
    kept >= 0 ? `You kept ${kept}% of it.` : `You spent ${-kept}% more than came in.`
  );
  const loans = percentOf(average.debtPaymentRatioBp);
  if (loans > 0) lines.push(`${loans}% of it went to loan payments.`);
  return lines;
}

/**
 * The savings-cushion sentence. Singular or plural follows the figure as it
 * is shown, to one decimal, never the value before rounding.
 */
export function cushionSentence(monthsCoveredTimes100: number): string {
  const shown = (monthsCoveredTimes100 / 100).toFixed(1);
  const unit = shown === "1.0" ? "month" : "months";
  return `Your savings would cover ${shown} ${unit} of essential spending.`;
}

/**
 * The sentences under the total. With no insights at all every section is a
 * data problem. A data problem hides its block and raises the top line; not
 * enough history keeps the block with one line saying so; not applicable
 * hides the block alone.
 */
export function planIndicators(insights: ScreenInsights | null): PlanIndicators {
  if (insights === null) return { dataProblem: true, flow: [], cushion: [] };
  let dataProblem = false;

  let flow: string[] = [];
  const average = sectionView(insights.monthlyFlow.average);
  if (average.kind === "value") flow = flowLines(average.value);
  else if (average.kind === "not_enough_history") flow = [NOT_ENOUGH_HISTORY];
  else if (average.kind === "data_problem") dataProblem = true;

  let cushion: string[] = [];
  const fund = sectionView(insights.emergencyFund);
  let months: SectionView<number>;
  if (fund.kind === "value") {
    months =
      fund.value.monthsCoveredTimes100 !== null
        ? { kind: "value", value: fund.value.monthsCoveredTimes100 }
        : missingView(fund.value.monthsMissing);
  } else {
    months = fund;
  }
  if (months.kind === "value") {
    cushion = [cushionSentence(months.value)];
  } else if (months.kind === "not_enough_history") {
    cushion = [NOT_ENOUGH_HISTORY];
  } else if (months.kind === "data_problem") {
    dataProblem = true;
  }

  // The monthly spending rows are not read here: they are drawn on the money
  // screen's spend tab, which says itself when they could not be used.
  return { dataProblem, flow, cushion };
}

// ---- the spending chart -----------------------------------------------------------

export interface SpendingSegment {
  key: SpendingSeriesKey;
  label: string;
  /**
   * The series' net amount for the month: spending minus refunds within the
   * series, so it is below zero when the refunds were larger.
   */
  cents: number;
  /**
   * Height against the chart's axis, 0 to 100. The axis is the largest sum,
   * over the months shown, of a month's series above zero; a series at or
   * below zero is 0. A month's heights together never pass 100.
   */
  percent: number;
}

/** One line of a month's detail: a series and what it came to, in words. */
export interface SpendingDetailLine {
  key: SpendingSeriesKey;
  label: string;
  /**
   * The series' net sum as a positive amount; when the refunds were larger,
   * its size followed by SPENDING_BACK ("$400.00 back"). Read with that word
   * as a minus, a month's lines add up to its net sum.
   */
  amount: string;
}

export interface SpendingRow {
  month: string;
  /** "Oct 2026". */
  label: string;
  /** "Oct", under the month's bar. */
  shortLabel: string;
  /** The net sum of the month's series; below zero when refunds were larger. */
  totalCents: number;
  /**
   * The month's spending as a positive amount, or, when its net sum is zero
   * or below, a sentence in its place. Never a minus sign.
   */
  total: string;
  /** Every series of the month, zero and below included. */
  segments: SpendingSegment[];
  /**
   * The parts of the bar that are drawn: the segments above zero with a
   * height above zero, in series order, the first at the bottom. A part at or
   * below zero is not drawn at all, so no outline is left for it.
   */
  bars: SpendingSegment[];
  /** The month's detail: one line per series whose net sum is not zero. */
  detail: SpendingDetailLine[];
  /** The month's four series in words, for screen readers. */
  srText: string;
}

/**
 *   rows        - draw a bar per month; `selected` is the month chosen first
 *                 (the latest)
 *   no_spending - there are months, but nothing above zero to draw: `line`
 *                 in place of the chart
 *   data_problem       - the months could not be used, or there are no
 *                        insights: SPENDING_CHART_DATA_PROBLEM in place of
 *                        the chart
 *   not_enough_history - NOT_ENOUGH_HISTORY in place of the chart
 *   hidden             - the months do not apply: nothing is drawn
 */
export type SpendingChart =
  | { kind: "rows"; rows: SpendingRow[]; selected: string }
  | { kind: "no_spending"; line: string }
  | { kind: "data_problem" }
  | { kind: "not_enough_history" }
  | { kind: "hidden" };

const MONTH = /^(\d{4})-(\d{2})$/;

/** "2026-10" as "Oct 2026", read on the UTC axis; anything else as given. */
export function formatMonth(month: string): string {
  const m = MONTH.exec(month);
  if (!m) return month;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  if (isNaN(date.getTime())) return month;
  return date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** "2026-10" as "Oct", read on the UTC axis; anything else as given. */
export function formatMonthShort(month: string): string {
  const m = MONTH.exec(month);
  if (!m) return month;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  if (isNaN(date.getTime())) return month;
  return date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
}

/** A month's net sum in words: a positive amount, else a sentence. */
function monthTotalText(totalCents: number, segments: SpendingSegment[]): string {
  if (totalCents > 0) return formatCents(totalCents);
  if (totalCents < 0) return SPENDING_REFUNDS_EXCEEDED;
  return segments.some((s) => s.cents !== 0) ? SPENDING_REFUNDS_MATCHED : SPENDING_NONE;
}

/**
 * A series' net sum in words, never with a minus sign: the amount at or
 * above zero, else its size followed by SPENDING_BACK.
 */
function seriesAmountText(cents: number): string {
  return cents >= 0 ? formatCents(cents) : `${formatCents(-cents)} ${SPENDING_BACK}`;
}

/** The latest full months of spending, oldest first, each stacked by series. */
export function planSpendingChart(insights: ScreenInsights | null): SpendingChart {
  if (insights === null) return { kind: "data_problem" };
  const view = sectionView(insights.monthlyFlow.months);
  if (view.kind !== "value") return view;
  if (view.value.length === 0) return { kind: "not_enough_history" };

  const latest = view.value
    .slice()
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))
    .slice(-SPENDING_CHART_MONTHS);

  // The axis is the tallest bar: the largest sum of a month's series above
  // zero. A series below zero is refunds larger than spending; it is not
  // drawn and does not shorten the month's other series.
  let scale = 0;
  let anyNotZero = false;
  const totals = latest.map((row) => {
    let total = 0;
    let drawn = 0;
    for (let i = 0; i < SPENDING_SERIES.length; i++) {
      const cents = row[SPENDING_SERIES[i].key];
      total += cents;
      if (cents > 0) drawn += cents;
      if (cents !== 0) anyNotZero = true;
    }
    scale = Math.max(scale, drawn);
    return total;
  });
  if (scale <= 0) {
    return {
      kind: "no_spending",
      line: anyNotZero ? SPENDING_REFUNDS_EXCEEDED_IN_MONTHS : SPENDING_NONE_IN_MONTHS,
    };
  }

  const rows = latest.map((row, index): SpendingRow => {
    const label = formatMonth(row.month);
    const segments = SPENDING_SERIES.map(
      (s): SpendingSegment => ({
        key: s.key,
        label: s.label,
        cents: row[s.key],
        percent: (Math.max(0, row[s.key]) / scale) * 100,
      })
    );
    const detail = segments
      .filter((s) => s.cents !== 0)
      .map(
        (s): SpendingDetailLine => ({
          key: s.key,
          label: s.label,
          amount: seriesAmountText(s.cents),
        })
      );
    const spoken = segments.map((s) => `${s.label} ${seriesAmountText(s.cents)}`);
    return {
      month: row.month,
      label,
      shortLabel: formatMonthShort(row.month),
      totalCents: totals[index],
      total: monthTotalText(totals[index], segments),
      segments,
      bars: segments.filter((s) => s.cents > 0 && s.percent > 0),
      detail,
      srText: `${label}: ${spoken.join(", ")}.`,
    };
  });
  return { kind: "rows", rows, selected: rows[rows.length - 1].month };
}

/**
 * The row the chart's detail shows for a chosen month: that month's row, or
 * the latest when the chosen month is no longer among the rows.
 */
export function selectedSpendingRow(rows: SpendingRow[], month: string): SpendingRow {
  for (let i = 0; i < rows.length; i++) if (rows[i].month === month) return rows[i];
  return rows[rows.length - 1];
}

// ---- the top line -------------------------------------------------------------------

/**
 * The one line at the top: banks not read, else a data problem, else none. A
 * bank the summary gives a cause for is told by that cause's sentence
 * (unreadCauseNotes), after the sentence naming the other banks, if any.
 */
export function planTopNote(
  connections: ScreenSummaryResponse["connections"],
  dataProblem: boolean
): string | null {
  const { notes, others } = unreadCauseNotes(connections);
  const sentences =
    others.length > 0
      ? [`We couldn't read ${joinNames(others)}, so parts of this page are missing.`].concat(notes)
      : notes;
  if (sentences.length > 0) return sentences.join(" ");
  return dataProblem ? PLAN_DATA_PROBLEM_NOTE : null;
}


// ---- the whole screen ---------------------------------------------------------------

/**
 * How the own side is drawn:
 *   side  - its heading, its bar and its parts, beside an owe side
 *   parts - its parts only, when there is no owe side: the sentence already
 *           gives the total, and a bar with nothing to compare against says
 *           nothing
 *   none  - no owe side and no part to list (only cards at $0.00 were
 *           counted, say): nothing is drawn under the sentence
 */
export type OwnSideView =
  | { kind: "side"; side: CompositionSide }
  | { kind: "parts"; parts: CompositionPart[] }
  | { kind: "none" };

function ownSideView(sides: { own: CompositionSide; owe: CompositionSide | null }): OwnSideView {
  if (sides.owe !== null) return { kind: "side", side: sides.own };
  return sides.own.parts.length > 0 ? { kind: "parts", parts: sides.own.parts } : { kind: "none" };
}

export type NetWorthView =
  | {
      kind: "total";
      sentence: string;
      own: OwnSideView;
      /** Null when the user owes nothing: the owe side is not drawn. */
      owe: CompositionSide | null;
      notCounted: string[];
    }
  | { kind: "lines"; lines: string[]; notCounted: string[] }
  | { kind: "hidden"; notCounted: string[] };

/**
 * What to draw about what the user owns and owes: the sentence and its two
 * sides when a total was added up, the lines saying what is missing when not,
 * and the accounts left out of it either way.
 */
export function netWorthView(worth: PlanNetWorth): NetWorthView {
  if (worth.kind === "unavailable") {
    return { kind: "lines", lines: [NET_WORTH_UNAVAILABLE], notCounted: [] };
  }
  const notCounted = worth.notCounted.map(notCountedLine);
  if (worth.kind === "total") {
    const sides = netWorthComposition(worth);
    return {
      kind: "total",
      sentence: netWorthTotalSentence(worth),
      own: ownSideView(sides),
      owe: sides.owe,
      notCounted,
    };
  }
  if (worth.kind === "missing") {
    const lines = netWorthMissingLines(worth);
    return lines.length > 0 ? { kind: "lines", lines, notCounted } : { kind: "hidden", notCounted };
  }
  return { kind: "hidden", notCounted };
}

export const NET_WORTH_LABEL = "Net worth";

/**
 * What the user owns and owes as one number: the plan screen's total
 * (planNetWorth's netCents), formatted once, with its sign. When no total was
 * added up, the plan screen's lines saying what is missing, never $0.
 *   amount - draw `label`, then `amount`
 *   lines  - draw each of `lines`
 *   hidden - no total and no line to draw: no account could be counted
 *            (planNetWorth's empty), or only banks that were not read keep
 *            the total back (its missing with no other line); the caller
 *            says which in its own words
 * `notCounted` names the accounts the figure leaves out, in every kind.
 */
export type NetWorthFigure =
  | { kind: "amount"; label: string; amount: string; notCounted: string[] }
  | { kind: "lines"; lines: string[]; notCounted: string[] }
  | { kind: "hidden"; notCounted: string[] };

export function netWorthFigure(worth: PlanNetWorth): NetWorthFigure {
  const view = netWorthView(worth);
  if (worth.kind === "total") {
    return { kind: "amount", label: NET_WORTH_LABEL, amount: formatCents(worth.netCents), notCounted: view.notCounted };
  }
  if (view.kind === "lines") return { kind: "lines", lines: view.lines, notCounted: view.notCounted };
  return { kind: "hidden", notCounted: view.notCounted };
}

export interface PlanScreen {
  /**
   * How fresh the figures are (connectionsUpdatedLine), on the calendar of the
   * time zone the request carried; empty when no bank was read.
   */
  asOf: string;
  topNote: string | null;
  netWorth: NetWorthView;
  indicators: PlanIndicators;
}

/**
 * A one-column summary of one loaded answer: the date line, the top note,
 * what the user owns and owes, and the flow and cushion lines. The plan
 * screen itself draws planSheet (src/app/plan/planSheet.ts), which composes
 * the same functions; the dashboard's tests compare their date and net-worth
 * lines against this. `timeZone` is the zone the summary request carried, so
 * the dates follow the same calendar the server counted in.
 */
export function planScreen(
  answer: Extract<PlanSummaryAnswer, { kind: "loaded" }>,
  timeZone: string | null
): PlanScreen {
  const { response, accounts, insights } = answer;
  // Only the sections this screen draws turn its note on; the monthly
  // spending chart is on the money screen's spend tab.
  const indicators = planIndicators(insights);

  const netWorth = netWorthView(planNetWorth(response.connections, accounts, response.summary));

  return {
    asOf: connectionsUpdatedLine(response.connections, timeZone) ?? "",
    topNote: planTopNote(response.connections, indicators.dataProblem),
    netWorth,
    indicators,
  };
}
