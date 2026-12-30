// Prints the rule files under .claude/rules/ whose `paths` match a file named
// in a diff, each with the files that matched. A rule without `paths` applies
// to every file and is always printed. Then prints the files no rule matches:
// `paths` can miss a file, so those need a choice by hand.
//
// usage: node .claude/skills/review/matching-rules.mjs <diff-path>
//
// Run from the repository root. Rules are read from the working tree.
// Exit 1 when the diff names no file, a file header cannot be read, or a
// rule's frontmatter is not a `paths` list of quoted patterns: an empty or
// short answer must not look like "no rule".
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RULES_DIR = ".claude/rules";

/**
 * Old and new names of every file in a diff, a rename or a deletion included.
 * Throws on a header it cannot read (a quoted path, a merge's `diff --cc`, a
 * prefix other than a/ and b/): a file left out without a word would look
 * reviewed. Hunks are skipped by their line counts, so a header is never
 * confused with a changed line that looks like one.
 */
export function filesInDiff(text) {
  const files = new Set();
  const unreadable = [];
  let header = null; // the open `diff` line, and whether a name was read for it
  let left = null; // old and new lines still to come in the current hunk
  const close = () => {
    if (header && !header.named) unreadable.push(header.line);
    header = null;
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (left && (left.old > 0 || left.new > 0)) {
      if (line.startsWith("\\")) continue;
      if (!line.startsWith("+")) left.old--;
      if (!line.startsWith("-")) left.new--;
      continue;
    }
    if (line.startsWith("diff ")) {
      close();
      header = { line, named: false };
      // Only this line names an empty, binary or mode-only change.
      const same = /^diff --git a\/(.+) b\/\1$/.exec(line);
      if (same) {
        files.add(same[1]);
        header.named = true;
      }
    } else if (line.startsWith("@@")) {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (m) left = { old: Number(m[1] ?? 1), new: Number(m[2] ?? 1) };
      else unreadable.push(line);
    } else if (/^(?:--- |\+\+\+ |(?:rename|copy) (?:from|to) )./.test(line)) {
      const m = /^(?:--- a\/|\+\+\+ b\/|(?:rename|copy) (?:from|to) (?!"))(.+?)\t?$/.exec(line);
      if (m && header) {
        files.add(m[1]);
        header.named = true;
      } else if (!/^(?:---|\+\+\+) \/dev\/null$/.test(line)) {
        unreadable.push(line);
      }
    }
  }
  close();
  if (left && (left.old > 0 || left.new > 0)) unreadable.push("(the last hunk is cut off)");
  if (unreadable.length > 0) throw new Error(`cannot read these headers of the diff:\n${unreadable.map((l) => `    ${l}`).join("\n")}`);
  return [...files].sort();
}

/** The `paths` of a rule file, or null when it has no frontmatter. */
export function rulePaths(text, name) {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  if (!front) return null;
  const [head, ...items] = front[1].split("\n");
  const patterns = items.map((item) => /^\s+- "([^"]+)"$/.exec(item)?.[1]);
  if (head !== "paths:" || patterns.length === 0 || patterns.includes(undefined)) {
    throw new Error(`${name}: the frontmatter is not a "paths" list of quoted patterns`);
  }
  return patterns;
}

/** A pattern without a slash matches the file name in any folder. */
export function matches(file, pattern) {
  return path.posix.matchesGlob(pattern.includes("/") ? file : path.posix.basename(file), pattern);
}

export function readRules(dir = RULES_DIR) {
  return fs
    .readdirSync(dir, { recursive: true })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((entry) => entry.endsWith(".md"))
    .sort()
    .map((entry) => {
      const name = `${dir}/${entry}`;
      return { name, paths: rulePaths(fs.readFileSync(name, "utf8"), name) };
    });
}

function main() {
  const files = filesInDiff(fs.readFileSync(process.argv[2], "utf8"));
  if (files.length === 0) throw new Error("the diff names no file");
  console.log(`files in the diff: ${files.length}`);
  const unmatched = new Set(files);
  let printed = 0;
  for (const rule of readRules()) {
    const hit = rule.paths ? files.filter((f) => rule.paths.some((p) => matches(f, p))) : files;
    if (hit.length === 0) continue;
    printed++;
    if (rule.paths) hit.forEach((f) => unmatched.delete(f));
    console.log(`${rule.name}\n${hit.map((f) => `    ${f}`).join("\n")}`);
  }
  console.log(`rule files that match: ${printed}`);
  console.log(`files no rule matches: ${unmatched.size}`);
  for (const f of unmatched) console.log(`    ${f}`);
  console.log("end of list");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`matching-rules: ${error.message}`);
    process.exit(1);
  }
}
