import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * Who may create or change an Auth user through the admin API.
 *
 * auth.admin.updateUserById can write a password, an address or app_metadata
 * for any user, and app_metadata is where the first-password mark lives.
 * auth.admin.createUser can make a user with any password, any app_metadata
 * and, with email_confirm, an address nobody confirmed. This probe turns red
 * when a file outside the list for a method names it, so a new writer cannot
 * arrive without this file changing. Each entry carries its reason.
 *
 * It reads source text and executes nothing. The names are split so this
 * file never matches itself; test files are not walked.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../..");
const UPDATE_METHOD = ["update", "User", "By", "Id"].join("");
const CREATE_METHOD = ["create", "User"].join("");

const UPDATERS: Record<string, string> = {
  "app/api/auth/set-password/route.ts":
    "writes the first password and removes the mark in one call, for the verified user",
  "app/api/auth/clear-password-marker/route.ts":
    "removes the mark only, for the verified user, after a password reset",
};

const CREATORS: Record<string, string> = {
  "app/api/survey/route.ts":
    "the signup's first step: an unconfirmed user carrying the first-password mark, in one call",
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

function filesNaming(method: string): string[] {
  const files = walk(SRC);
  expect(files.length).toBeGreaterThan(0);
  return files
    .filter((file) => readFileSync(file, "utf8").includes(method))
    .map((file) => path.relative(SRC, file).split(path.sep).join("/"))
    .sort();
}

describe("writers of Auth users through the admin API", () => {
  it("only the listed files name updateUserById", () => {
    expect(filesNaming(UPDATE_METHOD), "a file outside the list names the admin update").toEqual(
      Object.keys(UPDATERS).sort()
    );
  });

  it("only the listed files name createUser", () => {
    expect(filesNaming(CREATE_METHOD), "a file outside the list names the admin creation").toEqual(
      Object.keys(CREATORS).sort()
    );
  });
});
