import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * Who may change an Auth user through the admin API.
 *
 * auth.admin.updateUserById can write a password, an address or app_metadata
 * for any user, and app_metadata is where the first-password mark lives. This
 * probe turns red when a file outside the list below names the method, so a
 * new writer cannot arrive without this file changing. Each entry carries its
 * reason.
 *
 * It reads source text and executes nothing. The name is split so this file
 * never matches itself; test files are not walked.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../..");
const METHOD = ["update", "User", "By", "Id"].join("");

const WRITERS: Record<string, string> = {
  "app/api/auth/set-password/route.ts":
    "writes the first password and removes the mark in one call, for the verified user",
  "app/api/auth/clear-password-marker/route.ts":
    "removes the mark only, for the verified user, after a password reset",
  "app/api/survey/route.ts":
    "writes the mark only, on the Auth user the signup's own generateLink just created",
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

describe("writers of Auth users through the admin API", () => {
  it("only the listed files name updateUserById", () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(0);
    const naming = files
      .filter((file) => readFileSync(file, "utf8").includes(METHOD))
      .map((file) => path.relative(SRC, file).split(path.sep).join("/"))
      .sort();
    expect(naming, "a file outside the list names the admin update").toEqual(
      Object.keys(WRITERS).sort()
    );
  });
});
