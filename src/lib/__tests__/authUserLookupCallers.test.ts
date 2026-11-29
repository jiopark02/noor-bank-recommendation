import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * Who may ask whether an address belongs to an Auth user.
 *
 * The lookup tells an unauthenticated caller's route whether an account
 * exists, so every use of it is a place where that fact could leak through a
 * response. This probe turns red when any application file but the lookup
 * module names the database function, and when a file outside the list below
 * imports the lookup, so a new caller cannot arrive without this file
 * changing. Each entry carries its reason.
 *
 * It reads source text and executes nothing. The name is split so this file
 * never matches itself; test files are not walked.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../..");
const MIGRATION = path.resolve(
  HERE,
  "../../../supabase/migrations/20261129120000_auth_user_lookup_by_email.sql"
);

const FUNCTION_NAME = ["auth", "user", "lookup", "by", "email"].join("_");
// A value import; `import type` brings in no code and is not counted.
const IMPORT_PATTERN =
  /^import\s+(?!type\s)[^;]*?from\s+["'](?:@\/lib\/|\.\/|\.\.\/lib\/)authUserLookup["']/m;

/** Files that import the lookup, each with the reason it may. */
const IMPORTERS: Record<string, string> = {
  "app/api/survey/route.ts":
    "the first signup step; looks up after the response, which is the same 200 for every address",
  "app/api/auth/resend-confirmation/route.ts":
    "looks up after the response, which is the same 200 for every address",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function relative(file: string): string {
  return path.relative(SRC, file).split(path.sep).join("/");
}

function filesMatching(test: (source: string) => boolean): string[] {
  const files = walk(SRC);
  expect(files.length).toBeGreaterThan(0);
  return files
    .filter((file) => test(readFileSync(file, "utf8")))
    .map(relative)
    .sort();
}

describe("callers of the Auth user lookup", () => {
  it("the name is the function the migration defines", () => {
    expect(readFileSync(MIGRATION, "utf8")).toContain(
      `create or replace function public.${FUNCTION_NAME}(`
    );
  });

  it("only the lookup module names the database function", () => {
    expect(
      filesMatching((source) => source.includes(FUNCTION_NAME)),
      "a file other than authUserLookup.ts names the function"
    ).toEqual(["lib/authUserLookup.ts"]);
  });

  it("only the listed files import the lookup", () => {
    expect(
      filesMatching((source) => IMPORT_PATTERN.test(source)),
      "a file outside the list imports authUserLookup"
    ).toEqual(Object.keys(IMPORTERS).sort());
  });
});
