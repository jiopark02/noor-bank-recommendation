/**
 * The decisions of the deposit account evaluation that need no database, no
 * bank and no engine: its switch, the states it serves (the stored form of a
 * residence state is residence.ts's, passed on from here), the code an engine
 * refusal is logged under, and which parts of the engine's answer reach the
 * browser.
 *
 * Meant for server modules. The settings screen's residence state field
 * takes the stored form from residence.ts instead: a test follows the value
 * imports of that field's two modules (residenceClient.ts and
 * ResidenceStateField.tsx) and fails if they reach this file. No other
 * browser module is checked. This file still imports nothing that would pull
 * a server module into a bundle: no client, no adapter value and no engine
 * value.
 */

import type { AcctInputErrorCode } from "@sungwon0162/cf-engine";

/** Exactly "on" turns the evaluation on; anything else, unset included, is off. */
export function resolveDepositAccountsEnabled(): boolean {
  return process.env.FINANCE_DEPOSIT_ACCOUNTS_STATE === "on";
}

/**
 * The stored form of a residence state is defined in residence.ts and passed
 * on from here unchanged, so the evaluation and the screens share one check.
 */
export { RESIDENCE_STATE_PATTERN, isResidenceState } from "./residence";

/**
 * The residence states the evaluation serves. A user whose stored state is
 * not one of them is answered `state_unsupported` before any bank or catalog
 * read. Widening it is a product decision taken one state at a time; a test
 * holds the list, so a change to it is a change to that test too.
 */
export const SUPPORTED_RESIDENCE_STATES: ReadonlyArray<string> = ["CA"];

export function isSupportedResidenceState(state: string): boolean {
  return SUPPORTED_RESIDENCE_STATES.indexOf(state) >= 0;
}

// ---- engine refusals ----------------------------------------------------------

/**
 * The codes the evaluator refuses its input with: the package's closed list of
 * AcctInputError codes, held here so that only a value of this list is ever
 * logged. AcctErrorCodesMatchPackage fails to compile when the package adds or
 * removes a code.
 */
export const ACCT_INPUT_ERROR_CODES = ["invalid_shape", "duplicate_id", "cf_input_invalid"] as const;

type IsAny<T> = 0 extends 1 & T ? true : false;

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
type Holds<T extends true> = T;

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
 * Compile-time only: the codes ACCT_INPUT_ERROR_CODES lists are exactly the
 * package's AcctInputErrorCode, both ways. Either side being `any` fails here.
 */
export type AcctErrorCodesMatchPackage = Holds<
  SameUnion<(typeof ACCT_INPUT_ERROR_CODES)[number], AcctInputErrorCode>
>;

/**
 * The refusal code of a thrown evaluator error, safe to log: its `code` when
 * that is one of ACCT_INPUT_ERROR_CODES, else "unknown". The code is read
 * once, and a code that cannot be read is "unknown". The message is never
 * read.
 */
export function acctInputErrorCode(error: unknown): string {
  if (error === null || typeof error !== "object") return "unknown";
  let code: unknown;
  try {
    code = (error as { code?: unknown }).code;
  } catch {
    return "unknown";
  }
  for (let i = 0; i < ACCT_INPUT_ERROR_CODES.length; i++) {
    if (code === ACCT_INPUT_ERROR_CODES[i]) return ACCT_INPUT_ERROR_CODES[i];
  }
  return "unknown";
}

// ---- the answer the browser receives ------------------------------------------

export type DepositProductType = "checking" | "savings_mmda";

export interface DepositReplay {
  feesCents: number;
  feesByKind: Record<string, number>;
  interestCents: number;
  bonusCents: number;
  netCents: number;
  waivedCycles: number;
  overdraftItems: number;
  unfavorableReads: string[];
  /**
   * The three day counts are null for every product of a group whose starting
   * balance the engine had to reconstruct as negative: the counts are then
   * not shown.
   */
  negativeDays: number | null;
  feeDays: number | null;
  longestNegativeRunDays: number | null;
}

export interface DepositStructure {
  maintenanceFree: boolean;
  overdraftFree: boolean;
  lowestTierApyBps: number;
}

export interface DepositRanked {
  productId: string;
  /** From the catalog record, not from the engine; null when the record has none. */
  productName: string | null;
  institutionName: string | null;
  rank: number;
  replay: DepositReplay | null;
  structure: DepositStructure | null;
  notEvaluatedFees: string[];
  assumptions: string[];
}

export interface DepositGroup {
  productType: DepositProductType;
  basis: "replay" | "structure";
  replayWindow: { start: string; end: string } | null;
  reason: string | null;
  ranked: DepositRanked[];
}

/** Every answer the route gives with status 200. */
export type DepositAccountsResponse =
  | {
      success: true;
      status: "disabled" | "state_missing" | "state_unsupported" | "no_bank" | "banks_not_read";
    }
  | { success: true; status: "evaluated"; groups: DepositGroup[]; assumptions: string[] };

/** The engine's answer did not have the shape the browser's answer is read from. */
export class AcctOutputUnexpected extends Error {
  readonly what: string;
  constructor(what: string) {
    super("deposit account evaluation output unexpected: " + what);
    this.name = "AcctOutputUnexpected";
    this.what = what;
  }
}

/**
 * A code the engine writes: ASCII letters of either case, digits, underscores
 * and colons, 1 to 80 of them. Capitals are allowed because the engine writes
 * at least one code with one (variable_rate_held_at_asOf); a space, any other
 * punctuation or a non-ASCII character is not.
 */
const ENGINE_CODE = /^[A-Za-z0-9_:]{1,80}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRODUCT_TYPES: ReadonlyArray<DepositProductType> = ["checking", "savings_mmda"];
const NEGATIVE_START_PREFIX = "start_balance_negative_reconstructed:";

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fail(what: string): never {
  throw new AcctOutputUnexpected(what);
}

function objectOf(value: unknown, what: string): Record<string, unknown> {
  const o = recordOf(value);
  return o === null ? fail(what) : o;
}

function arrayOf(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : fail(what);
}

function intOf(value: unknown, what: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : fail(what);
}

function countOf(value: unknown, what: string): number {
  const n = intOf(value, what);
  return n >= 0 ? n : fail(what);
}

function boolOf(value: unknown, what: string): boolean {
  return typeof value === "boolean" ? value : fail(what);
}

function codeOf(value: unknown, what: string): string {
  return typeof value === "string" && ENGINE_CODE.test(value) ? value : fail(what);
}

function codesOf(value: unknown, what: string): string[] {
  return arrayOf(value, what).map((c) => codeOf(c, what));
}

function replayOf(value: unknown, hideDays: boolean): DepositReplay {
  const r = objectOf(value, "replay");
  const byKind = objectOf(r.feesByKind, "feesByKind");
  const feesByKind: Record<string, number> = {};
  for (const kind of Object.keys(byKind)) {
    feesByKind[codeOf(kind, "feesByKind")] = intOf(byKind[kind], "feesByKind");
  }
  const negativeDays = countOf(r.negativeDays, "negativeDays");
  const feeDays = countOf(r.feeDays, "feeDays");
  const longestNegativeRunDays = countOf(r.longestNegativeRunDays, "longestNegativeRunDays");
  return {
    feesCents: intOf(r.feesCents, "feesCents"),
    feesByKind,
    interestCents: intOf(r.interestCents, "interestCents"),
    bonusCents: intOf(r.bonusCents, "bonusCents"),
    netCents: intOf(r.netCents, "netCents"),
    waivedCycles: countOf(r.waivedCycles, "waivedCycles"),
    overdraftItems: countOf(r.overdraftItems, "overdraftItems"),
    unfavorableReads: codesOf(r.unfavorableReads, "unfavorableReads"),
    negativeDays: hideDays ? null : negativeDays,
    feeDays: hideDays ? null : feeDays,
    longestNegativeRunDays: hideDays ? null : longestNegativeRunDays,
  };
}

function structureOf(value: unknown): DepositStructure {
  const s = objectOf(value, "structure");
  return {
    maintenanceFree: boolOf(s.maintenanceFree, "maintenanceFree"),
    overdraftFree: boolOf(s.overdraftFree, "overdraftFree"),
    lowestTierApyBps: countOf(s.lowestTierApyBps, "lowestTierApyBps"),
  };
}

/** productId -> the names the catalog record gives, for every record with a string productId. */
function catalogNames(
  catalog: readonly unknown[]
): Map<string, { productName: string | null; institutionName: string | null }> {
  const names = new Map<string, { productName: string | null; institutionName: string | null }>();
  for (let i = 0; i < catalog.length; i++) {
    const rec = recordOf(catalog[i]);
    if (rec === null || typeof rec.productId !== "string") continue;
    const institution = recordOf(rec.institution);
    names.set(rec.productId, {
      productName: typeof rec.productName === "string" ? rec.productName : null,
      institutionName:
        institution !== null && typeof institution.name === "string" ? institution.name : null,
    });
  }
  return names;
}

/**
 * The browser's answer, read from the engine's answer (taken as unknown and
 * checked here) and the catalog it was given.
 *
 * Passed on: each group's type, basis, replay window and reason, and for each
 * ranked product its rank, its replay or structure figures, the fees it was
 * not evaluated on and the assumptions it carries, with its name and its
 * institution's name from the catalog record; and the answer's top-level
 * assumptions. Every code must be of the engine's code form (ENGINE_CODE:
 * ASCII letters, digits, underscores and colons).
 *
 * Left out: the input hash (a fingerprint of the user's accounts,
 * transactions and state), the engine version, the products the engine
 * rejected or excluded and why, and the data issues, one of which names a
 * bank account. The one data issue the screens need, a group whose starting
 * balance was reconstructed as negative, is applied here instead: that
 * group's day counts are sent as null.
 *
 * Throws AcctOutputUnexpected when any of it is missing or of another shape,
 * or when a ranked product is not in the catalog; a part is never dropped
 * quietly, since a ranking without one of its assumptions reads as one
 * without a caveat. `counts` is for the log only.
 */
export function pickDepositAccountsAnswer(
  answer: unknown,
  catalog: readonly unknown[]
): {
  groups: DepositGroup[];
  assumptions: string[];
  counts: { ranked: number; rejected: number; excluded: number };
} {
  const a = objectOf(answer, "answer");
  const names = catalogNames(catalog);

  const hidden = new Set<string>();
  const issues = arrayOf(a.dataIssues, "dataIssues");
  for (let i = 0; i < issues.length; i++) {
    const reason = objectOf(issues[i], "dataIssues").reason;
    if (typeof reason !== "string") fail("dataIssues");
    if (reason.indexOf(NEGATIVE_START_PREFIX) === 0) hidden.add(reason.slice(NEGATIVE_START_PREFIX.length));
  }

  const rawGroups = arrayOf(a.groups, "groups");
  if (rawGroups.length !== PRODUCT_TYPES.length) fail("groups");
  const seenTypes = new Set<string>();
  let ranked = 0;
  const groups: DepositGroup[] = rawGroups.map((raw) => {
    const g = objectOf(raw, "group");
    const productType = PRODUCT_TYPES.find((t) => t === g.productType);
    if (productType === undefined || seenTypes.has(productType)) fail("productType");
    seenTypes.add(productType);
    const basis = g.basis === "replay" || g.basis === "structure" ? g.basis : fail("basis");
    let replayWindow: DepositGroup["replayWindow"] = null;
    let reason: string | null = null;
    if (basis === "replay") {
      const w = objectOf(g.replayWindow, "replayWindow");
      if (typeof w.start !== "string" || !DATE.test(w.start)) fail("replayWindow");
      if (typeof w.end !== "string" || !DATE.test(w.end)) fail("replayWindow");
      replayWindow = { start: w.start, end: w.end };
      if (g.reason !== null) fail("reason");
    } else {
      if (g.replayWindow !== null) fail("replayWindow");
      reason = codeOf(g.reason, "reason");
    }
    const hideDays = hidden.has(productType);
    const items = arrayOf(g.ranked, "ranked").map((rawItem): DepositRanked => {
      const r = objectOf(rawItem, "ranked");
      if (typeof r.productId !== "string") fail("productId");
      const named = names.get(r.productId);
      if (named === undefined) fail("productId");
      const rank = intOf(r.rank, "rank");
      if (rank < 1) fail("rank");
      const replay = basis === "replay" ? replayOf(r.replay, hideDays) : null;
      if (basis === "structure" && r.replay !== null) fail("replay");
      const structure = basis === "structure" ? structureOf(r.structure) : null;
      if (basis === "replay" && r.structure !== null) fail("structure");
      return {
        productId: r.productId,
        productName: named.productName,
        institutionName: named.institutionName,
        rank,
        replay,
        structure,
        notEvaluatedFees: codesOf(r.notEvaluatedFees, "notEvaluatedFees"),
        assumptions: codesOf(r.assumptions, "assumptions"),
      };
    });
    ranked += items.length;
    return { productType, basis, replayWindow, reason, ranked: items };
  });

  return {
    groups,
    assumptions: codesOf(a.assumptions, "assumptions"),
    counts: {
      ranked,
      rejected: arrayOf(a.rejected, "rejected").length,
      excluded: arrayOf(a.excluded, "excluded").length,
    },
  };
}
