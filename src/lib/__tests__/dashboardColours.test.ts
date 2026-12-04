import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: the dashboard's files use the ui colour tokens and the 12px
 * block radius (DESIGN.md), the loading and sign-in-delay screens included,
 * as the money screen's same screens do.
 *
 * Mutations that turn this file red:
 *   - a grey or black scale literal (text-gray-500, border-gray-200,
 *     border-t-black, text-black, bg-black, hover:bg-gray-800) back in a
 *     dashboard file                                       -> "no literal"
 *   - rounded-xl or rounded-2xl back in a dashboard file   -> "no literal"
 *   - the pattern narrowed so that one of those no longer matches
 *                                                          -> "still catches"
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

/** Comments removed, so assertions are about code and not about prose. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const FILES: Array<[string, string]> = [
  ["page", code(read("../../app/dashboard/page.tsx"))],
  ["StatusCard", code(read("../../app/dashboard/StatusCard.tsx"))],
  ["HouseholdCard", code(read("../../app/dashboard/HouseholdCard.tsx"))],
  ["SharedAccounts", code(read("../../app/dashboard/SharedAccounts.tsx"))],
];
const OLD = /\b(?:text|bg|border|border-[trbl])-(?:gray-\d+|black)\b|\brounded-(?:xl|2xl)\b/;

describe("colours: the dashboard uses the ui tokens only", () => {
  it("no literal: no grey or black scale class and no rounded-xl in any dashboard file", () => {
    for (const [file, source] of FILES) expect(source, file).not.toMatch(OLD);
  });

  it("still catches: the pattern matches each literal it is for", () => {
    for (const literal of [
      "text-gray-500",
      "border-gray-200",
      "border-t-black",
      "text-black",
      "bg-black",
      "hover:bg-gray-800",
      "rounded-xl",
    ]) {
      expect(`className="${literal}"`, literal).toMatch(OLD);
    }
  });
});
