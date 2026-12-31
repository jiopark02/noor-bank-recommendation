// =============================================================================
// What the plan screen draws: one sheet of the user's money, decided from one
// answer of the finance summary and, for the second scope, one answer of the
// shared-accounts read.
//
// Pure: the screen passes in what it holds and lays out what comes back.
// Nothing here reads the network, the clock or browser storage. Every amount
// is formatted once, here, from an amount one of the two answers sent or from
// a total added up by the net-worth rules. The rules, executed by
// planSheet.test.ts:
//   - The left column ("now") is planNetWorth's total for the user's own
//     accounts. The accounts shared with the user are added up by the same
//     rules (sharedNetWorth): an account left out for its currency or type,
//     no total while a bank was not read, an account reported no balance, two
//     accounts look like the same account, or a loan or investment is below
//     zero. Cards have no engine entry on the shared side, so each card's own
//     balance is used, a credit balance counting as zero as in the engine, and
//     the look-alike check covers cards there too.
//   - The combined column adds the two totals only when both were added up.
//     A shared bank that was not read leaves it as a sentence, never a partial
//     sum; the user's own column is drawn as it is either way.
//   - An account in both lists (same bank name, type, subtype, last digits
//     and name, each present) is counted once in the combined column, with
//     the user's own figures, when the user's total counts it; a note says so
//     only when a shared account was left out that way. When a counted
//     account on either side is missing one of those parts, it cannot be
//     matched; when a counted account on the other side agrees with it on
//     every part both carry, a note says the combined figure may count it
//     twice. This is decided on every answer; nothing is kept.
//   - The right column ("until the next cycle") draws only amounts the
//     summary sent (dashboardStatus and keepBreakdown), formatted once;
//     nothing is projected here. Moves the user approved are listed under
//     what is left over, not under what goes out. When nothing is free to
//     spend, both cells are sentences with no amount. When the figure is held
//     back, the answer carried no summary, or no bank is connected, every
//     cell of both columns keeps its frame and says why.
//   - The next step is what the dashboard draws as links for the same answer
//     (dashboardMoney): the status card's action and Reconnect. When the
//     dashboard draws none, the cell says either that no step is linked or,
//     with no summary or no readable next step, that none could be read;
//     neither says there is nothing to do. The engine's pick is never put
//     into words here.
//   - The bottom row is the engine's own ratios and cushion, in the plan
//     screen's rounding (percentOf, one decimal of months). A loan-payment
//     share at or below 0 before rounding is a sentence, not a figure; one
//     above 0 that rounds to 0% reads as under 1%. A missing ratio is a
//     neutral sentence of its own cell.
//   - A missing figure is a sentence, never $0.
//   - The second scope's words say what it holds: the user's accounts and the
//     accounts shared with them, never a whole household's.
// =============================================================================

import {
  connectionsUpdatedLine,
  dashboardStatus,
  decideBankView,
  formatCalendarDay,
  formatCents,
  parseSummaryNextAction,
  type BreakdownLine,
  type DashboardLink,
  type DashboardStatus,
  type ScreenInsights,
  type ScreenNextAction,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "@/lib/bankSummaryView";
import {
  NEVER_BELOW_ZERO_TYPES,
  NOT_ENOUGH_HISTORY,
  lookAlikeKey,
  netWorthComposition,
  netWorthFigure,
  percentOf,
  planAccountKind,
  planIndicators,
  planNetWorth,
  planSummaryAnswer,
  planTopNote,
  sectionView,
  type CompositionPart,
  type CompositionSide,
  type NotCounted,
  type PlanAccount,
  type PlanNetWorth,
  type PlanSummaryAnswer,
} from "@/lib/planView";
import type { SharedConnection, SharedOwner } from "@/lib/sharedAccountsClient";
import { NET_WORTH_BANKS_NOT_READ, NET_WORTH_NONE_COUNTED, dashboardMoney } from "@/app/dashboard/dashboardView";

// ---- sentences ---------------------------------------------------------------

export const NOW_TITLE = "Now";
export const ASSETS_TITLE = "Assets";
export const DEBTS_TITLE = "Debts";
export const NET_WORTH_TITLE = "Net worth";
/** The debts cell when the counted accounts owe nothing. */
export const NOTHING_OWED = "Nothing is owed on the accounts counted.";
/** The assets and debts cells while no total can be added up. */
export const NOT_ADDED_UP = "Shows up once your accounts can be added up.";

export const SCOPE_GROUP_LABEL = "Accounts in these figures";
export const SCOPE_MINE_LABEL = "Your accounts";
export const SCOPE_WITH_SHARED_LABEL = "Yours and shared with you";
/** Under the second scope's columns: what the combined figure leaves out. */
export const SHARED_SCOPE_NOTE =
  "This adds only the accounts shared with you. Accounts that aren't shared with you aren't included.";
/** In place of the scope choice when the shared accounts could not be loaded. */
export const SHARED_LOAD_FAILED = "We couldn't load accounts shared with you right now.";

export const COLUMN_YOURS = "Yours";
export const COLUMN_SHARED = "Shared with you";
export const COLUMN_COMBINED = "Yours plus shared";
export const OWNED_LABEL = "Owned";
export const OWED_LABEL = "Owed";
export const NET_LABEL = "Net";

export const SHARED_NOT_READ =
  "A bank shared with you couldn't be read just now, so the shared accounts aren't added up.";
export const SHARED_NO_BALANCE =
  "An account shared with you reported no balance, so the shared accounts aren't added up yet.";
export const SHARED_LOOK_ALIKE =
  "An account shared with you shows up more than once, so the shared accounts aren't added up yet.";
export const SHARED_BELOW_ZERO =
  "An account shared with you has a balance below zero, so the shared accounts aren't added up yet.";
export const SHARED_NONE_COUNTED = "None of the accounts shared with you can be counted.";
export const SHARED_SOME_NOT_COUNTED =
  "Some accounts shared with you aren't counted: they aren't in US dollars, or their currency or type is unknown.";

export const COMBINED_SHARED_NOT_READ =
  "A bank shared with you couldn't be read, so there is no combined figure. Your own figures are shown on their own.";
export const COMBINED_MINE_MISSING = "Your own accounts can't be added up yet, so there is no combined figure.";
export const COMBINED_SHARED_MISSING = "The shared accounts can't be added up yet, so there is no combined figure.";
export const COMBINED_NONE_COUNTED = "No account can be counted yet, so there is no combined figure.";
export const COUNTED_ONCE_NOTE =
  "An account in both your accounts and the shared ones is counted once, with your figures.";
/** Under the combined figure when an account could not be matched, and may be a copy of one on the other side. */
export const MAY_COUNT_TWICE_NOTE =
  "Some accounts are missing a detail needed to match them, so an account in both lists may be counted twice here.";

export const NEXT_CYCLE_TITLE = "Until your next cycle";
export const COMING_IN_TITLE = "Coming in";
export const GOING_OUT_TITLE = "Going out";
export const LEFT_OVER_TITLE = "Left over";
export const NEXT_STEP_TITLE = "Next step";
/** Over the right column in the second scope. */
export const OWN_DATA_ONLY =
  "From your accounts only. Shared accounts don't carry income, bills or this plan's figures.";
export const SHORTFALL_NOT_BROKEN_DOWN =
  "Your checking is short of what's due, so this stretch isn't broken down here.";
/** The Going out cell when nothing is free to spend: the parts would give back the figure's size. */
export const NOTHING_FREE_NOT_BROKEN_DOWN =
  "There's nothing free to spend in this stretch, so it isn't broken down here.";
export const PARTS_NOT_SENT = "The parts of this figure weren't sent, so they aren't listed.";
export const KEPT_BACK_TOTAL_LABEL = "Kept back in total";

/**
 * The next-step cell when the dashboard draws no link and the engine's next
 * step was read. It says only that no step is linked, never that there is
 * nothing to do: the cells beside it may say nothing is free to spend.
 */
export const NEXT_STEP_NONE = "No step is linked here for these figures.";
/**
 * The next-step cell when the dashboard draws no link and there is no next
 * step to read: the answer carried no summary, or its next step could not be
 * read.
 */
export const NEXT_STEP_NOT_READ = "We couldn't read a next step from your banks just now.";

export const SAVINGS_RATE_TITLE = "Savings rate";
export const CUSHION_TITLE = "Cushion";
export const DEBT_PAYMENTS_TITLE = "Loan payments";
export const GAUGE_DATA_PROBLEM = "We couldn't work this out from your bank data.";
/** The savings-rate cell when the summary has no rate to show for its months. */
export const SAVINGS_RATE_NONE = "There's no savings rate to show for these months.";
/** The loan-payments cell when the summary has no share to show for its months. */
export const LOAN_SHARE_NONE = "There's no loan payment share to show for these months.";
/** The loan-payments cell when the share, before rounding, is 0 or below. */
export const LOAN_PAYMENTS_NOT_SEEN = "No loan payments show up in these months.";
/** The loan-payments figure when the share is above 0 but rounds to 0%. */
export const UNDER_ONE_PERCENT = "Under 1%";
export const CUSHION_NOT_APPLICABLE = "There is nothing to measure a cushion against yet.";

// ---- the answer ------------------------------------------------------------------

/** The summary answer with the engine's next step, read apart so a bad one fails only that step. */
export type PlanSheetAnswer =
  | (Extract<PlanSummaryAnswer, { kind: "loaded" }> & { nextAction: ScreenNextAction | null })
  | Exclude<PlanSummaryAnswer, { kind: "loaded" }>;

export function planSheetAnswer(ok: boolean, body: unknown): PlanSheetAnswer {
  const answer = planSummaryAnswer(ok, body);
  if (answer.kind !== "loaded") return answer;
  return { ...answer, nextAction: parseSummaryNextAction(body) };
}

export type LoadedPlanAnswer = Extract<PlanSheetAnswer, { kind: "loaded" }>;

// ---- the shared side, by the net-worth rules ------------------------------------------

/** One shared account in the plan's account shape; its id is local to this answer. */
function sharedPlanAccounts(owners: SharedOwner[]): Array<{ account: PlanAccount; readable: boolean }> {
  const out: Array<{ account: PlanAccount; readable: boolean }> = [];
  owners.forEach((owner, o) => {
    owner.connections.forEach((connection: SharedConnection, c) => {
      connection.accounts.forEach((a, i) => {
        out.push({
          readable: connection.readable,
          account: {
            accountId: `shared-${o}-${c}-${i}`,
            type: a.type,
            name: a.name,
            currentCents: a.currentCents,
            currency: a.currency,
            institutionName: connection.institutionName,
            subtype: a.subtype,
            mask: a.mask,
          },
        });
      });
    });
  });
  return out;
}

function anySharedNotRead(owners: SharedOwner[]): boolean {
  return owners.some((o) => o.connections.some((c) => !c.readable));
}

function pushOnce(list: string[], value: string): void {
  if (list.indexOf(value) < 0) list.push(value);
}

/**
 * The shared accounts added up by planNetWorth's rules, in its result shape.
 * `skip` holds the look-alike keys of accounts not to count (those already
 * counted on the user's own side). Differences, each because the shared side
 * has no engine answer: a card counts its own balance, a credit balance as 0
 * and no balance as missing; and the look-alike check covers cards too.
 */
export function sharedNetWorth(owners: SharedOwner[], skip: ReadonlyArray<string> = []): PlanNetWorth {
  const notCounted: NotCounted[] = [];
  const counted: PlanAccount[] = [];
  const all = sharedPlanAccounts(owners);
  for (let i = 0; i < all.length; i++) {
    const a = all[i].account;
    const key = lookAlikeKey(a);
    if (key !== null && skip.indexOf(key) >= 0) continue;
    const kind = planAccountKind(a);
    if ("notCounted" in kind) notCounted.push({ name: a.name, reason: kind.notCounted });
    else counted.push(a);
  }

  if (anySharedNotRead(owners)) {
    const banks: string[] = [];
    owners.forEach((o) =>
      o.connections.forEach((c) => {
        if (!c.readable) pushOnce(banks, c.institutionName ?? "");
      })
    );
    return { kind: "missing", banks, accounts: [], lookAlike: [], belowZero: [], notCounted };
  }

  const missingBalances: string[] = [];
  const lookAlike: string[] = [];
  const belowZero: string[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < counted.length; i++) {
    const a = counted[i];
    if (a.currentCents === null) pushOnce(missingBalances, a.name);
    const key = lookAlikeKey(a);
    if (key !== null) seen.set(key, (seen.get(key) ?? 0) + 1);
    if (NEVER_BELOW_ZERO_TYPES.indexOf(a.type) >= 0 && a.currentCents !== null && a.currentCents < 0) {
      pushOnce(belowZero, a.name);
    }
  }
  for (let i = 0; i < counted.length; i++) {
    const key = lookAlikeKey(counted[i]);
    if (key !== null && (seen.get(key) ?? 0) > 1) pushOnce(lookAlike, counted[i].name);
  }
  if (missingBalances.length > 0 || lookAlike.length > 0 || belowZero.length > 0) {
    return { kind: "missing", banks: [], accounts: missingBalances, lookAlike, belowZero, notCounted };
  }
  if (counted.length === 0) return { kind: "empty", notCounted };

  let cashCents = 0;
  let investmentsCents = 0;
  let overdrawnCents = 0;
  let creditCardsCents = 0;
  let loansCents = 0;
  const held = { cash: false, investments: false, creditCards: false, loans: false };
  for (let i = 0; i < counted.length; i++) {
    const a = counted[i];
    const cents = a.currentCents as number;
    const kind = planAccountKind(a);
    if (!("counted" in kind)) continue;
    if (kind.counted === "cash") {
      cashCents += cents;
      held.cash = true;
    } else if (kind.counted === "overdrawn") overdrawnCents += -cents;
    else if (kind.counted === "credit_cards") {
      creditCardsCents += Math.max(0, cents);
      held.creditCards = true;
    } else if (kind.counted === "loans") {
      loansCents += cents;
      held.loans = true;
    } else {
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

type Total = Extract<PlanNetWorth, { kind: "total" }>;

const ZERO: Total = {
  kind: "total",
  cashCents: 0,
  investmentsCents: 0,
  overdrawnCents: 0,
  creditCardsCents: 0,
  loansCents: 0,
  ownCents: 0,
  oweCents: 0,
  netCents: 0,
  held: { cash: false, investments: false, creditCards: false, loans: false },
  notCounted: [],
};

function addTotals(a: Total, b: Total): Total {
  return {
    kind: "total",
    cashCents: a.cashCents + b.cashCents,
    investmentsCents: a.investmentsCents + b.investmentsCents,
    overdrawnCents: a.overdrawnCents + b.overdrawnCents,
    creditCardsCents: a.creditCardsCents + b.creditCardsCents,
    loansCents: a.loansCents + b.loansCents,
    ownCents: a.ownCents + b.ownCents,
    oweCents: a.oweCents + b.oweCents,
    netCents: a.netCents + b.netCents,
    held: {
      cash: a.held.cash || b.held.cash,
      investments: a.held.investments || b.held.investments,
      creditCards: a.held.creditCards || b.held.creditCards,
      loans: a.held.loans || b.held.loans,
    },
    notCounted: [],
  };
}

/** Whether an account is one the net-worth rules count (planAccountKind). */
function isCounted(a: PlanAccount): boolean {
  return "counted" in planAccountKind(a);
}

/**
 * The user's own accounts that their total actually counts: none unless a
 * total was added up, and never one left out for its currency or type.
 */
function ownCounted(mine: PlanNetWorth, accounts: PlanAccount[] | null): PlanAccount[] {
  if (mine.kind !== "total" || accounts === null) return [];
  return accounts.filter(isCounted);
}

function present(value: string | null): value is string {
  return value !== null && value.trim() !== "";
}

/**
 * Whether two accounts could be the same account when one of them has no
 * full look-alike key: every part of the key (bank name, type, subtype, last
 * digits, account name) that both carry is the same. A part either lacks
 * says nothing either way; one part both carry that differs rules it out.
 */
function couldBeSameAccount(a: PlanAccount, b: PlanAccount): boolean {
  const pa = [a.institutionName, a.type, a.subtype, a.mask, a.name];
  const pb = [b.institutionName, b.type, b.subtype, b.mask, b.name];
  for (let i = 0; i < pa.length; i++) {
    const x = pa[i];
    const y = pb[i];
    if (present(x) && present(y) && x !== y) return false;
  }
  return true;
}

/** The look-alike keys of `accounts`, each once; an account missing a part has none. */
function keysOf(accounts: PlanAccount[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const key = lookAlikeKey(accounts[i]);
    if (key !== null) pushOnce(keys, key);
  }
  return keys;
}

/**
 * The combined figure: the user's total plus the shared total with every
 * shared account the user's total already counts left out, or why there is
 * none.
 *   shared_not_read - a shared bank was not read; checked first, so this
 *                     reason is given whatever else is missing
 *   mine_missing    - the user's own accounts were not added up
 *   shared_missing  - the shared accounts were not added up
 *   none_counted    - neither side counted any account
 * On a total:
 *   countedOnce   - a shared account that would have been counted was left
 *                   out because the user's total counts the same account
 *   mayCountTwice - a counted account on either side is missing a part of
 *                   its look-alike key, so it could not be matched, and a
 *                   counted account on the other side agrees with it on
 *                   every part both carry (couldBeSameAccount); the total
 *                   is still given
 */
export type Combined =
  | { kind: "total"; total: Total; countedOnce: boolean; mayCountTwice: boolean }
  | { kind: "shared_not_read" | "mine_missing" | "shared_missing" | "none_counted" };

export function combinedNetWorth(mine: PlanNetWorth, accounts: PlanAccount[] | null, owners: SharedOwner[]): Combined {
  if (anySharedNotRead(owners)) return { kind: "shared_not_read" };
  if (mine.kind !== "total" && mine.kind !== "empty") return { kind: "mine_missing" };
  const sharedAll = sharedNetWorth(owners);
  if (sharedAll.kind !== "total" && sharedAll.kind !== "empty") return { kind: "shared_missing" };
  const mineCounted = ownCounted(mine, accounts);
  const keys = keysOf(mineCounted);
  const rest = sharedNetWorth(owners, keys);
  // rest holds a subset of sharedAll's accounts, so it is total or empty too.
  if (rest.kind !== "total" && rest.kind !== "empty") return { kind: "shared_missing" };
  if (mine.kind === "empty" && sharedAll.kind === "empty") return { kind: "none_counted" };
  const sharedCounted = sharedPlanAccounts(owners)
    .map((s) => s.account)
    .filter(isCounted);
  const skipped = sharedCounted.filter((a) => {
    const key = lookAlikeKey(a);
    return key !== null && keys.indexOf(key) >= 0;
  });
  const sharedKept = sharedCounted.filter((a) => skipped.indexOf(a) < 0);
  // An account without a full key can still be a copy of one on the other
  // side, but only of one whose parts agree with every part both have.
  const unmatchedCopy = (list: PlanAccount[], other: PlanAccount[]) =>
    list.some((a) => lookAlikeKey(a) === null && other.some((b) => couldBeSameAccount(a, b)));
  const mayCountTwice = unmatchedCopy(mineCounted, sharedKept) || unmatchedCopy(sharedKept, mineCounted);
  return {
    kind: "total",
    total: addTotals(mine.kind === "total" ? mine : ZERO, rest.kind === "total" ? rest : ZERO),
    countedOnce: skipped.length > 0,
    mayCountTwice,
  };
}

// ---- the left column ------------------------------------------------------------------

export interface SheetRow {
  label: string;
  amount: string;
}

/**
 * The first scope's left column:
 *   total - three cells: assets and debts (each a side with its parts; debts
 *           is null when nothing is owed) and the net worth
 *   lines - no total: the net-worth cell draws `lines`, the assets and
 *           debts cells NOT_ADDED_UP
 *   blank - no bank connected: each of the three cells draws `line`
 * `notCounted` names the accounts left out, in every kind.
 */
export type NowMine =
  | { kind: "total"; assets: CompositionSide; debts: CompositionSide | null; netWorth: SheetRow; notCounted: string[] }
  | { kind: "lines"; lines: string[]; notCounted: string[] }
  | { kind: "blank"; line: string; notCounted: string[] };

export function nowMine(worth: PlanNetWorth): NowMine {
  const figure = netWorthFigure(worth);
  if (worth.kind === "total" && figure.kind === "amount") {
    const sides = netWorthComposition(worth);
    return {
      kind: "total",
      assets: sides.own,
      debts: sides.owe,
      netWorth: { label: figure.label, amount: figure.amount },
      notCounted: figure.notCounted,
    };
  }
  if (figure.kind === "lines") return { kind: "lines", lines: figure.lines, notCounted: figure.notCounted };
  return {
    kind: "lines",
    lines: [worth.kind === "empty" ? NET_WORTH_NONE_COUNTED : NET_WORTH_BANKS_NOT_READ],
    notCounted: figure.notCounted,
  };
}

/**
 * One column of the second scope:
 *   figures - owned with its parts, owed with its parts, and the net
 *   lines   - no figure: why
 * `notes` are drawn under either kind.
 */
export type WorthColumn =
  | {
      kind: "figures";
      title: string;
      owned: SheetRow;
      ownedParts: CompositionPart[];
      owed: SheetRow;
      owedParts: CompositionPart[];
      net: SheetRow;
      notes: string[];
    }
  | { kind: "lines"; title: string; lines: string[]; notes: string[] };

function figuresColumn(title: string, total: Total, notes: string[]): WorthColumn {
  const sides = netWorthComposition(total);
  return {
    kind: "figures",
    title,
    owned: { label: OWNED_LABEL, amount: formatCents(total.ownCents) },
    ownedParts: sides.own.parts,
    owed: { label: OWED_LABEL, amount: formatCents(total.oweCents) },
    owedParts: sides.owe === null ? [] : sides.owe.parts,
    net: { label: NET_LABEL, amount: formatCents(total.netCents) },
    notes,
  };
}

function yoursColumn(worth: PlanNetWorth): WorthColumn {
  const mine = nowMine(worth);
  if (worth.kind === "total") return figuresColumn(COLUMN_YOURS, worth, mine.notCounted);
  return {
    kind: "lines",
    title: COLUMN_YOURS,
    lines: mine.kind === "lines" ? mine.lines : [],
    notes: mine.notCounted,
  };
}

function sharedColumn(owners: SharedOwner[]): WorthColumn {
  const worth = sharedNetWorth(owners);
  const notes = worth.kind !== "unavailable" && worth.notCounted.length > 0 ? [SHARED_SOME_NOT_COUNTED] : [];
  if (worth.kind === "total") return figuresColumn(COLUMN_SHARED, worth, notes);
  const lines: string[] = [];
  if (worth.kind === "missing") {
    if (worth.banks.length > 0) lines.push(SHARED_NOT_READ);
    if (worth.accounts.length > 0) lines.push(SHARED_NO_BALANCE);
    if (worth.lookAlike.length > 0) lines.push(SHARED_LOOK_ALIKE);
    if (worth.belowZero.length > 0) lines.push(SHARED_BELOW_ZERO);
  } else {
    lines.push(SHARED_NONE_COUNTED);
  }
  return { kind: "lines", title: COLUMN_SHARED, lines, notes };
}

const COMBINED_LINE: Record<Exclude<Combined["kind"], "total">, string> = {
  shared_not_read: COMBINED_SHARED_NOT_READ,
  mine_missing: COMBINED_MINE_MISSING,
  shared_missing: COMBINED_SHARED_MISSING,
  none_counted: COMBINED_NONE_COUNTED,
};

function combinedColumn(combined: Combined): WorthColumn {
  if (combined.kind === "total") {
    const notes: string[] = [];
    if (combined.countedOnce) notes.push(COUNTED_ONCE_NOTE);
    if (combined.mayCountTwice) notes.push(MAY_COUNT_TWICE_NOTE);
    return figuresColumn(COLUMN_COMBINED, combined.total, notes);
  }
  return { kind: "lines", title: COLUMN_COMBINED, lines: [COMBINED_LINE[combined.kind]], notes: [] };
}

/** The second scope's left column: yours, shared with you, and the two combined. */
export interface NowWithShared {
  columns: [WorthColumn, WorthColumn, WorthColumn];
  note: string;
}

export function nowWithShared(answer: LoadedPlanAnswer, owners: SharedOwner[]): NowWithShared {
  const mine = planNetWorth(answer.response.connections, answer.accounts, answer.response.summary);
  return {
    columns: [
      yoursColumn(mine),
      sharedColumn(owners),
      combinedColumn(combinedNetWorth(mine, answer.accounts, owners)),
    ],
    note: SHARED_SCOPE_NOTE,
  };
}

// ---- the scope choice --------------------------------------------------------------------

export type SharedLoad = { kind: "loading" } | { kind: "loaded"; owners: SharedOwner[] | null };

/**
 *   none   - nothing to choose: still loading, or nothing is shared with
 *            the user (no one to share with, or nothing shared)
 *   failed - the shared accounts could not be loaded: `line` in its place
 *   choice - the two scopes
 */
export type ScopeChoice =
  | { kind: "none" }
  | { kind: "failed"; line: string }
  | { kind: "choice"; label: string; options: Array<{ scope: PlanScope; label: string }> };

export type PlanScope = "mine" | "with_shared";

export function scopeChoice(shared: SharedLoad): ScopeChoice {
  if (shared.kind === "loading") return { kind: "none" };
  if (shared.owners === null) return { kind: "failed", line: SHARED_LOAD_FAILED };
  if (shared.owners.length === 0) return { kind: "none" };
  return {
    kind: "choice",
    label: SCOPE_GROUP_LABEL,
    options: [
      { scope: "mine", label: SCOPE_MINE_LABEL },
      { scope: "with_shared", label: SCOPE_WITH_SHARED_LABEL },
    ],
  };
}

// ---- the right column ---------------------------------------------------------------------

/**
 * The next-step cell:
 *   links - the links the dashboard draws for the same answer, in its order:
 *           the status card's action (a shortfall's move, or a move into
 *           savings beside a free-to-spend figure), then Reconnect while a
 *           bank needs signing in again
 *   none  - the dashboard draws no link for this answer: `line`,
 *           NEXT_STEP_NOT_READ when the answer carried no summary or no
 *           readable next step, NEXT_STEP_NONE otherwise
 */
export type NextStep = { kind: "links"; links: DashboardLink[] } | { kind: "none"; line: string };

/**
 * The right column: its title and three of its cells, every cell present in
 * every state so each keeps its frame.
 *   comingIn - one sentence; no amount is ever drawn here
 *   goingOut - what the figure keeps back, each part then the total, or a
 *              sentence when there is none to list
 *   leftOver - spendable cash, the moves the user approved, what is kept
 *              back, then the result; or a sentence
 * When the figure is held back, or the answer carried no summary, each of
 * the three cells draws the reason. The next step is decided apart
 * (planNextStep) and drawn in every state too.
 */
export type CycleCell<T> = T | { kind: "line"; line: string };

export interface NextCycle {
  title: string;
  comingIn: string;
  goingOut: CycleCell<{ kind: "lines"; lines: BreakdownLine[]; total: BreakdownLine; note: string }>;
  leftOver: CycleCell<{ kind: "lines"; lines: BreakdownLine[]; result: BreakdownLine }>;
}

function cycleSays(title: string, line: string): NextCycle {
  return { title, comingIn: line, goingOut: { kind: "line", line }, leftOver: { kind: "line", line } };
}

function cycleTitle(summary: ScreenSummary): string {
  const h = summary.safeToSpend.horizon;
  if (h === null) return NEXT_CYCLE_TITLE;
  const day = formatCalendarDay(h.to);
  return h.rule === "next_income_date" ? `Until ${day}` : `Through ${day}`;
}

function comingInLine(summary: ScreenSummary): string {
  const h = summary.safeToSpend.horizon;
  if (h === null) return "No money coming in is counted in this figure.";
  const day = formatCalendarDay(h.to);
  return h.rule === "next_income_date"
    ? `No money coming in is counted before ${day}, your next expected payday.`
    : `No money coming in is counted through ${day}.`;
}

/**
 * The status card's link row, read the way the dashboard's status card reads
 * it: a short status's action, or a free status's action when it has one.
 */
export function statusCardAction(status: DashboardStatus): DashboardLink | null {
  if (status.kind === "short") return status.action;
  if (status.kind === "free") return status.action ?? null;
  return null;
}

/**
 * The next step: what the dashboard draws as links for the same answer,
 * decided by the dashboard's own function (dashboardMoney) with the same
 * inputs, so the two screens never offer different steps. Nothing here reads
 * the engine's pick itself. `now` is the moment the screen is drawn; the
 * dashboard's function needs it for its own charges, and no part of the step
 * depends on it.
 */
export function planNextStep(answer: LoadedPlanAnswer, timeZone: string | null, now: Date): NextStep {
  const view = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: answer.response });
  const money = dashboardMoney({
    view,
    response: answer.response,
    planAccounts: answer.accounts,
    nextAction: answer.nextAction,
    timeZone,
    now,
  });
  const links: DashboardLink[] = [];
  if (money.kind === "ready") {
    const action = statusCardAction(money.status);
    if (action !== null) links.push(action);
  }
  if ((money.kind === "ready" || money.kind === "unavailable") && money.reconnect !== null) {
    links.push(money.reconnect);
  }
  if (links.length > 0) return { kind: "links", links };
  const unread = answer.response.summary === null || answer.nextAction === null;
  return { kind: "none", line: unread ? NEXT_STEP_NOT_READ : NEXT_STEP_NONE };
}

export function nextCycle(response: ScreenSummaryResponse, next: ScreenNextAction | null): NextCycle {
  const summary = response.summary;
  if (summary === null) return cycleSays(NEXT_CYCLE_TITLE, NEXT_CYCLE_NOT_READ);
  const view = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response });
  const status = dashboardStatus(view, summary, next);
  const title = cycleTitle(summary);
  if (status.kind === "held_back") return cycleSays(title, status.line);
  const comingIn = comingInLine(summary);
  // The engine picked a shortfall in checking: the card states it, and the
  // breakdown of what is kept back does not explain it (dashboardStatus).
  if (status.kind === "short") {
    return {
      title,
      comingIn,
      goingOut: { kind: "line", line: SHORTFALL_NOT_BROKEN_DOWN },
      leftOver: { kind: "line", line: status.line },
    };
  }
  // Below 0 the figure's size is not said, and its parts would give it back.
  if (status.kind === "nothing") {
    return {
      title,
      comingIn,
      goingOut: { kind: "line", line: NOTHING_FREE_NOT_BROKEN_DOWN },
      leftOver: { kind: "line", line: status.line },
    };
  }
  const b = status.breakdown;
  if (b === null) {
    return {
      title,
      comingIn,
      goingOut: { kind: "line", line: PARTS_NOT_SENT },
      leftOver: { kind: "line", line: status.line },
    };
  }
  // Moves the user approved are not something kept back, so they are listed
  // only in Left over, where they are taken from spendable cash.
  const left: BreakdownLine[] = [b.spendable];
  if (b.approvedMoves !== null) left.push(b.approvedMoves);
  left.push(b.keptBack);
  return {
    title,
    comingIn,
    goingOut: {
      kind: "lines",
      lines: b.kept.slice(),
      // The parts' total is what they add up to, not an amount taken away,
      // so it carries no mark and its amount keeps its own sign.
      total: { label: KEPT_BACK_TOTAL_LABEL, cents: b.keptBack.cents, amount: formatCents(b.keptBack.cents) },
      note: b.note,
    },
    leftOver: { kind: "lines", lines: left, result: b.result },
  };
}

// ---- the bottom row --------------------------------------------------------------------------

export type Gauge =
  | { kind: "figure"; title: string; figure: string; caption: string }
  | { kind: "line"; title: string; line: string };

function monthsText(n: number): string {
  return n === 1 ? "the last full month" : `the last ${n} full months`;
}

export function planGauges(insights: ScreenInsights | null): [Gauge, Gauge, Gauge] {
  const say = (title: string, line: string): Gauge => ({ kind: "line", title, line });
  if (insights === null) {
    return [
      say(SAVINGS_RATE_TITLE, GAUGE_DATA_PROBLEM),
      say(CUSHION_TITLE, GAUGE_DATA_PROBLEM),
      say(DEBT_PAYMENTS_TITLE, GAUGE_DATA_PROBLEM),
    ];
  }
  let rate: Gauge;
  let loans: Gauge;
  const average = sectionView(insights.monthlyFlow.average);
  if (average.kind === "value" && average.value.months.length > 0) {
    const over = monthsText(average.value.months.length);
    const kept = percentOf(average.value.savingsRateBp);
    rate = {
      kind: "figure",
      title: SAVINGS_RATE_TITLE,
      figure: `${kept}%`,
      caption:
        kept >= 0
          ? `Of the money that came in, kept, on average over ${over}.`
          : `More went out than came in, on average over ${over}.`,
    };
    // Decided by the ratio before rounding: at or below 0 no loan payment
    // shows up, so the cell is a sentence; above 0 but under half a percent
    // it would round to 0%, so it reads as under 1%; otherwise the whole
    // percent.
    const bp = average.value.debtPaymentRatioBp;
    const share = percentOf(bp);
    loans =
      bp <= 0
        ? say(DEBT_PAYMENTS_TITLE, LOAN_PAYMENTS_NOT_SEEN)
        : {
            kind: "figure",
            title: DEBT_PAYMENTS_TITLE,
            figure: share === 0 ? UNDER_ONE_PERCENT : `${share}%`,
            caption: `Of the money that came in, paid toward loans, on average over ${over}.`,
          };
  } else {
    // Each cell has its own sentence; none says why the ratio is missing
    // beyond what the summary's reason states.
    const missing = (none: string) =>
      average.kind === "value" || average.kind === "not_enough_history"
        ? NOT_ENOUGH_HISTORY
        : average.kind === "hidden"
          ? none
          : GAUGE_DATA_PROBLEM;
    rate = say(SAVINGS_RATE_TITLE, missing(SAVINGS_RATE_NONE));
    loans = say(DEBT_PAYMENTS_TITLE, missing(LOAN_SHARE_NONE));
  }

  let cushion: Gauge;
  const fund = sectionView(insights.emergencyFund);
  const covered = fund.kind === "value" ? fund.value.monthsCoveredTimes100 : null;
  if (covered !== null) {
    const shown = (covered / 100).toFixed(1);
    cushion = {
      kind: "figure",
      title: CUSHION_TITLE,
      figure: `${shown} ${shown === "1.0" ? "month" : "months"}`,
      caption: "Of essential spending your savings would cover.",
    };
  } else {
    const missing = fund.kind === "value" ? sectionView({ value: null, missing: fund.value.monthsMissing }) : fund;
    cushion = say(
      CUSHION_TITLE,
      missing.kind === "not_enough_history"
        ? NOT_ENOUGH_HISTORY
        : missing.kind === "hidden"
          ? CUSHION_NOT_APPLICABLE
          : GAUGE_DATA_PROBLEM
    );
  }
  return [rate, cushion, loans];
}

// ---- the whole sheet --------------------------------------------------------------------------

export interface PlanSheet {
  /** How fresh the figures are, on the request's calendar; empty when no bank was read. */
  asOf: string;
  topNote: string | null;
  mine: NowMine;
  /** Every cell is present; with no summary each says NEXT_CYCLE_NOT_READ. */
  nextCycle: NextCycle;
  /** Drawn in every state of the right column. */
  nextStep: NextStep;
  gauges: [Gauge, Gauge, Gauge];
}

/** `now` is the moment the screen is drawn; only the next step's decision takes it (planNextStep). */
export function planSheet(answer: LoadedPlanAnswer, timeZone: string | null, now: Date): PlanSheet {
  const { response, accounts, insights } = answer;
  return {
    asOf: connectionsUpdatedLine(response.connections, timeZone) ?? "",
    topNote: planTopNote(response.connections, planIndicators(insights).dataProblem),
    mine: nowMine(planNetWorth(response.connections, accounts, response.summary)),
    nextCycle: nextCycle(response, answer.nextAction),
    nextStep: planNextStep(answer, timeZone, now),
    gauges: planGauges(insights),
  };
}

/** Said in each cell of the right column when the answer carried no summary. */
export const NEXT_CYCLE_NOT_READ = "We couldn't work out this stretch from your banks just now.";

/**
 * The sheet with no bank connected: every cell of both columns and of the
 * bottom row keeps its frame and says `line`, which the screen sets to the
 * dashboard's own sentence for that state. No date, note or scope choice.
 */
export function planSheetNoBank(line: string): Omit<PlanSheet, "asOf" | "topNote"> {
  const say = (title: string): Gauge => ({ kind: "line", title, line });
  return {
    mine: { kind: "blank", line, notCounted: [] },
    nextCycle: cycleSays(NEXT_CYCLE_TITLE, line),
    nextStep: { kind: "none", line },
    gauges: [say(SAVINGS_RATE_TITLE), say(CUSHION_TITLE), say(DEBT_PAYMENTS_TITLE)],
  };
}
