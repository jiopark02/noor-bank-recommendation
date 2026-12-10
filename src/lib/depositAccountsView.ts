import type { DepositGroup, DepositProductType, DepositRanked } from "./depositAccounts";
import type { DepositLoad } from "./depositAccountsClient";
import { formatCents } from "./bankSummaryView";
import { settingsEntryHref } from "./settingsBackTarget";

/**
 * What the deposit account screen draws, decided from one load of
 * POST /api/finance/deposit-accounts. Pure: the screen passes in what it
 * holds and lays out what comes back. Nothing here reads the network, the
 * clock or browser storage.
 *
 * The rules, executed by depositAccountsView.test.ts:
 *   - Products are listed in the order the answer gives them, with no number
 *     beside them; the rank the answer carries is not drawn.
 *   - Every figure drawn is a value the answer sent, formatted once here. No
 *     figure is added up, subtracted or worked out from others.
 *   - Of the answer's figures, the months a monthly fee was waived and the
 *     fees by kind are not drawn; neither are the group reason or any code.
 *   - A product with an assumption, an unclear term read the less favorable
 *     way, or a fee left out of the comparison carries one general caution.
 *     The same sentence serves every such product; no code is put into words.
 *   - A general note on the conditions banks set for opening an account is
 *     drawn once, with the comparison only.
 *   - No sentence calls an account recommended or best, and no amount is
 *     worded as money the user stands to get.
 *   - In a replayed group, a product whose rate is not known (counted at 0)
 *     draws its interest and net amount as not known, never as a figure, and
 *     is listed after the products whose rate is known, under a heading of
 *     its own. Each part keeps the order the answer gives; nothing else is
 *     reordered.
 *   - A replayed group's order sentence describes the products whose rate is
 *     known, so it is drawn only when the group lists one, directly above
 *     them. A group whose every product has a rate not known has none.
 *   - A replayed group with a variable-rate product whose rate is known says
 *     once, above those products and after the order sentence, that interest
 *     is counted at the rate each account had when it was last checked.
 *   - Structure groups are not split and carry no rate note. A structure
 *     product whose rate is not known draws its rate as not known, never as
 *     a figure; a known rate of 0 is still drawn as none counted.
 */

export const DEPOSIT_ACCOUNTS_HREF = "/plan/deposit-accounts";

export const DEPOSIT_UI = {
  planLink: "Compare deposit accounts",
  title: "Deposit accounts",
  back: "Back to Plan",
  loading: "Reading your banks. This can take a minute.",

  disabled: "This comparison isn't available yet.",
  stateMissing: "Add the state you live in to see this comparison.",
  stateUnsupported: "This comparison isn't available in your state yet.",
  noBank: "Connect a bank to see this comparison.",
  banksNotRead: "We couldn't read every bank, so nothing is compared yet; check your banks in Money.",
  failed: "We couldn't compare deposit accounts just now.",
  sessionEnded: "Your session has ended. Please sign in again.",
  sessionUnconfirmed: "We couldn't confirm your sign-in. Please check your connection and try again.",
  tryAgain: "Try again",
  goToSettings: "Go to Settings",
  goToMoney: "Go to Money",
  signIn: "Sign in",

  intro:
    "This looks back at your own past transactions. It is not a forecast, and it is not advice to open any account.",
  requirements:
    "Each bank sets its own conditions for opening an account, such as a minimum age, a US address, and a taxpayer ID number.",
  assumptionsNote: "These figures rest on simplifying assumptions about how your past transactions are replayed.",

  groupTitle: {
    checking: "Checking accounts",
    savings_mmda: "Savings and money market accounts",
  } as Record<DepositProductType, string>,
  replayBasis: (start: string, end: string) =>
    `Your transactions from ${start} to ${end}, replayed as if they had gone through each account. Your accounts of this kind are treated as one balance.`,
  replayOrder: "Listed from the highest net amount for that period to the lowest.",
  structureBasis: "Your transactions weren't replayed against these accounts, so this shows only how each one is set up.",
  structureOrder: "Listed with no monthly fee first, then no overdraft fee, then by rate.",
  emptyGroup: "No account of this kind on our list could be compared for you.",

  unnamed: "Unnamed account",
  caution:
    "Parts of this account's figures are estimates: the comparison made an assumption about it, read an unclear term the less favorable way, or left one of its fees out.",
  yes: "Yes",
  no: "No",
  noRate: "None counted",

  fees: "Fees it would have charged",
  interest: "Interest it would have paid",
  bonus: "Bonus it would have paid",
  net: "Interest and bonus minus fees",
  overdraftItems: "Transactions that would have drawn an overdraft or NSF fee",
  negativeDays: "Days the balance would have ended below zero",
  longestNegativeRun: "Longest run of days below zero",
  feeDays: "Days a fee would have been charged",
  maintenanceFree: "No monthly fee, or waived for your state",
  overdraftFree: "No overdraft or NSF fee, or overdrawing purchases declined unless you opt in",
  rate: "Rate (APY) from a $0 balance",
  notKnown: "Not known",
  unknownRateTitle: "Rate not known",
  unknownRateLine: "We don't know these accounts' current rates, so their interest isn't counted.",
  variableRateNote: "Interest is counted at the rate each account had when we last checked. Rates can change.",
} as const;

/** The engine's assumption that a product's rate is not known and its interest is counted as 0. */
const RATE_UNKNOWN = "rate_unknown_zero";
/** The engine's assumption that a variable rate is held at its value on the as-of date. */
const VARIABLE_RATE_HELD = "variable_rate_held_at_asOf";

export type DepositLink = { href: string; label: string };

export type DepositRow = {
  label: string;
  value: string;
  /** A figure: drawn in the amount style. Yes and No are not figures. */
  figure: boolean;
};

export type DepositProductView = {
  key: string;
  name: string;
  /** The institution's name, or null when the answer has none. */
  institution: string | null;
  rows: DepositRow[];
  caution: string | null;
};

export type DepositGroupView = {
  key: string;
  title: string;
  basis: string;
  /**
   * How `products` is ordered, drawn directly above it; null in a replayed
   * group whose every product has a rate that is not known. A group with no
   * product still carries it, but the screen draws only its `empty` sentence.
   */
  order: string | null;
  /** The sentence drawn when the group lists no product; null otherwise. */
  empty: string | null;
  /** Drawn once above `products`, after the order sentence; null when no product calls for it. */
  rateNote: string | null;
  /** In a replayed group, the products whose rate is known; otherwise every product. */
  products: DepositProductView[];
  /** The products whose rate is not known, drawn after the others; null when there are none. */
  unknownRate: { title: string; line: string; products: DepositProductView[] } | null;
};

export type DepositScreen =
  | { kind: "loading"; line: string }
  | { kind: "notice"; line: string; link: DepositLink | null }
  | { kind: "failed"; line: string; retry: string }
  /**
   * The sign-in could not be confirmed. Its button reloads the page, as the
   * page's own delay screen does for the same sentence: a client whose auth
   * read has hung, or whose session the server refused, is read afresh only
   * when the page recreates it.
   */
  | { kind: "unconfirmed"; line: string; retry: string }
  | {
      kind: "compared";
      intro: string;
      requirements: string;
      assumptionsNote: string | null;
      groups: DepositGroupView[];
    };

const MONEY_LINK: DepositLink = { href: "/money", label: DEPOSIT_UI.goToMoney };
const SIGN_IN_LINK: DepositLink = { href: "/login", label: DEPOSIT_UI.signIn };
/**
 * Settings opened as from the plan screen, so its back button returns there:
 * the screen this comparison is reached from. /plan is one of the screens
 * settingsBackTarget.ts lists, so the link is never null.
 */
const SETTINGS_HREF: string = settingsEntryHref("/plan") as string;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2025-11-01" as "Nov 1, 2025", read from the text; anything else is returned as it came. */
export function formatWindowDay(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (m === null) return isoDate;
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return isoDate;
  return `${MONTHS[month - 1]} ${day}, ${m[1]}`;
}

/** Basis points as a percent with two decimals, by whole-number division: 400 is "4.00%". */
export function formatApyBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const rest = bps % 100;
  return `${whole}.${rest < 10 ? "0" : ""}${rest}%`;
}

function nonBlank(value: string | null): string | null {
  return value !== null && value.trim() !== "" ? value : null;
}

function figure(label: string, value: string): DepositRow {
  return { label, value, figure: true };
}

function flag(label: string, value: boolean): DepositRow {
  return { label, value: value ? DEPOSIT_UI.yes : DEPOSIT_UI.no, figure: false };
}

function notKnown(label: string): DepositRow {
  return { label, value: DEPOSIT_UI.notKnown, figure: false };
}

function rateUnknown(item: DepositRanked): boolean {
  return item.assumptions.indexOf(RATE_UNKNOWN) >= 0;
}

function variableRateKnown(item: DepositRanked): boolean {
  return item.replay !== null && item.assumptions.indexOf(VARIABLE_RATE_HELD) >= 0 && !rateUnknown(item);
}

function productRows(item: DepositRanked): DepositRow[] {
  const rows: DepositRow[] = [];
  if (item.replay !== null) {
    const r = item.replay;
    // The interest of a product whose rate is not known was counted as 0, so
    // neither it nor the net amount built on it is a figure to draw.
    const unknown = rateUnknown(item);
    rows.push(figure(DEPOSIT_UI.fees, formatCents(r.feesCents)));
    rows.push(unknown ? notKnown(DEPOSIT_UI.interest) : figure(DEPOSIT_UI.interest, formatCents(r.interestCents)));
    rows.push(figure(DEPOSIT_UI.bonus, formatCents(r.bonusCents)));
    rows.push(unknown ? notKnown(DEPOSIT_UI.net) : figure(DEPOSIT_UI.net, formatCents(r.netCents)));
    rows.push(figure(DEPOSIT_UI.overdraftItems, String(r.overdraftItems)));
    if (r.negativeDays !== null) rows.push(figure(DEPOSIT_UI.negativeDays, String(r.negativeDays)));
    if (r.longestNegativeRunDays !== null) {
      rows.push(figure(DEPOSIT_UI.longestNegativeRun, String(r.longestNegativeRunDays)));
    }
    if (r.feeDays !== null) rows.push(figure(DEPOSIT_UI.feeDays, String(r.feeDays)));
  }
  if (item.structure !== null) {
    const s = item.structure;
    rows.push(flag(DEPOSIT_UI.maintenanceFree, s.maintenanceFree));
    rows.push(flag(DEPOSIT_UI.overdraftFree, s.overdraftFree));
    // A rate that is not known was counted as 0; that is not the same as an
    // account that pays nothing from a $0 balance.
    rows.push(
      rateUnknown(item)
        ? notKnown(DEPOSIT_UI.rate)
        : s.lowestTierApyBps === 0
          ? { label: DEPOSIT_UI.rate, value: DEPOSIT_UI.noRate, figure: false }
          : figure(DEPOSIT_UI.rate, formatApyBps(s.lowestTierApyBps))
    );
  }
  return rows;
}

function needsCaution(item: DepositRanked): boolean {
  return (
    item.assumptions.length > 0 ||
    item.notEvaluatedFees.length > 0 ||
    (item.replay !== null && item.replay.unfavorableReads.length > 0)
  );
}

function productView(item: DepositRanked, g: number, p: number): DepositProductView {
  return {
    key: `g${g}-p${p}`,
    name: nonBlank(item.productName) ?? DEPOSIT_UI.unnamed,
    institution: nonBlank(item.institutionName),
    rows: productRows(item),
    caution: needsCaution(item) ? DEPOSIT_UI.caution : null,
  };
}

function groupView(group: DepositGroup, g: number): DepositGroupView {
  const window = group.basis === "replay" ? group.replayWindow : null;
  const replayed = group.basis === "replay";
  // A stable split, in a replayed group only: known rates first, then unknown,
  // each in the order the answer gives.
  const known: DepositProductView[] = [];
  const unknown: DepositProductView[] = [];
  group.ranked.forEach((item, p) => {
    const view = productView(item, g, p);
    if (replayed && item.replay !== null && rateUnknown(item)) unknown.push(view);
    else known.push(view);
  });
  // The replayed order is by net amount, which a product whose rate is not
  // known does not draw: with products but none of a known rate, the sentence
  // would describe nothing on the screen.
  const orderless = replayed && group.ranked.length > 0 && known.length === 0;
  return {
    key: `g${g}`,
    title: DEPOSIT_UI.groupTitle[group.productType],
    basis:
      window !== null
        ? DEPOSIT_UI.replayBasis(formatWindowDay(window.start), formatWindowDay(window.end))
        : DEPOSIT_UI.structureBasis,
    order: orderless ? null : window !== null ? DEPOSIT_UI.replayOrder : DEPOSIT_UI.structureOrder,
    empty: group.ranked.length === 0 ? DEPOSIT_UI.emptyGroup : null,
    rateNote: replayed && group.ranked.some(variableRateKnown) ? DEPOSIT_UI.variableRateNote : null,
    products: known,
    unknownRate:
      unknown.length > 0
        ? { title: DEPOSIT_UI.unknownRateTitle, line: DEPOSIT_UI.unknownRateLine, products: unknown }
        : null,
  };
}

/** What the screen draws for a load; null is a load still running. */
export function depositAccountsView(load: DepositLoad | null): DepositScreen {
  if (load === null) return { kind: "loading", line: DEPOSIT_UI.loading };
  switch (load.kind) {
    case "session_ended":
      return { kind: "notice", line: DEPOSIT_UI.sessionEnded, link: SIGN_IN_LINK };
    case "session_unconfirmed":
      return { kind: "unconfirmed", line: DEPOSIT_UI.sessionUnconfirmed, retry: DEPOSIT_UI.tryAgain };
    case "failed":
      return { kind: "failed", line: DEPOSIT_UI.failed, retry: DEPOSIT_UI.tryAgain };
    case "answer":
      break;
    default: {
      // A load kind added without an answer here fails to compile.
      const unhandled: never = load;
      return unhandled;
    }
  }
  const answer = load.answer;
  switch (answer.status) {
    case "disabled":
      return { kind: "notice", line: DEPOSIT_UI.disabled, link: null };
    case "state_missing":
      return {
        kind: "notice",
        line: DEPOSIT_UI.stateMissing,
        link: { href: SETTINGS_HREF, label: DEPOSIT_UI.goToSettings },
      };
    case "state_unsupported":
      return { kind: "notice", line: DEPOSIT_UI.stateUnsupported, link: null };
    case "no_bank":
      return { kind: "notice", line: DEPOSIT_UI.noBank, link: MONEY_LINK };
    case "banks_not_read":
      return { kind: "notice", line: DEPOSIT_UI.banksNotRead, link: MONEY_LINK };
    case "evaluated":
      return {
        kind: "compared",
        intro: DEPOSIT_UI.intro,
        requirements: DEPOSIT_UI.requirements,
        assumptionsNote: answer.assumptions.length > 0 ? DEPOSIT_UI.assumptionsNote : null,
        groups: answer.groups.map(groupView),
      };
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}
