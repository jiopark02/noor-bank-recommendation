import { describe, it, expect } from "vitest";
import { parseSummaryInsights } from "../bankSummaryView";

/**
 * The summary's insights: the parser the screens will read them through.
 *
 * Mutations that turn this block red:
 *   - the parser returns the body's insights without checking them against
 *     their field list                                  -> "a wrong shape"
 *   - the parser passes on fields the list does not name -> "only the listed fields"
 *   - the parser accepts a value and a missing reason that are both null,
 *     or both set                                       -> "exactly one of the two"
 */

type Insights = Record<string, any>;

function validInsights(): Insights {
  return {
    monthlyFlow: {
      months: {
        value: [
          {
            month: "2026-10",
            essentialCents: 120000,
            lumpyCents: 0,
            discretionaryCents: 45000,
            debtPaymentsCents: 30000,
          },
        ],
        missing: null,
      },
      average: { value: null, missing: "not_enough_history" },
      regularIncome: { value: { monthlyCents: 500000 }, missing: null },
      irregularIncome: { value: null, missing: "data_problem" },
    },
    emergencyFund: {
      value: { currentCents: 250000, monthsCoveredTimes100: null, monthsMissing: "not_enough_history" },
      missing: null,
    },
    cardInterest: {
      value: [
        {
          accountId: "card-1",
          interestCents: 1234,
          months: ["2026-08", "2026-09", "2026-10"],
          missing: null,
        },
      ],
      missing: null,
    },
    recurringDeposits: {
      value: [{ name: null, frequency: "BIWEEKLY", amountCents: 150000 }],
      missing: null,
    },
    leftOut: {
      value: {
        transfers: { count: 2, cents: 80000 },
        cardPayments: { count: 1, cents: 30000 },
        refundsCents: 1500,
      },
      missing: null,
    },
  };
}

function body(insights: unknown): Record<string, unknown> {
  return { success: true, connections: [], accounts: [], summary: null, insights };
}

describe("parseSummaryInsights", () => {
  it("returns well-formed insights as they are", () => {
    expect(parseSummaryInsights(body(validInsights()))).toEqual(validInsights());
  });

  it("is null when the body carries no insights, or is not an object", () => {
    expect(parseSummaryInsights(body(null))).toBeNull();
    expect(parseSummaryInsights({ success: true })).toBeNull();
    expect(parseSummaryInsights(null)).toBeNull();
    expect(parseSummaryInsights("insights")).toBeNull();
    expect(parseSummaryInsights([validInsights()])).toBeNull();
  });

  // T12
  it("is null for a wrong shape anywhere in the insights", () => {
    const broken: Array<[string, (i: Insights) => void]> = [
      ["insights not an object", (i) => Object.assign(i, { monthlyFlow: "x" })],
      ["a section missing", (i) => delete i.leftOut],
      ["a section's missing field absent", (i) => delete i.monthlyFlow.average.missing],
      ["an amount as a string", (i) => (i.monthlyFlow.regularIncome.value.monthlyCents = "500000")],
      ["an amount that is not finite", (i) => (i.leftOut.value.refundsCents = Infinity)],
      ["a month row without a field", (i) => delete i.monthlyFlow.months.value[0].lumpyCents],
      ["rows not a list", (i) => (i.monthlyFlow.months.value = { 0: i.monthlyFlow.months.value[0] })],
      ["an engine reason code as missing", (i) => (i.monthlyFlow.average.missing = "insufficient_history")],
      ["an unknown missing reason", (i) => (i.monthlyFlow.irregularIncome.missing = "brand_new")],
      ["an unknown frequency", (i) => (i.recurringDeposits.value[0].frequency = "DAILY")],
      ["a deposit name that is a number", (i) => (i.recurringDeposits.value[0].name = 7)],
      ["a card's months not a list", (i) => (i.cardInterest.value[0].months = "2026-10")],
      ["a transfer count missing", (i) => delete i.leftOut.value.transfers.count],
    ];
    for (const [name, change] of broken) {
      const insights = validInsights();
      change(insights);
      expect(parseSummaryInsights(body(insights)), name).toBeNull();
    }
  });

  it("is null when a value and its missing reason are both null, or both set", () => {
    const broken: Array<[string, (i: Insights) => void]> = [
      ["a section with both null", (i) => (i.monthlyFlow.average.missing = null)],
      ["a section with both set", (i) => (i.leftOut.missing = "data_problem")],
      ["a list section with both set", (i) => (i.recurringDeposits.missing = "not_applicable")],
      [
        "the months covered and their missing reason both null",
        (i) => (i.emergencyFund.value.monthsMissing = null),
      ],
      [
        "the months covered and their missing reason both set",
        (i) => (i.emergencyFund.value.monthsCoveredTimes100 = 150),
      ],
      ["a card's interest and its missing reason both set", (i) => (i.cardInterest.value[0].missing = "not_enough_history")],
      ["a card's interest and its missing reason both null", (i) => (i.cardInterest.value[0].interestCents = null)],
    ];
    for (const [name, change] of broken) {
      const insights = validInsights();
      change(insights);
      expect(parseSummaryInsights(body(insights)), name).toBeNull();
    }
  });

  it("returns only the listed fields", () => {
    const insights = validInsights();
    insights.extra = { anything: 1 };
    insights.monthlyFlow.average.reason = "insufficient_history";
    insights.recurringDeposits.value[0].streamId = "stream-1";
    insights.recurringDeposits.value[0].accountId = "chk-1";
    insights.leftOut.value.excluded = { pending: { count: 1, cents: 1 } };
    const parsed = parseSummaryInsights(body(insights));
    expect(parsed).toEqual(validInsights());
    expect(JSON.stringify(parsed)).not.toMatch(/extra|reason|streamId|chk-1|excluded/);
  });
});
