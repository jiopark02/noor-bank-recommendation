// Prints the rule files under .claude/rules/ whose `paths` match a file named
// in a diff, each with the files that matched. A rule without `paths` applies
// to every file and is always printed.
//
// usage: node .claude/skills/review/matching-rules.mjs <diff-path>
//
// Run from the repository root. Rules are read from the working tree.
// Exit 1 when the diff names no file, or a rule's frontmatter is not a
// `paths` list of quoted patterns: an empty answer must not look like "no rule".
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RULES_DIR = ".claude/rules";

/** Old and new names of every file in a diff, a rename or a deletion included. */
export function filesInDiff(text) {
  const files = new Set();
  let inHeader = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("diff --git ")) {
      inHeader = true;
      // Only this line names an empty, binary or mode-only change.
      const same = /^diff --git a\/(.+) b\/\1$/.exec(line);
      if (same) files.add(same[1]);
    } else if (line.startsWith("@@")) {
      inHeader = false;
    } else if (inHeader) {
      const m = /^(?:--- a\/|\+\+\+ b\/|rename from |rename to |copy from |copy to )(.+?)\t?$/.exec(line);
      if (m) files.add(m[1]);
    }
  }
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
  for (const rule of readRules()) {
    const hit = rule.paths ? files.filter((f) => rule.paths.some((p) => matches(f, p))) : files;
    if (hit.length > 0) console.log(`${rule.name}\n${hit.map((f) => `    ${f}`).join("\n")}`);
  }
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
