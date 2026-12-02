import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildStaticSystemPrompt,
  generateSystemPrompt,
  type UserContext,
} from "../noorAIPrompt";
import { codeBySourceFile } from "./sourceProbe";

/**
 * The system prompt's text, pinned by SHA-256 and length. Any change to a
 * single character of the prompt, the fixed part or the per-user context
 * section, turns this red.
 *
 * Mutation that turns it red: any edit to the text buildStaticSystemPrompt or
 * buildContextSection produces. A deliberate prompt change records new
 * values here in the same commit, so the change is visible in review.
 *
 * The context's amounts stay under 1000 so toLocaleString adds no separator
 * and the hash does not depend on the runner's locale.
 */

const CONTEXT: UserContext = {
  firstName: "Ada",
  lastName: "Lovelace",
  hasCreditHistory: false,
  monthlyIncome: 900,
  monthlySpending: 800,
  savingsGoal: 500,
};

function fingerprint(text: string): { sha256: string; length: number } {
  return {
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    length: text.length,
  };
}

describe("system prompt text is pinned", () => {
  it("the fixed part with bank data off", () => {
    expect(fingerprint(buildStaticSystemPrompt({ plaidStateEnabled: false }))).toEqual({
      sha256: "5da3cb5ec1b399ff17fbc77d06caf5d417a39a47b673d20f677c0d0b2d1da01c",
      length: 7329,
    });
  });

  it("the fixed part with bank data on", () => {
    expect(fingerprint(buildStaticSystemPrompt({ plaidStateEnabled: true }))).toEqual({
      sha256: "beb18e5ec871b306e62dd63877ebeefaf915c8a192014ca551e81ba1c0048f51",
      length: 7277,
    });
  });

  it("the whole prompt for a fixed user context", () => {
    expect(fingerprint(generateSystemPrompt(CONTEXT))).toEqual({
      sha256: "a6e2965278bd668174de2828112e3a536911db7612088433d2fbc2571698139b",
      length: 7484,
    });
  });
});

/**
 * The system prompt module stays on the server: the chat route is the only
 * application file that imports a value from it or re-exports one, and the
 * screen's starter prompts live in their own module (chatStarterPrompts.ts).
 *
 * Mutations that turn it red: the chat hook or page importing a value from
 * the prompt module again, any other file re-exporting a value from it
 * (`export { x } from`, `export * from`), or the starter prompts moving back
 * into it. `import type` and `export type` are allowed. A source probe: it
 * reads comment-free text, so a dynamic import or a path built at run time
 * is not seen.
 */
describe("the system prompt module is imported by the chat route only", () => {
  const PROMPT_PATH = String.raw`["'](?:@\/lib\/|\.{1,2}\/(?:[\w.-]+\/)*)noorAIPrompt["']`;
  const IMPORT_FROM_PROMPT = new RegExp(
    String.raw`import\s+(?!type\s)[^;]*?from\s+` + PROMPT_PATH
  );
  const EXPORT_FROM_PROMPT = new RegExp(
    String.raw`export\s+(?!type\s)(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s+` + PROMPT_PATH
  );

  it("no other application file imports or re-exports a value from it", () => {
    const found: string[] = [];
    codeBySourceFile().forEach((source, file) => {
      if (IMPORT_FROM_PROMPT.test(source) || EXPORT_FROM_PROMPT.test(source)) found.push(file);
    });
    expect(found.sort()).toEqual(["app/api/chat/route.ts"]);
  });

  it("holds no starter prompts", () => {
    const prompt = codeBySourceFile().get("lib/noorAIPrompt.ts") ?? "";
    expect(prompt).not.toBe("");
    expect(prompt).not.toMatch(/\bQUICK_PROMPTS\b|\bgetContextualPrompts\b|\bSTARTER_PROMPTS\b/);
  });
});
