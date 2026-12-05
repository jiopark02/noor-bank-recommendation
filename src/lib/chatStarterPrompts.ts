// Starter prompts for the chat screen. They are shown as rows on the empty
// chat and, when one is pressed, sent as the user's own message. This module
// imports nothing, so the browser bundle that uses it does not pull in the
// system prompt.

export interface StarterPrompt {
  label: string;
  prompt: string;
}

/** The profile values the choice of starter prompts reads. */
export interface StarterPromptContext {
  hasCreditHistory?: boolean;
  monthlyIncome?: number;
  monthlySpending?: number;
  savingsGoal?: number;
}

/** The most starter prompts the screen shows. */
export const STARTER_PROMPT_LIMIT = 4;

// Shown when the profile picks none of the prompts below. They are the
// prompts for someone who already has credit history, so none of them
// assumes the user has none.
export const STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "Make a first budget",
    prompt: "How do I make a budget if I've never had one?",
  },
  {
    label: "Start an emergency fund",
    prompt: "How much should I keep in an emergency fund, and where should I keep it?",
  },
  {
    label: "Choose a bank account",
    prompt: "What should I look for when choosing a bank account?",
  },
  {
    label: "Understand my credit score",
    prompt: "What is a credit score, and what changes it?",
  },
];

// Prompts picked from the user's profile, in this order. A missing credit
// history answer counts as none, so those prompts are worded to fit someone
// with little or no history rather than state that they have none. Each
// prompt is sent as the user's own message, so none promises safety, a
// guarantee or speed. Amounts are written in US form ("$1,500") whatever the
// browser's locale, since the sentence is English and goes to the model as
// written.
export function getStarterPrompts(ctx: StarterPromptContext): StarterPrompt[] {
  const prompts: StarterPrompt[] = [];

  if (!ctx.hasCreditHistory) {
    prompts.push({
      label: "Start building credit",
      prompt: "How do I start building credit with little or no credit history?",
    });
  }

  if (ctx.monthlyIncome && ctx.monthlySpending && ctx.monthlySpending > ctx.monthlyIncome * 0.85) {
    prompts.push({
      label: "Find room to save",
      prompt: "My spending is close to my income. How do I find room to save?",
    });
  }

  if (!ctx.hasCreditHistory) {
    prompts.push({
      label: "Choose a first credit card",
      prompt: "What should I look for in a first credit card?",
    });
  }

  if (ctx.savingsGoal) {
    prompts.push({
      label: "Reach my savings goal",
      prompt: `I want to save $${ctx.savingsGoal.toLocaleString("en-US")}. What's a realistic way to get there?`,
    });
  }

  if (ctx.monthlyIncome) {
    prompts.push({
      label: "Build my budget",
      prompt: `I make about $${ctx.monthlyIncome.toLocaleString("en-US")} a month. Can you help me build a budget?`,
    });
  }

  if (!ctx.hasCreditHistory && !ctx.monthlyIncome) {
    prompts.push({
      label: "Where do I start?",
      prompt: "I'm new to managing my money. Where should I start?",
    });
  }

  return prompts.length > 0 ? prompts : STARTER_PROMPTS.slice(0, STARTER_PROMPT_LIMIT);
}
