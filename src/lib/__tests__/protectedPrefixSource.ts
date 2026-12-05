import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The middleware's PROTECTED_PREFIXES, read from its source text.
 *
 * middleware.ts does not export the list, and importing it to read a constant
 * would also run its module-level setup, so the tests that must agree with it
 * (robots.test.ts, middlewareProtectedPaths.test.ts) read the declaration. A
 * renamed or reshaped declaration throws rather than reading as empty.
 */
export function protectedPrefixesFromMiddleware(): string[] {
  const source = readFileSync(
    fileURLToPath(new URL("../../middleware.ts", import.meta.url)),
    "utf8"
  );
  const match = /const PROTECTED_PREFIXES = \[([^\]]*)\]/.exec(source);
  if (!match) {
    throw new Error(
      "middleware.ts: no `const PROTECTED_PREFIXES = [...]` found. It was " +
        "renamed or moved; re-point this probe."
    );
  }
  const prefixes = match[1]
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const quoted = /^"([^"]+)"$/.exec(entry);
      if (!quoted) {
        throw new Error(`middleware.ts: unexpected PROTECTED_PREFIXES entry ${entry}`);
      }
      return quoted[1];
    });
  if (prefixes.length === 0) {
    throw new Error("middleware.ts: PROTECTED_PREFIXES read as empty");
  }
  return prefixes;
}
