import { describe, expect, it } from "vitest";
import {
  STARTER_PROMPTS,
  STARTER_PROMPT_LIMIT,
  getStarterPrompts,
  type StarterPromptContext,
} from "../chatStarterPrompts";

/**
 * The chat screen's starter prompts: which ones the profile picks, and what
 * they say. A pressed prompt is sent as the user's own message and stored with
 * the conversation, so its wording is the user's voice.
 *
 * Mutations and the tests each one turns red:
 *   a condition inverted or dropped, or the order changed            -> P1
 *   the default list longer than the screen shows                    -> P1
 *   an amount formatted in the default locale instead of US form     -> P1
 *   a prompt promising safety, a guarantee or speed, stating that the
 *     user has no credit history, or naming student terms           -> P2
 *
 * How many the screen shows is held on the screen side
 * (chatScreenView.test.ts S4).
 */

function labels(ctx: StarterPromptContext): string[] {
  return getStarterPrompts(ctx).map((p) => p.label);
}

describe("P1 which prompts the profile picks", () => {
  it("the default list fills the screen exactly", () => {
    expect(STARTER_PROMPT_LIMIT).toBe(4);
    expect(STARTER_PROMPTS).toHaveLength(STARTER_PROMPT_LIMIT);
  });

  it("with credit history and nothing else, the default list", () => {
    expect(getStarterPrompts({ hasCreditHistory: true })).toEqual(STARTER_PROMPTS);
  });

  it("with no answer at all, the credit prompts and where to start", () => {
    expect(labels({})).toEqual([
      "Start building credit",
      "Choose a first credit card",
      "Where do I start?",
    ]);
  });

  it("an explicit no credit history picks the same as no answer", () => {
    expect(labels({ hasCreditHistory: false })).toEqual(labels({}));
  });

  it("with income, the budget prompt instead of where to start", () => {
    expect(labels({ hasCreditHistory: false, monthlyIncome: 900 })).toEqual([
      "Start building credit",
      "Choose a first credit card",
      "Build my budget",
    ]);
    expect(labels({ hasCreditHistory: true, monthlyIncome: 900 })).toEqual([
      "Build my budget",
    ]);
  });

  it("spending above 85% of income adds the saving prompt, second", () => {
    expect(
      labels({ hasCreditHistory: false, monthlyIncome: 1000, monthlySpending: 851 })
    ).toEqual([
      "Start building credit",
      "Find room to save",
      "Choose a first credit card",
      "Build my budget",
    ]);
  });

  it("spending at exactly 85% of income does not", () => {
    expect(
      labels({ hasCreditHistory: true, monthlyIncome: 1000, monthlySpending: 850 })
    ).toEqual(["Build my budget"]);
  });

  it("a savings goal adds its prompt before the budget prompt", () => {
    expect(
      labels({ hasCreditHistory: true, monthlyIncome: 900, savingsGoal: 500 })
    ).toEqual(["Reach my savings goal", "Build my budget"]);
  });

  it("puts the amounts into the sentences", () => {
    const byLabel = new Map(
      getStarterPrompts({ hasCreditHistory: true, monthlyIncome: 900, savingsGoal: 500 }).map(
        (p) => [p.label, p.prompt]
      )
    );
    expect(byLabel.get("Build my budget")).toBe(
      "I make about $900 a month. Can you help me build a budget?"
    );
    expect(byLabel.get("Reach my savings goal")).toBe(
      "I want to save $500. What's a realistic way to get there?"
    );
  });

  // The runner's own locale may already be US, so the default locale is
  // replaced with one that groups with a dot: an amount formatted without an
  // explicit US locale then shows a dot and fails here on any runner.
  it("writes amounts of 1000 and more with a comma, whatever the default locale", () => {
    const original = Number.prototype.toLocaleString;
    Number.prototype.toLocaleString = function (
      this: number,
      locales?: string | string[],
      options?: Intl.NumberFormatOptions
    ): string {
      return original.call(this, locales ?? "de-DE", options);
    };
    try {
      expect((1500).toLocaleString()).toBe("1.500");
      const byLabel = new Map(
        getStarterPrompts({
          hasCreditHistory: true,
          monthlyIncome: 1500,
          savingsGoal: 12000,
        }).map((p) => [p.label, p.prompt])
      );
      expect(byLabel.get("Build my budget")).toBe(
        "I make about $1,500 a month. Can you help me build a budget?"
      );
      expect(byLabel.get("Reach my savings goal")).toBe(
        "I want to save $12,000. What's a realistic way to get there?"
      );
    } finally {
      Number.prototype.toLocaleString = original;
    }
  });
});

describe("P2 the prompts do not promise or assume", () => {
  const every = [
    ...STARTER_PROMPTS,
    ...getStarterPrompts({ monthlyIncome: 1000, monthlySpending: 900, savingsGoal: 500 }),
    ...getStarterPrompts({}),
  ];

  it("covers every prompt the module can return", () => {
    const seen = new Set(every.map((p) => p.label));
    for (const label of [
      "Start building credit",
      "Find room to save",
      "Choose a first credit card",
      "Reach my savings goal",
      "Build my budget",
      "Where do I start?",
    ]) {
      expect(seen.has(label)).toBe(true);
    }
  });

  it.each(every.map((p) => [p.label, p.prompt]))(
    "%s says nothing it should not",
    (label, prompt) => {
      for (const text of [label, prompt]) {
        expect(text).not.toMatch(
          /student|visa|campus|university|international|SSN|safe|guarantee|fastest/i
        );
        expect(text).not.toContain("I have no credit history");
        expect(text).not.toContain("—");
      }
    }
  );
});
