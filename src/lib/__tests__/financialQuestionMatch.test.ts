/**
 * isFinancialPlanningQuestion (plaidChatContext.ts): which messages count as
 * a question about the user's own money. It decides which turns may be given
 * the figures computed from their banks, so both lists below are part of what
 * the function is: a message moved from one to the other is a change in which
 * turns read transactions.
 *
 * Mutations and the test each one turns red:
 *   the match made a substring match                    -> "whole words"
 *   "budget" matched alone                              -> "does not match"
 *   "broke" or "what do i do" put back among the words  -> "does not match"
 *   a word of the list removed                          -> "matches"
 *   the message matched without lowercasing             -> "any case"
 */

import { describe, expect, it } from "vitest";
import { isFinancialPlanningQuestion } from "../plaidChatContext";

const MATCHES: Array<[string, string]> = [
  ["Can I afford a $200 purchase this week?", "afford"],
  ["How much did I spend last month?", "how much / spend"],
  ["What's my monthly income?", "income"],
  ["Is my rent too high for what I make? Is it affordable?", "affordable"],
  ["I spent a lot on eating out, didn't I?", "spent"],
  ["Where is most of my spending going?", "spending"],
  ["Am I saving enough each month?", "saving"],
  ["How can I save for a trip in June?", "save"],
  ["What is safe to spend until payday?", "safe to spend / payday"],
  ["Will I have anything left over after bills?", "left over"],
  ["Do I have leftover money this month?", "leftover"],
  ["How do I build my first budget?", "my ... budget"],
  ["Is our budget realistic?", "our budget"],
  ["Am I on track this month?", "on track"],
  ["Should I buy a used car now?", "should i buy"],
  ["Which subscriptions am I paying for?", "subscriptions"],
  ["What are my recurring charges?", "recurring"],
  ["Is my cash flow positive?", "cash flow"],
  ["My rent due date is Friday, will I make it?", "rent due"],
  ["What should I do with my tax refund?", "tax refund"],
  ["I had an unexpected expense yesterday.", "unexpected expense"],
];

const DOES_NOT_MATCH: Array<[string, string]> = [
  ["How do brokerage accounts work?", "no listed word; once matched through \"broke\""],
  ["I'm broke.", "\"broke\" is not a listed word"],
  ["What do I do if I lost my debit card?", "\"what do i do\" is not listed"],
  ["How does the federal budget deficit affect interest rates?", "\"budget\" alone"],
  ["Help me understand budgets in general.", "\"budgets\" alone"],
  ["What is an index fund?", "no listed word"],
  ["My card was suspended yesterday.", "\"spend\" inside \"suspended\""],
  ["What is a high-yield savings account?", "\"savings\" is not listed"],
  ["How do credit scores work?", "no listed word"],
  ["What is APR?", "no listed word"],
  ["The soundtrack was great.", "\"on track\" inside another word"],
  ["Explain compound interest.", "no listed word"],
  ["What does FDIC insured mean?", "no listed word"],
  ["hi", "a greeting"],
  ["", "an empty message"],
];

describe("isFinancialPlanningQuestion", () => {
  it.each(MATCHES)("matches: %s", (message) => {
    expect(isFinancialPlanningQuestion(message)).toBe(true);
  });

  it.each(DOES_NOT_MATCH)("does not match: %s", (message) => {
    expect(isFinancialPlanningQuestion(message)).toBe(false);
  });

  it("holds at least ten examples of each kind", () => {
    expect(MATCHES.length).toBeGreaterThanOrEqual(10);
    expect(DOES_NOT_MATCH.length).toBeGreaterThanOrEqual(10);
  });

  it("matches in any case, and across runs of whitespace", () => {
    expect(isFinancialPlanningQuestion("HOW MUCH CAN I SPEND?")).toBe(true);
    expect(isFinancialPlanningQuestion("how   much\n is left?")).toBe(true);
    expect(isFinancialPlanningQuestion("Safe  To\tSpend")).toBe(true);
  });

  it("matches whole words only", () => {
    for (const message of [
      "suspended",
      "unsaved draft",
      "misspent youth",
      "incomes",
      "prerecurring",
      "showmuch",
      "paydays",
    ]) {
      expect(isFinancialPlanningQuestion(message), message).toBe(false);
    }
  });

  it("is false for anything that is not a string", () => {
    expect(isFinancialPlanningQuestion(undefined as unknown as string)).toBe(false);
    expect(isFinancialPlanningQuestion(null as unknown as string)).toBe(false);
    expect(isFinancialPlanningQuestion(42 as unknown as string)).toBe(false);
  });

  // Words the list holds that also occur in questions about no one's own
  // money. They match: the list is by words, not by meaning. Recorded so a
  // change to them is seen.
  it.each([
    "How much is a first-class stamp?",
    "What is the income tax rate in Texas?",
    "Can I save this conversation?",
    "How do I cancel a Netflix subscription?",
  ])("still matches a general question that holds a listed word: %s", (message) => {
    expect(isFinancialPlanningQuestion(message)).toBe(true);
  });
});
