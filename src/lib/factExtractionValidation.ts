/**
 * factExtractionValidation — checks the extraction model's parsed output before
 * the extract-facts cron acts on it. Pure: no I/O; an item that fails a check is
 * dropped and logged, and the rest of the session continues.
 *
 * old_number values are checked against the number of existing facts the
 * caller actually numbered in the prompt, so a fact that was not shown to the
 * model can never be superseded or expired.
 */

import type { UserFactCategory } from "@/lib/aiMemory";
import { isUserFactCategory } from "@/lib/userFactCategories";

// Maximum length of a fact's text (validation). An item over it is dropped.
const MAX_FACT_LENGTH = 500;
// Cap on supersede + expire combined in one session. Over it is treated as a runaway.
const MAX_SUPERSEDE_EXPIRE = 30;

// --- LLM output types (after parsing, before validation) ---

interface RawNewFact {
  category?: unknown;
  fact?: unknown;
  confidence?: unknown;
}
interface RawSupersede {
  old_number?: unknown;
  category?: unknown;
  fact?: unknown;
  confidence?: unknown;
}
interface RawExpire {
  old_number?: unknown;
}
interface RawExtractionOutput {
  new_facts?: unknown;
  supersede?: unknown;
  expire?: unknown;
}

// --- Types after validation passes ---

interface ValidNewFact {
  category: UserFactCategory;
  fact: string;
  confidence: number;
}
interface ValidSupersede {
  oldNumber: number;
  category: UserFactCategory;
  fact: string;
  confidence: number;
}
interface ValidExpire {
  oldNumber: number;
}
interface ValidatedExtraction {
  newFacts: ValidNewFact[];
  supersede: ValidSupersede[];
  expire: ValidExpire[];
}

/**
 * Normalizes confidence to 0..1. Not a number or missing → 1.0; out of range → clamped.
 */
function normalizeConfidence(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 1.0;
  }
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Whether the category is one of USER_FACT_CATEGORIES (userFactCategories.ts).
 */
function isValidCategory(value: unknown): value is UserFactCategory {
  return isUserFactCategory(value);
}

/**
 * Whether the fact text is a non-empty string within the length limit.
 * Returns the trimmed string when it passes, null when it fails.
 */
function validateFactText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_FACT_LENGTH) return null;
  return trimmed;
}

/**
 * Whether old_number is an integer from 1 to factsCount.
 */
function isValidOldNumber(value: unknown, factsCount: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= factsCount
  );
}

/**
 * Validates the parsed LLM output and builds a ValidatedExtraction.
 * An invalid item is dropped and logged on its own; the rest of the session continues.
 *
 * @param raw          the result of parseExtractionJson
 * @param factsCount   the number of existing facts (for the old_number range check)
 * @param sessionId    for logging
 */
function validateExtraction(
  raw: RawExtractionOutput,
  factsCount: number,
  sessionId: string
): ValidatedExtraction {
  const result: ValidatedExtraction = {
    newFacts: [],
    supersede: [],
    expire: [],
  };

  // A value that is not an array is treated as an empty array.
  const rawNew: unknown[] = Array.isArray(raw.new_facts) ? raw.new_facts : [];
  const rawSup: unknown[] = Array.isArray(raw.supersede) ? raw.supersede : [];
  const rawExp: unknown[] = Array.isArray(raw.expire) ? raw.expire : [];

  // --- new_facts ---
  for (const item of rawNew) {
    const nf = (item ?? {}) as RawNewFact;
    const factText = validateFactText(nf.fact);
    if (factText === null) {
      console.warn(
        `Extract cron: session ${sessionId} dropped new_fact ` +
          `(invalid/empty/too-long text).`
      );
      continue;
    }
    if (!isValidCategory(nf.category)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped new_fact ` +
          `(invalid category: ${String(nf.category)}).`
      );
      continue;
    }
    result.newFacts.push({
      category: nf.category,
      fact: factText,
      confidence: normalizeConfidence(nf.confidence),
    });
  }

  // Tracks duplicate old_number values (shared by supersede and expire).
  const usedNumbers = new Set<number>();

  // --- supersede ---
  for (const item of rawSup) {
    const sp = (item ?? {}) as RawSupersede;
    if (!isValidOldNumber(sp.old_number, factsCount)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped supersede ` +
          `(old_number out of range: ${String(sp.old_number)}).`
      );
      continue;
    }
    const oldNumber = sp.old_number as number;
    if (usedNumbers.has(oldNumber)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped supersede ` +
          `(duplicate old_number: ${oldNumber}).`
      );
      continue;
    }
    const factText = validateFactText(sp.fact);
    if (factText === null) {
      console.warn(
        `Extract cron: session ${sessionId} dropped supersede ` +
          `(invalid/empty/too-long text).`
      );
      continue;
    }
    if (!isValidCategory(sp.category)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped supersede ` +
          `(invalid category: ${String(sp.category)}).`
      );
      continue;
    }
    usedNumbers.add(oldNumber);
    result.supersede.push({
      oldNumber,
      category: sp.category,
      fact: factText,
      confidence: normalizeConfidence(sp.confidence),
    });
  }

  // --- expire ---
  for (const item of rawExp) {
    const ep = (item ?? {}) as RawExpire;
    if (!isValidOldNumber(ep.old_number, factsCount)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped expire ` +
          `(old_number out of range: ${String(ep.old_number)}).`
      );
      continue;
    }
    const oldNumber = ep.old_number as number;
    if (usedNumbers.has(oldNumber)) {
      console.warn(
        `Extract cron: session ${sessionId} dropped expire ` +
          `(duplicate old_number: ${oldNumber}).`
      );
      continue;
    }
    usedNumbers.add(oldNumber);
    result.expire.push({ oldNumber });
  }

  // --- Cap check: supersede + expire combined ---
  if (result.supersede.length + result.expire.length > MAX_SUPERSEDE_EXPIRE) {
    console.warn(
      `Extract cron: session ${sessionId} exceeded supersede+expire cap ` +
        `(${result.supersede.length + result.expire.length} > ` +
        `${MAX_SUPERSEDE_EXPIRE}). Dropping all supersede/expire; ` +
        `keeping new_facts. Manual/follow-up review may be needed.`
    );
    result.supersede = [];
    result.expire = [];
  }

  return result;
}

export { validateExtraction };
export type { RawExtractionOutput, ValidatedExtraction };
