import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * The memory crons' system prompts decide what is remembered about a user.
 * Both now follow the same rule: do not keep what the bank feed (Plaid) can
 * supply fresh, such as balances and transaction amounts, but do keep amounts
 * and schedules the user states that the bank feed cannot know. An amount Noor
 * states from the user's connected accounts is not kept either, whatever its
 * kind (an average, a total, safe to spend, a recurring charge), and neither
 * is the same amount when the user repeats it.
 *
 * ⚠️ A SOURCE PROBE, NOT AN EXECUTED TEST. It pins the prompt text; whether the
 * model follows it is checked only against live output.
 */

function read(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new URL(relativePath, import.meta.url)),
    "utf8"
  ).replace(/\r\n?/g, "\n");
}

/** The template literal assigned to `const <name> = \``. */
function promptConstant(source: string, name: string): string {
  const open = `const ${name} = \``;
  const start = source.indexOf(open);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const end = source.indexOf("`;\n", start + open.length);
  expect(end, `${name} has no closing backtick`).toBeGreaterThan(start);
  return source.slice(start + open.length, end);
}

/**
 * The prompt with each exclusion text removed. The exclusions are the only
 * place the prompts may name a visa or immigration term; anywhere else it
 * would be an instruction to record one.
 */
function outsideExclusions(prompt: string, exclusions: string[]): string {
  let rest = prompt;
  for (const exclusion of exclusions) {
    expect(rest.split(exclusion).length - 1, "exclusion appears once").toBe(1);
    rest = rest.split(exclusion).join("");
  }
  return rest;
}

const IMMIGRATION_TERMS = /visa|F-1|\bOPT\b|\bCPT\b|I-20|immigration|work authorization|residency/i;

const SUMMARY_VISA_EXCLUSION =
  "- Do NOT include the user's immigration or visa status (visa type, F-1, OPT, CPT, I-20, work authorization, or residency status).";
const EXTRACTION_VISA_EXCLUSION =
  "- Immigration or visa status: visa type, F-1, OPT, CPT, I-20, work authorization, or\n  residency status. Do not store it under any category.";
const EXTRACTION_VISA_NG = '  NG: "User is in the US on an F-1 student visa."';

const SUMMARY_PROMPT = promptConstant(
  read("../../app/api/cron/summarize/route.ts"),
  "SUMMARY_SYSTEM_PROMPT"
);
const EXTRACTION_SOURCE = read("../../app/api/cron/extract-facts/route.ts");
const EXTRACTION_VALIDATION_SOURCE = read("../factExtractionValidation.ts");
const EXTRACTION_PROMPT = promptConstant(
  EXTRACTION_SOURCE,
  "EXTRACTION_SYSTEM_PROMPT"
);

describe("summary prompt", () => {
  it("does not preserve live balances or transaction amounts", () => {
    expect(SUMMARY_PROMPT).toContain(
      "Do NOT preserve live account balances or individual transaction amounts"
    );
  });

  // Joined to the rule before it, so the rule stays in the "Your summary
  // must:" list and not somewhere else in the prompt.
  it("does not preserve an amount Noor states from the connected accounts, whatever its kind", () => {
    expect(SUMMARY_PROMPT).toContain(
      "a stored copy goes stale.\n- Do NOT preserve any amount Noor states from the user's connected accounts: balances, transaction amounts, monthly average income or spending, spending by group or category, safe to spend, recurring charge amounts or totals, or any other total or average."
    );
  });

  it("does not preserve such an amount when the user repeats it", () => {
    expect(SUMMARY_PROMPT).toContain(
      'or any other total or average. This applies even when the user repeats such an amount back.\n- Be written in third person ("The user...").'
    );
  });

  it("preserves what the user states that the bank feed cannot know", () => {
    expect(SUMMARY_PROMPT).toContain(
      "Preserve specifics the user states that a connected bank feed cannot know: money received from family or other people, rent or bills paid in cash, accounts or cards that are not connected, scholarship or aid amounts and dates"
    );
  });

  it("no longer asks to preserve every number", () => {
    expect(SUMMARY_PROMPT).not.toContain("Preserve specifics: numbers");
  });

  it("still forbids full sensitive identifiers", () => {
    expect(SUMMARY_PROMPT).toContain(
      "Never include full sensitive identifiers"
    );
  });

  it("leaves out immigration and visa status", () => {
    expect(SUMMARY_PROMPT).toContain(SUMMARY_VISA_EXCLUSION);
  });

  it("names visa terms only inside the exclusion", () => {
    expect(
      outsideExclusions(SUMMARY_PROMPT, [SUMMARY_VISA_EXCLUSION])
    ).not.toMatch(IMMIGRATION_TERMS);
    expect(SUMMARY_PROMPT).toContain(
      "relevant circumstances like school if mentioned"
    );
  });

  it("leaves out emotions, crisis content and safety notices", () => {
    expect(SUMMARY_PROMPT).toContain(
      "Do NOT include the user's emotions, mental health, or any mention of self-harm, suicide, harming others, or eating problems, and do not mention safety notices Noor showed."
    );
  });
});

describe("fact-extraction prompt", () => {
  it("stores a fact only if it would change the next piece of advice", () => {
    expect(EXTRACTION_PROMPT).toContain(
      "Store a fact only if it would change the next piece of advice Noor gives."
    );
  });

  it("does not remember what Plaid can provide, but keeps what it cannot know", () => {
    expect(EXTRACTION_PROMPT).toContain("Do not remember what Plaid can provide.");
    expect(EXTRACTION_PROMPT).toContain(
      "DO extract amounts and\n  schedules the user states that the bank feed cannot know"
    );
  });

  // Joined to the example before it, so the rule stays in the DO NOT EXTRACT
  // list; the tests below join its remaining lines and its example.
  it("does not extract an amount Noor states from the connected accounts, whatever its kind", () => {
    expect(EXTRACTION_PROMPT).toContain(
      '  NG: "User has $3,000 in checking."\n' +
        "- Amounts Noor states from the user's connected accounts: balances, transaction amounts,\n  monthly average income or spending, spending by group or category, safe to spend,\n  recurring charge amounts or totals, and any other total or average."
    );
  });

  it("does not extract such an amount when the user repeats it", () => {
    expect(EXTRACTION_PROMPT).toContain(
      "Do not make them\n  facts, even when the user repeats one back.\n"
    );
  });

  it("gives an amount Noor computed as an example of what not to extract", () => {
    expect(EXTRACTION_PROMPT).toContain(
      '  facts, even when the user repeats one back.\n  NG: "User spends about $2,900 a month."   (a figure Noor computed from the bank feed)\n'
    );
  });

  it("keeps the six categories, without visa", () => {
    expect(EXTRACTION_PROMPT).toContain(
      "category must be one of: financial, personal, goal, preference, banking, other."
    );
  });

  it("does not extract immigration or visa status under any category", () => {
    expect(EXTRACTION_PROMPT).toContain(
      `${EXTRACTION_VISA_EXCLUSION}\n${EXTRACTION_VISA_NG}`
    );
  });

  it("names visa terms only inside the exclusion", () => {
    expect(
      outsideExclusions(EXTRACTION_PROMPT, [
        EXTRACTION_VISA_EXCLUSION,
        EXTRACTION_VISA_NG,
      ])
    ).not.toMatch(IMMIGRATION_TERMS);
  });

  it("validates categories through the shared guard, with no list of its own", () => {
    expect(EXTRACTION_VALIDATION_SOURCE).toContain(
      'import { isUserFactCategory } from "@/lib/userFactCategories";'
    );
    expect(EXTRACTION_VALIDATION_SOURCE).toContain("return isUserFactCategory(value);");
    expect(EXTRACTION_SOURCE).not.toMatch(/"visa"/);
    expect(EXTRACTION_SOURCE).not.toContain("VALID_CATEGORIES");
    expect(EXTRACTION_VALIDATION_SOURCE).not.toMatch(/"visa"/);
    expect(EXTRACTION_VALIDATION_SOURCE).not.toContain("VALID_CATEGORIES");
  });

  it("still forbids full sensitive identifiers", () => {
    expect(EXTRACTION_PROMPT).toContain(
      "Full sensitive identifiers (complete SSN, full card numbers)."
    );
  });

  it("does not extract emotions or crisis content, even when it would change advice", () => {
    expect(EXTRACTION_PROMPT).toContain(
      "- Emotions, mood, stress, mental health, or anything about self-harm, suicide, harming\n  others, or eating problems — even if stated as a current fact. This rule applies even\n  if the fact would change advice."
    );
  });
});
