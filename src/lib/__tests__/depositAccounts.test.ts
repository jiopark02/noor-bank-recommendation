import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateAccounts } from "@sungwon0162/cf-engine";
import {
  AcctOutputUnexpected,
  RESIDENCE_STATE_PATTERN,
  SUPPORTED_RESIDENCE_STATES,
  acctInputErrorCode,
  isResidenceState,
  isSupportedResidenceState,
  pickDepositAccountsAnswer,
  resolveDepositAccountsEnabled,
} from "../depositAccounts";
import { engineInputErrorCode } from "../plaidEngineAdapter";

/**
 * The deposit account evaluation's pure decisions, executed.
 *
 * Mutations and the test each one turns red:
 *   T2  the switch read as anything but exactly "on" (trimmed, any case,
 *       "not off")
 *   T14 a part of the engine's answer passed on without its shape checked,
 *       or the code form narrowed below a code the engine writes
 *   T15 the day counts sent for a group whose start balance was
 *       reconstructed as negative
 *   T19 the application's state form made to differ from the engine's
 *   U2  the users table's check made to differ from the application's form
 *   T11 a refusal message, or a value in it, returned as the code
 *   D2  a state added to, or removed from, the states the evaluation serves
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the switch", () => {
  it("T2 is on for exactly \"on\" and off for everything else", () => {
    for (const value of ["", "ON", " on", "on ", "On", "true", "1", "off", "yes"]) {
      vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", value);
      expect(resolveDepositAccountsEnabled(), JSON.stringify(value)).toBe(false);
    }
    vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", undefined);
    expect(resolveDepositAccountsEnabled()).toBe(false);
    vi.stubEnv("FINANCE_DEPOSIT_ACCOUNTS_STATE", "on");
    expect(resolveDepositAccountsEnabled()).toBe(true);
  });
});

/** A cash-flow input the engine accepts, with nothing in it. */
const EMPTY_CF = {
  schemaVersion: 1,
  now: "2026-12-09T12:00:00Z",
  today: "2026-12-09",
  dateBasis: "utc",
  currency: "USD",
  readWindow: { start: "2025-11-08", end: "2026-12-09" },
  period: { start: "2026-09-11", end: "2026-12-09" },
  accounts: [],
  connections: [],
  transactions: [],
  recurring: { streams: [], incomeStreams: [] },
};

function engineAccepts(state: unknown): boolean {
  try {
    evaluateAccounts({ schemaVersion: 1, cf: EMPTY_CF, residence: { state }, catalog: [] } as never);
    return true;
  } catch {
    return false;
  }
}

describe("the residence state's form", () => {
  it("T19 accepts exactly what the engine accepts", () => {
    const samples: unknown[] = [
      "CA", "NY", "ZZ", "ca", "Ca", "CAL", "C", "", "CA\n", "\nCA", " CA", "CA ", "C1", "ÀB", "ＣＡ",
      null, undefined, 12, ["CA"], { state: "CA" },
    ];
    for (const value of samples) {
      expect(isResidenceState(value), JSON.stringify(value)).toBe(engineAccepts(value));
    }
    expect(isResidenceState("CA")).toBe(true);
    expect(isResidenceState("ca")).toBe(false);
  });

  it("U2 the users table's check holds the application's pattern", () => {
    const sql = readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/20261209130000_users_residence_state.sql"),
      "utf8"
    ).replace(/--[^\n]*/g, "");
    const check = sql.match(
      /add constraint users_residence_state_format\s+check \(residence_state ~ '([^']+)'\);/
    );
    expect(check).not.toBeNull();
    expect((check as RegExpMatchArray)[1]).toBe(RESIDENCE_STATE_PATTERN.source);
    expect(RESIDENCE_STATE_PATTERN.flags).toBe("");
    // The DO block expects the same pattern back from the database.
    expect(sql).toContain(
      `'CHECK ((residence_state ~ ''${RESIDENCE_STATE_PATTERN.source}''::text))'`
    );
  });
});

describe("the states the evaluation serves", () => {
  it("D2 is exactly California, and the check matches the list exactly", () => {
    expect(SUPPORTED_RESIDENCE_STATES).toEqual(["CA"]);
    expect(isSupportedResidenceState("CA")).toBe(true);
    for (const value of ["NY", "TX", "DC", "ca", " CA", "CA ", "", "C", "CAL"]) {
      expect(isSupportedResidenceState(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("engine refusal codes", () => {
  it("T11 keeps the fixed part of a refusal and never the message", () => {
    expect(acctInputErrorCode("residence.state", engineInputErrorCode)).toBe("residence_state");
    expect(acctInputErrorCode("productId duplicate", engineInputErrorCode)).toBe("productId_duplicate");
    expect(acctInputErrorCode("productId", engineInputErrorCode)).toBe("productId");
    expect(acctInputErrorCode("schemaVersion", engineInputErrorCode)).toBe("schemaVersion");
    expect(acctInputErrorCode("cf §1.3: schemaVersion", engineInputErrorCode)).toBe("cf_schemaVersion");
    expect(acctInputErrorCode("cf §1.3: date 2026-02-30", engineInputErrorCode)).toBe("cf_date");
    expect(acctInputErrorCode("cf: date 2026-02-30", engineInputErrorCode)).toBe("cf_analysis_date");
    expect(acctInputErrorCode("cf §1.3: something else 123", engineInputErrorCode)).toBe("cf_unknown");
    expect(acctInputErrorCode("residence.state CA", engineInputErrorCode)).toBe("unknown");
    expect(acctInputErrorCode(undefined, engineInputErrorCode)).toBe("unknown");
  });
});

// ---- the answer ---------------------------------------------------------------

const CATALOG = [
  {
    productId: "p-1",
    productName: "One Checking",
    institution: { name: "Bank One" },
  },
  { productId: "p-2", productName: "Two Savings", institution: { name: "Bank Two" } },
];

function replay(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    feesCents: 1200,
    feesByKind: { monthly_maintenance: 1200 },
    interestCents: 3,
    bonusCents: 0,
    netCents: -1197,
    waivedCycles: 0,
    overdraftItems: 0,
    unfavorableReads: [],
    negativeDays: 4,
    feeDays: 12,
    longestNegativeRunDays: 2,
    ...over,
  };
}

function answer(over: Record<string, unknown> = {}): Record<string, any> {
  return {
    schemaVersion: 1,
    engineVersion: "x",
    inputHash: "f".repeat(64),
    groups: [
      {
        productType: "checking",
        basis: "replay",
        replayWindow: { start: "2025-11-01", end: "2026-10-31" },
        reason: null,
        ranked: [
          {
            productId: "p-1",
            rank: 1,
            replay: replay(),
            structure: null,
            notEvaluatedFees: ["wire_out"],
            assumptions: ["day_count_365"],
          },
        ],
      },
      {
        productType: "savings_mmda",
        basis: "structure",
        replayWindow: null,
        reason: "no_accounts_of_type",
        ranked: [
          {
            productId: "p-2",
            rank: 1,
            replay: null,
            structure: { maintenanceFree: true, overdraftFree: true, lowestTierApyBps: 400 },
            notEvaluatedFees: [],
            assumptions: [],
          },
        ],
      },
    ],
    rejected: [{ productId: "p-3", reasons: ["not_verified"] }],
    excluded: [],
    assumptions: ["flows_replayed_as_is"],
    dataIssues: [{ reason: "balance_as_of_from_last_update", accountKey: "acct-secret" }],
    ...over,
  };
}

describe("the answer the browser receives", () => {
  it("T14 refuses every part of another shape, and passes a well-formed answer", () => {
    const ok = pickDepositAccountsAnswer(answer(), CATALOG);
    expect(ok.counts).toEqual({ ranked: 2, rejected: 1, excluded: 0 });
    expect(ok.assumptions).toEqual(["flows_replayed_as_is"]);
    expect(JSON.stringify(ok)).not.toContain("acct-secret");
    expect(JSON.stringify(ok)).not.toContain("f".repeat(64));
    expect(ok.groups[0].ranked[0].productName).toBe("One Checking");
    expect(ok.groups[0].ranked[0].institutionName).toBe("Bank One");

    // A code the engine writes with a capital (a variable-rate product's
    // assumption) passes.
    const variable = answer();
    variable.groups[0].ranked[0].assumptions = ["day_count_365", "variable_rate_held_at_asOf"];
    expect(pickDepositAccountsAnswer(variable, CATALOG).groups[0].ranked[0].assumptions).toEqual([
      "day_count_365",
      "variable_rate_held_at_asOf",
    ]);

    const bad: Array<[string, (a: Record<string, any>) => void]> = [
      ["no groups", (a) => delete a.groups],
      ["one group", (a) => a.groups.pop()],
      ["the same group twice", (a) => (a.groups[1].productType = "checking")],
      ["an unknown basis", (a) => (a.groups[0].basis = "guess")],
      ["a rank as text", (a) => (a.groups[0].ranked[0].rank = "1")],
      ["a rank of 0", (a) => (a.groups[0].ranked[0].rank = 0)],
      ["a product not in the catalog", (a) => (a.groups[0].ranked[0].productId = "p-9")],
      ["a fractional amount", (a) => (a.groups[0].ranked[0].replay.netCents = 1.5)],
      ["a fee kind not a code", (a) => (a.groups[0].ranked[0].replay.feesByKind = { "Monthly Fee": 1 })],
      ["an assumption not a code", (a) => a.groups[0].ranked[0].assumptions.push("Day count")],
      ["a replay group without a replay", (a) => (a.groups[0].ranked[0].replay = null)],
      ["a replay group with a structure", (a) => (a.groups[0].ranked[0].structure = { maintenanceFree: true, overdraftFree: true, lowestTierApyBps: 0 })],
      ["a structure group with a window", (a) => (a.groups[1].replayWindow = { start: "2025-11-01", end: "2026-10-31" })],
      ["a structure group without a reason", (a) => (a.groups[1].reason = null)],
      ["a window date of another form", (a) => (a.groups[0].replayWindow.end = "10/31/2026")],
      ["a negative day count", (a) => (a.groups[0].ranked[0].replay.feeDays = -1)],
      ["no top-level assumptions", (a) => delete a.assumptions],
      ["no rejected list", (a) => delete a.rejected],
      ["a data issue without a reason", (a) => a.dataIssues.push({})],
    ];
    for (const [name, change] of bad) {
      const a = answer();
      change(a);
      expect(() => pickDepositAccountsAnswer(a, CATALOG), name).toThrow(AcctOutputUnexpected);
    }
    expect(() => pickDepositAccountsAnswer(null, CATALOG)).toThrow(AcctOutputUnexpected);
  });

  it("T15 hides the day counts of a group whose start balance was reconstructed as negative", () => {
    const a = answer({
      dataIssues: [{ reason: "start_balance_negative_reconstructed:checking" }],
    });
    // The savings group is on the structure basis here; give it a replay to
    // show the rule is per group.
    a.groups[1] = {
      productType: "savings_mmda",
      basis: "replay",
      replayWindow: { start: "2025-11-01", end: "2026-10-31" },
      reason: null,
      ranked: [
        {
          productId: "p-2",
          rank: 1,
          replay: replay(),
          structure: null,
          notEvaluatedFees: [],
          assumptions: [],
        },
      ],
    };
    const picked = pickDepositAccountsAnswer(a, CATALOG);
    const checking = picked.groups[0].ranked[0].replay;
    const savings = picked.groups[1].ranked[0].replay;
    expect(checking).not.toBeNull();
    expect([checking?.negativeDays, checking?.feeDays, checking?.longestNegativeRunDays]).toEqual([
      null,
      null,
      null,
    ]);
    expect(checking?.netCents).toBe(-1197);
    expect([savings?.negativeDays, savings?.feeDays, savings?.longestNegativeRunDays]).toEqual([4, 12, 2]);
  });
});
