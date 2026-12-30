// Picks the tests a set of changed files needs, and runs them.
//
// usage: node .claude/skills/verify/run-tests.mjs [--list] <changed file>...
//
// Run from the repository root; files are named from there, a deleted one too.
// --list prints the choice and runs nothing. A test is picked when it
//   changed   is one of the files;
//   imports   loads one of them, directly or through other modules;
//   reads     reads files as text and names one of them;
//   runs      starts a subprocess and names one of them, or its folder;
//   scans     lists a folder and reads what it finds, or searches with
//             git grep. Every such test is picked every time: which files it
//             covers is not in its text.
// The scanning tests are found by what they call, here and in the helpers they
// import from their own folder, so a new one needs no entry anywhere.
//
// Not seen: a file name built at run time in a test that does not scan, an
// import whose path is not a plain string, and a file that only the subprocess
// itself loads. CI runs every test.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const changed = [...new Set(args.filter((a) => a !== "--list").map((a) =>
  path.relative(ROOT, path.resolve(ROOT, a)).split(path.sep).join("/")))];

const fail = (message) => {
  console.error(`run-tests: ${message}`);
  process.exit(1);
};
if (changed.length === 0) fail("name at least one changed file");
if (!fs.existsSync("node_modules/vitest/vitest.mjs")) fail("vitest is not installed here; run npm ci at the repository root");
const unknown = changed.filter((f) => !fs.existsSync(f) && !wasTracked(f));
if (unknown.length > 0) fail(`no such file now or in origin/main: ${unknown.join(", ")}`);

function wasTracked(file) {
  return ["HEAD", "origin/main"].some((ref) => spawnSync("git", ["cat-file", "-e", `${ref}:${file}`]).status === 0);
}

const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const isTest = (f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f);
const sources = fs.readdirSync("src", { recursive: true })
  .map((f) => `src/${f.split(path.sep).join("/")}`)
  .filter((f) => CODE.test(f));
const known = new Set([...sources, ...changed]);
const text = new Map(sources.map((f) => [f, fs.readFileSync(f, "utf8")]));

const IMPORT = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\(|\bimportActual(?:<[^>]*>)?\s*\(|\bmock\s*\()\s*(["'`])([^"'`\n]+)\1/g;
function resolveImport(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith(".")) base = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  const tries = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js"];
  const found = tries.find((ending) => known.has(base + ending));
  return found === undefined ? null : base + found;
}
const imports = new Map(sources.map((f) => [
  f, [...text.get(f).matchAll(IMPORT)].map((m) => resolveImport(f, m[2])).filter(Boolean),
]));

/** Everything a file loads, itself included; `keep` limits which files are followed. */
function reach(start, keep = () => true) {
  const seen = new Set([start]);
  for (const f of seen) for (const next of imports.get(f) ?? []) if (keep(next)) seen.add(next);
  return seen;
}

const SCAN = new RegExp([
  /\b(?:readdir(?:Sync)?|opendir(?:Sync)?|glob(?:Sync)?)\s*\(/,
  /import\.meta\.glob/,
  /["'`]ls-(?:files|tree)["'`]/,
  /\[\s*["'`]grep["'`]/, // ["grep", ...] handed to git
  /\bexec(?:Sync)?\s*\(\s*["'`]git (?:grep|ls-files|ls-tree)\b/, // one command string
].map((r) => r.source).join("|"));
const RUN = /["'`](?:node:)?child_process["'`]/;
const READ = /\breadFile(?:Sync)?\s*\(/;
const word = (s, after = "\\w-") => new RegExp(`(?<![\\w-])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![${after}])`);
/** True when `body` names `file`: the file name, and for a name many files share, its folder too. */
function names(body, file) {
  const base = path.posix.basename(file);
  const shared = /^(route|page|layout|index)\.[jt]sx?$/.test(base) || base === "SKILL.md";
  const name = CODE.test(base) && !shared ? base.replace(CODE, "") : base;
  // Followed by a slash it is a folder of that name (supabase/migrations), not the file.
  if (!word(name, "\\w/-").test(body)) return false;
  const folder = path.posix.basename(path.posix.dirname(file));
  return !shared || folder === "app" || word(folder).test(body);
}
/** True when `body` names the folder that holds `file`, from the root: git picks a hook by its folder. */
const namesFolder = (body, file) => file.includes("/") && word(path.posix.dirname(file)).test(body);

const picked = new Map();
const tests = sources.filter(isTest).sort();
for (const test of tests) {
  const own = [...reach(test, (f) => f.includes("/__tests__/") && !isTest(f))].map((f) => text.get(f) ?? "").join("\n");
  const loaded = reach(test);
  const why = [];
  if (changed.includes(test)) why.push("changed");
  if (changed.some((f) => f !== test && loaded.has(f))) why.push("imports");
  if (READ.test(own) && changed.some((f) => f !== test && names(own, f))) why.push("reads");
  if (RUN.test(own) && changed.some((f) => f !== test && (names(own, f) || namesFolder(own, f)))) why.push("runs");
  if (SCAN.test(own)) why.push("scans");
  if (why.length > 0) picked.set(test, why);
}

for (const [test, why] of picked) console.log(`${why.join("+").padEnd(20)} ${test}`);
const count = (reason) => [...picked.values()].filter((why) => why.includes(reason)).length;
console.log(`picked ${picked.size} of ${tests.length} test files (changed ${count("changed")}, imports ${count("imports")}, reads ${count("reads")}, runs ${count("runs")}, scans ${count("scans")})`);
const wide = changed.filter((f) => /^(package(-lock)?\.json|tsconfig\.json|vitest\.config\.\w+|\.npmrc)$/.test(f));
if (wide.length > 0) console.log(`can change any test, and only CI runs them all: ${wide.join(", ")}`);
if (count("scans") === 0) fail("no scanning test was found; the search in this script no longer fits the tests");
if (picked.size === tests.length) fail("the choice is the whole suite, which is not run here; leave it to CI");
if (listOnly) process.exit(0);

// The longer time limit keeps a busy machine from failing a test that only ran
// slowly; CI keeps vitest's own limit.
const run = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2", "--testTimeout=60000", ...picked.keys()], { stdio: "inherit" });
if (run.error) fail(run.error.message);
process.exit(run.status ?? 1);
