import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./sourceProbe";
import type { DepositAccountsResponse, DepositGroup, DepositRanked } from "../depositAccounts";
import type { DepositLoad } from "../depositAccountsClient";
import { settingsEntryHref } from "../settingsBackTarget";
import {
  DEPOSIT_UI,
  depositAccountsView,
  formatApyBps,
  formatWindowDay,
  type DepositScreen,
} from "../depositAccountsView";

/**
 * What the deposit account screen draws, executed.
 *
 * Mutations and the test each one turns red:
 *   V1  a state given another state's sentence or link, the sign-in link
 *       drawn for anything but an ended session, or a sign-in that could not
 *       be confirmed drawn as an ordinary failure
 *   V2  products sorted by rank, or a rank drawn
 *   V3  a figure drawn that the answer did not send (a sum, say), or the
 *       months a monthly fee was waived drawn
 *   V4  one of the three caution conditions dropped
 *   V5  a code put into words beside the caution, or more than one caution
 *   V6  the note on the answer's own assumptions dropped
 *   V7  a hidden day count drawn as 0
 *   V8  a rate rounded or cut to one decimal
 *   V9  a rate of 0 drawn as a figure
 *   V10 a window date drawn without its year
 *   V11 a sentence calling an account recommended or best, or wording an
 *       amount as money the user stands to get
 *   V12 the opening conditions drawn outside the comparison, or twice
 *   V13 a missing name drawn as "null", or a blank institution drawn
 *   V14 a negative net amount drawn without its sign
 *   V15 an empty group dropped instead of saying so
 *   V16 the settings link made bare /settings, or naming another screen
 *   V17 any sentence or label the screen shows changed from the reviewed
 *       wording, or one added or removed, without this test changed with it
 *   V18 a replayed product whose rate is not known drawing its interest or
 *       net amount as a figure, or another of its rows drawn as not known
 *   V19 such a product left among the known-rate products, either part
 *       reordered, the heading and its sentence drawn with no such product,
 *       or a structure group split
 *   V20 the last-checked-rate note drawn per product, drawn for a product whose
 *       rate is not known, missing when a known variable-rate product is
 *       listed, or drawn in a structure group
 *   V21 a structure product whose rate is not known drawing its rate as a
 *       figure or as none counted, a known rate of 0 drawn as not known, its
 *       other rows changed, or the structure group split or given a rate note
 *   V22 a structure group split or given a rate note because a product in it
 *       carries a replay, or a product with no replay in a replayed group
 *       moved to the unknown-rate part
 *   V23 the order sentence drawn whether or not the group lists a product
 *       whose rate is known, dropped from a group that lists one, from an
 *       empty group or from a structure group, the rate note worded as the
 *       rate today, or the screen drawing either sentence outside the
 *       known-rate list's own condition or after that list
 */

function replay(over: Partial<NonNullable<DepositRanked["replay"]>> = {}): NonNullable<DepositRanked["replay"]> {
  return {
    feesCents: 1200,
    feesByKind: { monthly_maintenance: 1200 },
    interestCents: 3,
    bonusCents: 500,
    netCents: -697,
    waivedCycles: 9,
    overdraftItems: 1,
    unfavorableReads: [],
    negativeDays: 4,
    feeDays: 12,
    longestNegativeRunDays: 2,
    ...over,
  };
}

function replayItem(over: Partial<DepositRanked> = {}): DepositRanked {
  return {
    productId: "p-1",
    productName: "One Checking",
    institutionName: "Bank One",
    rank: 1,
    replay: replay(),
    structure: null,
    notEvaluatedFees: [],
    assumptions: [],
    ...over,
  };
}

function structureItem(over: Partial<DepositRanked> = {}): DepositRanked {
  return {
    productId: "p-2",
    productName: "Two Savings",
    institutionName: "Bank Two",
    rank: 1,
    replay: null,
    structure: { maintenanceFree: true, overdraftFree: false, lowestTierApyBps: 400 },
    notEvaluatedFees: [],
    assumptions: [],
    ...over,
  };
}

function replayGroup(ranked: DepositRanked[]): DepositGroup {
  return {
    productType: "checking",
    basis: "replay",
    replayWindow: { start: "2025-11-01", end: "2026-10-31" },
    reason: null,
    ranked,
  };
}

function structureGroup(ranked: DepositRanked[]): DepositGroup {
  return {
    productType: "savings_mmda",
    basis: "structure",
    replayWindow: null,
    reason: "no_accounts_of_type",
    ranked,
  };
}

function evaluated(groups: DepositGroup[], assumptions: string[] = []): DepositLoad {
  return { kind: "answer", answer: { success: true, status: "evaluated", groups, assumptions } };
}

function simple(status: Exclude<DepositAccountsResponse["status"], "evaluated">): DepositLoad {
  return { kind: "answer", answer: { success: true, status } };
}

function compared(load: DepositLoad): Extract<DepositScreen, { kind: "compared" }> {
  const screen = depositAccountsView(load);
  if (screen.kind !== "compared") throw new Error(`expected a comparison, got ${screen.kind}`);
  return screen;
}

/** Every string anywhere in a value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (typeof value === "object" && value !== null) Object.values(value).forEach((v) => strings(v, out));
  return out;
}

const EVERY_LOAD: DepositLoad[] = [
  { kind: "session_ended" },
  { kind: "session_unconfirmed" },
  { kind: "failed" },
  simple("disabled"),
  simple("state_missing"),
  simple("state_unsupported"),
  simple("no_bank"),
  simple("banks_not_read"),
  evaluated([replayGroup([replayItem()]), structureGroup([structureItem()])], ["flows_replayed_as_is"]),
];

describe("the states (V1, V16)", () => {
  it("V1 each state has its own sentence and link", () => {
    expect(depositAccountsView(null)).toEqual({ kind: "loading", line: DEPOSIT_UI.loading });
    expect(depositAccountsView(simple("disabled"))).toEqual({ kind: "notice", line: DEPOSIT_UI.disabled, link: null });
    expect(depositAccountsView(simple("state_unsupported"))).toEqual({
      kind: "notice",
      line: DEPOSIT_UI.stateUnsupported,
      link: null,
    });
    expect(depositAccountsView(simple("no_bank"))).toEqual({
      kind: "notice",
      line: DEPOSIT_UI.noBank,
      link: { href: "/money", label: DEPOSIT_UI.goToMoney },
    });
    expect(depositAccountsView(simple("banks_not_read"))).toEqual({
      kind: "notice",
      line: DEPOSIT_UI.banksNotRead,
      link: { href: "/money", label: DEPOSIT_UI.goToMoney },
    });
    const missing = depositAccountsView(simple("state_missing"));
    expect(missing.kind).toBe("notice");
    expect(missing.kind === "notice" && missing.line).toBe(DEPOSIT_UI.stateMissing);
    expect(missing.kind === "notice" && missing.link?.label).toBe(DEPOSIT_UI.goToSettings);
    expect(depositAccountsView({ kind: "session_ended" })).toEqual({
      kind: "notice",
      line: DEPOSIT_UI.sessionEnded,
      link: { href: "/login", label: DEPOSIT_UI.signIn },
    });
    expect(depositAccountsView({ kind: "session_unconfirmed" })).toEqual({
      kind: "unconfirmed",
      line: DEPOSIT_UI.sessionUnconfirmed,
      retry: DEPOSIT_UI.tryAgain,
    });
    for (const load of EVERY_LOAD) {
      const screen = depositAccountsView(load);
      expect(strings(screen).indexOf("/login") >= 0, load.kind).toBe(load.kind === "session_ended");
      expect(screen.kind === "unconfirmed", load.kind).toBe(load.kind === "session_unconfirmed");
    }
    expect(depositAccountsView({ kind: "failed" })).toEqual({
      kind: "failed",
      line: DEPOSIT_UI.failed,
      retry: DEPOSIT_UI.tryAgain,
    });

    const lines = [
      DEPOSIT_UI.loading,
      DEPOSIT_UI.disabled,
      DEPOSIT_UI.stateMissing,
      DEPOSIT_UI.stateUnsupported,
      DEPOSIT_UI.noBank,
      DEPOSIT_UI.banksNotRead,
      DEPOSIT_UI.failed,
      DEPOSIT_UI.sessionEnded,
      DEPOSIT_UI.sessionUnconfirmed,
    ];
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("V16 the settings link opens settings as from the plan screen", () => {
    const missing = depositAccountsView(simple("state_missing"));
    const href = missing.kind === "notice" ? missing.link?.href : undefined;
    expect(href).toBe("/settings?from=/plan");
    expect(href).toBe(settingsEntryHref("/plan"));
  });
});

describe("the comparison (V2 to V15)", () => {
  it("V2 lists products in the order they came, with no rank drawn", () => {
    const screen = compared(
      evaluated([
        replayGroup([]),
        structureGroup([
          structureItem({ productId: "b", productName: "Beta Savings", rank: 7 }),
          structureItem({ productId: "a", productName: "Alpha Savings", rank: 3 }),
        ]),
      ])
    );
    expect(screen.groups[1].products.map((p) => p.name)).toEqual(["Beta Savings", "Alpha Savings"]);
    for (const product of screen.groups[1].products) {
      expect(Object.keys(product).sort()).toEqual(["caution", "institution", "key", "name", "rows"]);
    }
    for (const s of strings(screen)) expect(s, s).not.toMatch(/\b[37]\b/);
  });

  it("V3 draws only figures the answer sent, and not the months a fee was waived", () => {
    const screen = compared(evaluated([replayGroup([replayItem()]), structureGroup([structureItem()])]));
    const replayRows = screen.groups[0].products[0].rows;
    // The answer's replay figures, as drawn. The waived months (9 here) are
    // sent but not drawn, so they are not in this list.
    const sent = new Set(["$12.00", "$0.03", "$5.00", "-$6.97", "1", "4", "12", "2"]);
    for (const row of replayRows) {
      if (/\d/.test(row.value)) expect(sent.has(row.value), `${row.label}: ${row.value}`).toBe(true);
    }
    // Eight rows: fees, interest, bonus, net, overdraft items and the three day counts.
    // (Nine in the first plan; the waived-months row is not drawn.)
    expect(replayRows).toHaveLength(8);
    expect(replayRows.map((r) => r.value)).not.toContain("9");
    expect(replayRows.map((r) => r.label).join(" ")).not.toMatch(/months? .*waived/i);
    expect(Object.values(DEPOSIT_UI).filter((v) => typeof v === "string").join(" ")).not.toMatch(
      /Months its monthly fee would have been waived/
    );

    const structureRows = screen.groups[1].products[0].rows;
    for (const row of structureRows) {
      if (/\d/.test(row.value)) expect(row.value, row.label).toBe("4.00%");
    }
  });

  it("V4 each of the three conditions alone gives the caution, and none gives none", () => {
    const none = compared(evaluated([replayGroup([replayItem()]), structureGroup([])]));
    expect(none.groups[0].products[0].caution).toBeNull();
    const cases: Array<[string, DepositRanked]> = [
      ["an assumption", replayItem({ assumptions: ["day_count_365"] })],
      ["an unfavorable read", replayItem({ replay: replay({ unfavorableReads: ["fee_tier_unclear"] }) })],
      ["a fee left out", replayItem({ notEvaluatedFees: ["wire_out"] })],
    ];
    for (const [name, item] of cases) {
      const screen = compared(evaluated([replayGroup([item]), structureGroup([])]));
      expect(screen.groups[0].products[0].caution, name).toBe(DEPOSIT_UI.caution);
    }
    const structured = compared(
      evaluated([replayGroup([]), structureGroup([structureItem({ notEvaluatedFees: ["paper_statement"] })])])
    );
    expect(structured.groups[1].products[0].caution).toBe(DEPOSIT_UI.caution);
  });

  it("V5 one caution per product, and no code in anything drawn", () => {
    const item = replayItem({
      assumptions: ["day_count_365", "variable_rate_held_at_asOf"],
      notEvaluatedFees: ["wire_out"],
      replay: replay({ unfavorableReads: ["fee_tier_unclear"] }),
    });
    const screen = compared(evaluated([replayGroup([item]), structureGroup([structureItem()])], ["flows_replayed_as_is"]));
    const all = strings(screen);
    expect(all.filter((s) => s === DEPOSIT_UI.caution)).toHaveLength(1);
    const drawn = JSON.stringify(screen);
    for (const code of [
      "day_count_365",
      "variable_rate_held_at_asOf",
      "wire_out",
      "fee_tier_unclear",
      "flows_replayed_as_is",
      "no_accounts_of_type",
      "monthly_maintenance",
      "p-1",
      "p-2",
    ]) {
      expect(drawn, code).not.toContain(code);
    }
  });

  it("V6 the answer's own assumptions give one note above the groups", () => {
    expect(compared(evaluated([replayGroup([]), structureGroup([])], ["x"])).assumptionsNote).toBe(
      DEPOSIT_UI.assumptionsNote
    );
    expect(compared(evaluated([replayGroup([]), structureGroup([])], [])).assumptionsNote).toBeNull();
  });

  it("V7 hidden day counts are not drawn at all", () => {
    const item = replayItem({ replay: replay({ negativeDays: null, feeDays: null, longestNegativeRunDays: null }) });
    const rows = compared(evaluated([replayGroup([item]), structureGroup([])])).groups[0].products[0].rows;
    const labels = rows.map((r) => r.label);
    expect(labels).not.toContain(DEPOSIT_UI.negativeDays);
    expect(labels).not.toContain(DEPOSIT_UI.feeDays);
    expect(labels).not.toContain(DEPOSIT_UI.longestNegativeRun);
    // Five rows: fees, interest, bonus, net and overdraft items.
    // (Six in the first plan; the waived-months row is not drawn.)
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.value)).not.toContain("0");
  });

  it("V8 a structure product's rows, and its rate to two decimals", () => {
    const rows = compared(evaluated([replayGroup([]), structureGroup([structureItem()])])).groups[1].products[0].rows;
    expect(rows).toEqual([
      { label: DEPOSIT_UI.maintenanceFree, value: DEPOSIT_UI.yes, figure: false },
      { label: DEPOSIT_UI.overdraftFree, value: DEPOSIT_UI.no, figure: false },
      { label: DEPOSIT_UI.rate, value: "4.00%", figure: true },
    ]);
    expect(formatApyBps(400)).toBe("4.00%");
    expect(formatApyBps(410)).toBe("4.10%");
    expect(formatApyBps(5)).toBe("0.05%");
    expect(formatApyBps(1234)).toBe("12.34%");
    expect(formatApyBps(1)).toBe("0.01%");
  });

  it("V9 a rate of 0 is a sentence, not a figure", () => {
    const item = structureItem({ structure: { maintenanceFree: false, overdraftFree: true, lowestTierApyBps: 0 } });
    const rows = compared(evaluated([replayGroup([]), structureGroup([item])])).groups[1].products[0].rows;
    expect(rows[2]).toEqual({ label: DEPOSIT_UI.rate, value: DEPOSIT_UI.noRate, figure: false });
    expect(DEPOSIT_UI.noRate).toBe("None counted");
  });

  it("V10 the replay window names both dates with their years", () => {
    const screen = compared(evaluated([replayGroup([replayItem()]), structureGroup([])]));
    expect(screen.groups[0].basis).toBe(DEPOSIT_UI.replayBasis("Nov 1, 2025", "Oct 31, 2026"));
    expect(screen.groups[0].basis).toContain("Nov 1, 2025");
    expect(screen.groups[0].basis).toContain("Oct 31, 2026");
    expect(screen.groups[0].order).toBe(DEPOSIT_UI.replayOrder);
    expect(screen.groups[1].basis).toBe(DEPOSIT_UI.structureBasis);
    expect(screen.groups[1].order).toBe(DEPOSIT_UI.structureOrder);
    expect(formatWindowDay("2026-02-05")).toBe("Feb 5, 2026");
    expect(formatWindowDay("2026-13-05")).toBe("2026-13-05");
  });

  it("V11 no sentence recommends, ranks or promises", () => {
    const forbidden =
      /\b(recommend\w*|best|top|winner|rank\w*|should|will|you'll|earn\w*|save|saving you|gain\w*|profit\w*)\b|#\d/i;
    const copy: string[] = [];
    for (const value of Object.values(DEPOSIT_UI)) {
      if (typeof value === "string") copy.push(value);
      else if (typeof value === "function") copy.push(value("Nov 1, 2025", "Oct 31, 2026"));
      else copy.push(...strings(value));
    }
    expect(copy.length).toBeGreaterThan(30);
    for (const s of copy) expect(s, s).not.toMatch(forbidden);
    for (const load of EVERY_LOAD) {
      for (const s of strings(depositAccountsView(load))) expect(s, s).not.toMatch(forbidden);
    }
  });

  it("V12 the opening conditions are drawn with the comparison only, once", () => {
    for (const load of EVERY_LOAD) {
      const screen = depositAccountsView(load);
      const times = strings(screen).filter((s) => s === DEPOSIT_UI.requirements).length;
      expect(times, screen.kind).toBe(screen.kind === "compared" ? 1 : 0);
    }
    expect(DEPOSIT_UI.requirements).toContain("minimum age");
    expect(DEPOSIT_UI.requirements).toContain("US address");
    expect(DEPOSIT_UI.requirements).toContain("taxpayer ID number");
  });

  it("V13 a missing name gets a stand-in, and a missing institution is left out", () => {
    const screen = compared(
      evaluated([
        replayGroup([
          replayItem({ productName: null, institutionName: null }),
          replayItem({ productName: "  ", institutionName: " " }),
          replayItem(),
        ]),
        structureGroup([]),
      ])
    );
    const products = screen.groups[0].products;
    expect(products.map((p) => p.name)).toEqual([DEPOSIT_UI.unnamed, DEPOSIT_UI.unnamed, "One Checking"]);
    expect(products.map((p) => p.institution)).toEqual([null, null, "Bank One"]);
    expect(JSON.stringify(screen)).not.toContain("null\"");
  });

  it("V14 a negative net amount keeps its sign", () => {
    const rows = (net: number) =>
      compared(evaluated([replayGroup([replayItem({ replay: replay({ netCents: net }) })]), structureGroup([])]))
        .groups[0].products[0].rows;
    expect(rows(-697).find((r) => r.label === DEPOSIT_UI.net)?.value).toBe("-$6.97");
    expect(rows(250).find((r) => r.label === DEPOSIT_UI.net)?.value).toBe("$2.50");
  });

  it("V15 an empty group says so and keeps its title", () => {
    const screen = compared(evaluated([replayGroup([]), structureGroup([structureItem()])]));
    expect(screen.groups).toHaveLength(2);
    expect(screen.groups[0].title).toBe(DEPOSIT_UI.groupTitle.checking);
    expect(screen.groups[0].empty).toBe(DEPOSIT_UI.emptyGroup);
    expect(screen.groups[0].products).toEqual([]);
    expect(screen.groups[1].empty).toBeNull();
  });
});

describe("products whose rate is not known, and variable rates (V18 to V23)", () => {
  const UNKNOWN = "rate_unknown_zero";
  const VARIABLE = "variable_rate_held_at_asOf";

  it("V18 interest and net are not known; every other row stays a figure", () => {
    const item = replayItem({ assumptions: [UNKNOWN], replay: replay({ interestCents: 0, netCents: -700 }) });
    const screen = compared(evaluated([replayGroup([item]), structureGroup([])]));
    const rows = screen.groups[0].unknownRate?.products[0].rows ?? [];
    expect(rows).toEqual([
      { label: DEPOSIT_UI.fees, value: "$12.00", figure: true },
      { label: DEPOSIT_UI.interest, value: DEPOSIT_UI.notKnown, figure: false },
      { label: DEPOSIT_UI.bonus, value: "$5.00", figure: true },
      { label: DEPOSIT_UI.net, value: DEPOSIT_UI.notKnown, figure: false },
      { label: DEPOSIT_UI.overdraftItems, value: "1", figure: true },
      { label: DEPOSIT_UI.negativeDays, value: "4", figure: true },
      { label: DEPOSIT_UI.longestNegativeRun, value: "2", figure: true },
      { label: DEPOSIT_UI.feeDays, value: "12", figure: true },
    ]);
    const drawn = JSON.stringify(screen);
    expect(drawn).not.toContain("$0.00");
    expect(drawn).not.toContain("-$7.00");
    expect(drawn).not.toContain(UNKNOWN);
    expect(drawn).not.toContain(VARIABLE);
    // A known rate keeps its figures.
    const knownRows = compared(evaluated([replayGroup([replayItem()]), structureGroup([])])).groups[0].products[0].rows;
    expect(knownRows[1]).toEqual({ label: DEPOSIT_UI.interest, value: "$0.03", figure: true });
    expect(knownRows[3]).toEqual({ label: DEPOSIT_UI.net, value: "-$6.97", figure: true });
  });

  it("V19 unknown-rate products come after the others, under their own heading, each part in the order given", () => {
    const screen = compared(
      evaluated([
        replayGroup([
          replayItem({ productName: "A", assumptions: [UNKNOWN] }),
          replayItem({ productName: "B" }),
          replayItem({ productName: "C", assumptions: [VARIABLE, UNKNOWN] }),
          replayItem({ productName: "D", assumptions: [VARIABLE] }),
        ]),
        structureGroup([structureItem({ assumptions: [UNKNOWN] })]),
      ])
    );
    const g = screen.groups[0];
    expect(g.products.map((p) => p.name)).toEqual(["B", "D"]);
    expect(g.unknownRate).not.toBeNull();
    expect(g.unknownRate?.title).toBe(DEPOSIT_UI.unknownRateTitle);
    expect(g.unknownRate?.line).toBe(DEPOSIT_UI.unknownRateLine);
    expect(g.unknownRate?.products.map((p) => p.name)).toEqual(["A", "C"]);
    expect(g.empty).toBeNull();
    // Keys stay unique across both parts.
    const keys = g.products.concat(g.unknownRate?.products ?? []).map((p) => p.key);
    expect(new Set(keys).size).toBe(4);

    // No unknown-rate product: no heading, no sentence, order as given.
    const plain = compared(
      evaluated([replayGroup([replayItem({ productName: "X" }), replayItem({ productName: "Y" })]), structureGroup([])])
    ).groups[0];
    expect(plain.unknownRate).toBeNull();
    expect(plain.products.map((p) => p.name)).toEqual(["X", "Y"]);
    expect(strings(plain)).not.toContain(DEPOSIT_UI.unknownRateTitle);
    expect(strings(plain)).not.toContain(DEPOSIT_UI.unknownRateLine);

    // A structure group is not split; its unknown-rate product draws the rate as not known (V21).
    const s = screen.groups[1];
    expect(s.unknownRate).toBeNull();
    expect(s.products.map((p) => p.name)).toEqual(["Two Savings"]);
    expect(s.products[0].rows).toEqual([
      { label: DEPOSIT_UI.maintenanceFree, value: DEPOSIT_UI.yes, figure: false },
      { label: DEPOSIT_UI.overdraftFree, value: DEPOSIT_UI.no, figure: false },
      { label: DEPOSIT_UI.rate, value: DEPOSIT_UI.notKnown, figure: false },
    ]);
  });

  it("V20 the last-checked-rate note is drawn once per replayed group, only for a known variable rate", () => {
    const note = (items: DepositRanked[]) =>
      compared(evaluated([replayGroup(items), structureGroup([])])).groups[0].rateNote;
    expect(note([replayItem({ assumptions: [VARIABLE] }), replayItem()])).toBe(DEPOSIT_UI.variableRateNote);
    expect(note([replayItem({ assumptions: [VARIABLE, UNKNOWN] })])).toBeNull();
    expect(note([replayItem({ assumptions: [UNKNOWN] })])).toBeNull();
    expect(note([replayItem({ assumptions: ["day_count_365"] })])).toBeNull();
    expect(note([])).toBeNull();

    const screen = compared(
      evaluated([
        replayGroup([replayItem({ assumptions: [VARIABLE] }), replayItem({ assumptions: [VARIABLE] })]),
        structureGroup([structureItem({ assumptions: [VARIABLE] })]),
      ])
    );
    expect(strings(screen).filter((s) => s === DEPOSIT_UI.variableRateNote)).toHaveLength(1);
    for (const product of screen.groups[0].products) {
      expect(strings(product)).not.toContain(DEPOSIT_UI.variableRateNote);
    }
    expect(screen.groups[1].rateNote).toBeNull();
  });

  it("V21 in a structure group, a rate not known and a known rate of 0 are drawn apart", () => {
    const unknownRate = structureItem({
      productName: "Unknown Savings",
      assumptions: [UNKNOWN],
      structure: { maintenanceFree: true, overdraftFree: false, lowestTierApyBps: 0 },
    });
    const zeroRate = structureItem({
      productName: "Zero Savings",
      structure: { maintenanceFree: false, overdraftFree: true, lowestTierApyBps: 0 },
    });
    const screen = compared(evaluated([replayGroup([]), structureGroup([unknownRate, zeroRate])]));
    const s = screen.groups[1];
    expect(s.unknownRate).toBeNull();
    expect(s.rateNote).toBeNull();
    expect(s.products.map((p) => p.name)).toEqual(["Unknown Savings", "Zero Savings"]);
    expect(s.products[0].rows).toEqual([
      { label: DEPOSIT_UI.maintenanceFree, value: DEPOSIT_UI.yes, figure: false },
      { label: DEPOSIT_UI.overdraftFree, value: DEPOSIT_UI.no, figure: false },
      { label: DEPOSIT_UI.rate, value: DEPOSIT_UI.notKnown, figure: false },
    ]);
    expect(s.products[1].rows).toEqual([
      { label: DEPOSIT_UI.maintenanceFree, value: DEPOSIT_UI.no, figure: false },
      { label: DEPOSIT_UI.overdraftFree, value: DEPOSIT_UI.yes, figure: false },
      { label: DEPOSIT_UI.rate, value: DEPOSIT_UI.noRate, figure: false },
    ]);
    expect(DEPOSIT_UI.notKnown).not.toBe(DEPOSIT_UI.noRate);
    expect(JSON.stringify(screen)).not.toContain("0.00%");
    expect(JSON.stringify(screen)).not.toContain(UNKNOWN);
  });

  it("V22 grouping follows the group's basis and the product's replay, for every pairing the type allows", () => {
    // A structure group holding products that carry a replay: one whose rate
    // is not known, one with a known variable rate. Not split, no rate note.
    const structureWithReplay = compared(
      evaluated([
        replayGroup([]),
        structureGroup([
          structureItem({ productName: "S-Unknown", replay: replay(), assumptions: [UNKNOWN] }),
          structureItem({ productName: "S-Variable", replay: replay(), assumptions: [VARIABLE] }),
        ]),
      ])
    ).groups[1];
    expect(structureWithReplay.unknownRate).toBeNull();
    expect(structureWithReplay.rateNote).toBeNull();
    expect(structureWithReplay.products.map((p) => p.name)).toEqual(["S-Unknown", "S-Variable"]);

    // A replayed group holding a product with no replay whose rate is not
    // known: it stays among the products, and no unknown-rate part is drawn.
    const replayedWithoutReplay = compared(
      evaluated([
        replayGroup([
          replayItem({ productName: "R-Known" }),
          replayItem({
            productName: "R-NoReplay",
            replay: null,
            structure: { maintenanceFree: true, overdraftFree: true, lowestTierApyBps: 0 },
            assumptions: [UNKNOWN],
          }),
        ]),
        structureGroup([]),
      ])
    ).groups[0];
    expect(replayedWithoutReplay.products.map((p) => p.name)).toEqual(["R-Known", "R-NoReplay"]);
    expect(replayedWithoutReplay.unknownRate).toBeNull();
  });

  it("V23 the order sentence and the rate note go with the known-rate products, and only with them", () => {
    const screenOf = (items: DepositRanked[]) =>
      compared(evaluated([replayGroup(items), structureGroup([structureItem({ assumptions: [UNKNOWN] })])]));

    // Every product's rate is not known: no order sentence, no rate note.
    const allUnknown = screenOf([
      replayItem({ productName: "U1", assumptions: [UNKNOWN] }),
      replayItem({ productName: "U2", assumptions: [VARIABLE, UNKNOWN] }),
    ]);
    expect(allUnknown.groups[0].order).toBeNull();
    expect(allUnknown.groups[0].rateNote).toBeNull();
    expect(allUnknown.groups[0].products).toEqual([]);
    expect(allUnknown.groups[0].empty).toBeNull();
    expect(allUnknown.groups[0].unknownRate?.products.map((p) => p.name)).toEqual(["U1", "U2"]);
    expect(strings(allUnknown)).not.toContain(DEPOSIT_UI.replayOrder);
    expect(strings(allUnknown)).not.toContain(DEPOSIT_UI.variableRateNote);

    // Mixed: the order sentence stays, and the note is drawn once, in the new wording.
    const mixed = screenOf([
      replayItem({ productName: "K", assumptions: [VARIABLE] }),
      replayItem({ productName: "U", assumptions: [UNKNOWN] }),
    ]);
    expect(mixed.groups[0].order).toBe(DEPOSIT_UI.replayOrder);
    expect(mixed.groups[0].rateNote).toBe(
      "Interest is counted at the rate each account had when we last checked. Rates can change."
    );
    expect(strings(mixed).filter((s) => s === DEPOSIT_UI.variableRateNote)).toHaveLength(1);
    expect(mixed.groups[0].products.map((p) => p.name)).toEqual(["K"]);
    expect(mixed.groups[0].unknownRate?.products.map((p) => p.name)).toEqual(["U"]);
    expect(DEPOSIT_UI.variableRateNote).not.toMatch(/today/i);

    // Known rates only, an empty group and a structure group: as before.
    expect(screenOf([replayItem()]).groups[0].order).toBe(DEPOSIT_UI.replayOrder);
    const emptyGroup = screenOf([]).groups[0];
    expect(emptyGroup.order).toBe(DEPOSIT_UI.replayOrder);
    expect(emptyGroup.empty).toBe(DEPOSIT_UI.emptyGroup);
    expect(emptyGroup.rateNote).toBeNull();
    expect(allUnknown.groups[1].order).toBe(DEPOSIT_UI.structureOrder);
    expect(compared(evaluated([replayGroup([]), structureGroup([])])).groups[1].order).toBe(DEPOSIT_UI.structureOrder);

    // The screen file (source text, comments removed; no DOM here): each
    // sentence is drawn once, inside the known-rate list's own condition, the
    // order sentence first, the note next, the list after both, and the
    // unknown-rate part after that condition has closed.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = path.resolve(here, "../../app/plan/deposit-accounts/DepositAccountsContent.tsx");
    const source = stripComments(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).replace(/\s+/g, " ");
    const listOpens = source.indexOf("{group.products.length > 0 && (");
    const orderAt = source.indexOf("{group.order !== null && <p");
    const noteAt = source.indexOf("{group.rateNote !== null && <p");
    const listAt = source.indexOf("{group.products.map(");
    const unknownAt = source.indexOf("{group.unknownRate !== null && (");
    expect(listOpens).toBeGreaterThan(-1);
    expect(orderAt).toBeGreaterThan(listOpens);
    expect(noteAt).toBeGreaterThan(orderAt);
    expect(listAt).toBeGreaterThan(noteAt);
    expect(unknownAt).toBeGreaterThan(listAt);
    // Nothing between the list's condition and the list closes that condition.
    expect(source.slice(listOpens, listAt)).not.toContain(")}");
    // The parenthesis that opens the list's condition is closed, by bracket
    // depth, after the list and before the unknown-rate part opens: that part
    // is outside the condition, so a group whose every rate is not known still
    // draws its products.
    const conditionOpen = listOpens + "{group.products.length > 0 && ".length;
    expect(source.charAt(conditionOpen)).toBe("(");
    let depth = 0;
    let conditionClose = -1;
    for (let i = conditionOpen; i < source.length; i++) {
      const c = source.charAt(i);
      if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) {
          conditionClose = i;
          break;
        }
      }
    }
    expect(conditionClose).toBeGreaterThan(listAt);
    expect(source.charAt(conditionClose + 1)).toBe("}");
    expect(unknownAt).toBeGreaterThan(conditionClose);
    expect(source.split("{group.order}").length - 1).toBe(1);
    expect(source.split("{group.rateNote}").length - 1).toBe(1);
    expect(source.split("group.order").length - 1).toBe(2);
    expect(source.split("group.rateNote").length - 1).toBe(2);
  });
});

describe("the wording (V17)", () => {
  it("V17 every sentence and label is the reviewed wording, word for word", () => {
    const shown: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(DEPOSIT_UI)) {
      shown[key] = typeof value === "function" ? value("Nov 1, 2025", "Oct 31, 2026") : value;
    }
    expect(shown).toEqual({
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
      },
      replayBasis:
        "Your transactions from Nov 1, 2025 to Oct 31, 2026, replayed as if they had gone through each account. Your accounts of this kind are treated as one balance.",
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
    });
  });
});
