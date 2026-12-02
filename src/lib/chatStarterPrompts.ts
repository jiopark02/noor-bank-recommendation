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

// Default quick prompts for the chat UI
export const STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "Create my first budget",
    prompt: "How do I create my first budget from scratch?",
  },
  {
    label: "Build a credit score",
    prompt: "How do I start building a credit score with no credit history?",
  },
  {
    label: "Start an emergency fund",
    prompt: "How much should I save in an emergency fund and where should I keep it?",
  },
  {
    label: "Pick a bank account",
    prompt: "What should I look for when choosing a bank account?",
  },
  {
    label: "Debit vs credit card",
    prompt: "What's the difference between a debit card and a credit card?",
  },
  {
    label: "Stop overspending",
    prompt: "How do I stop overspending and actually stick to a budget?",
  },
];

// Contextual prompts tailored to the user's financial profile
export function getStarterPrompts(
  ctx: StarterPromptContext
): Array<{ label: string; prompt: string }> {
  const prompts: Array<{ label: string; prompt: string }> = [];

  if (!ctx.hasCreditHistory) {
    prompts.push({
      label: "Build credit from zero",
      prompt: "I have no credit history — what's the safest way to start building credit?",
    });
  }

  if (ctx.monthlyIncome && ctx.monthlySpending && ctx.monthlySpending > ctx.monthlyIncome * 0.85) {
    prompts.push({
      label: "Cut my spending",
      prompt: "My spending is close to my income — how do I find room to save?",
    });
  }

  if (!ctx.hasCreditHistory) {
    prompts.push({
      label: "First credit card",
      prompt: "What's a good first credit card for someone just starting out?",
    });
  }

  if (ctx.savingsGoal) {
    prompts.push({
      label: "Reach my savings goal",
      prompt: `I want to save $${ctx.savingsGoal.toLocaleString()} — what's the fastest realistic way to get there?`,
    });
  }

  if (ctx.monthlyIncome) {
    prompts.push({
      label: "Build my budget",
      prompt: `I make about $${ctx.monthlyIncome.toLocaleString()} a month — can you help me build a budget?`,
    });
  }

  if (!ctx.hasCreditHistory && !ctx.monthlyIncome) {
    prompts.push({
      label: "Where do I start?",
      prompt: "I'm completely new to managing my money — where should I start?",
    });
  }

  return prompts.length > 0 ? prompts : STARTER_PROMPTS.slice(0, STARTER_PROMPT_LIMIT);
}
