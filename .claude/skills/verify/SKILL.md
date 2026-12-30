---
name: verify
description: Check changed files on this machine by running the tests that load, read, run or scan them, then the type check and lint, and report what ran and what stays unchecked. Use after changing code, tests, migrations, configuration or rule files, before a commit, and whenever the related tests of a file are needed.
argument-hint: "[changed files] [result-folder]"
---

# Verify

Arguments: `$ARGUMENTS` (the changed files, named from the repository root, and a result folder).

- **Changed files**, `<files>` below. When none are named, take them from `git status --porcelain` (list the files of an untracked directory one by one), plus `git diff --name-only origin/main...HEAD` when the branch is checked as a whole. A deleted file is named too.
- **Result folder**, `<out>` below: an existing folder outside the repository. When none is named, use the task's own result folder; without one, ask. `<unit>` is a short name for this run. List `<out>` first and pick a name no file there has, so nothing is overwritten.

This machine never runs the whole suite; CI does, and CI's result is the verdict on all tests. Run one test run at a time, with the two workers and the longer time limit the script sets. Shell commands follow CLAUDE.md's rules (one simple command per call, a literal redirect target, the `exit=` line).

## Steps

1. See the choice: `node .claude/skills/verify/run-tests.mjs --list <files>`. Each line gives the reason (`changed`, `imports`, `reads`, `runs`, `scans`) and the test. The rules are in the script's header; do not add or drop a test by hand without saying so in the report.
2. Run it: `node .claude/skills/verify/run-tests.mjs <files> > <out>/<unit>-tests.txt 2>&1 && echo exit=0 >> <out>/<unit>-tests.txt || echo exit=1 >> <out>/<unit>-tests.txt`. A long run goes in the background with the same command.
3. `node_modules/.bin/tsc --noEmit > <out>/<unit>-tsc.txt 2>&1 && echo exit=0 >> <out>/<unit>-tsc.txt || echo exit=1 >> <out>/<unit>-tsc.txt`
4. `node_modules/.bin/next lint > <out>/<unit>-lint.txt 2>&1 && echo exit=0 >> <out>/<unit>-lint.txt || echo exit=1 >> <out>/<unit>-lint.txt`
5. Read each file's end. The tests passed only when vitest's `Test Files` and `Tests` lines show no failure and the last line is `exit=0`. A file without those two lines means the tests did not run. When the script refuses because the choice is the whole suite, run no tests, still do steps 3 and 4, and report the tests as not run.

A failure is reported with its message as printed. Do not change a test to make it pass. When a failure looks like a time limit on a loaded machine, the failed file or group may be run once more by itself, into a new result file, to learn the cause. That run explains the failure and does not replace it: report both results, and leave the verdict on that test to CI.

## Report

- **Ran**: the `picked … of … test files` line, vitest's `Test Files` and `Tests` lines, and the result of `tsc` and lint, each with its result file.
- **Not checked**, always, even when everything passed:
  - the tests that were not picked: how many, left to CI;
  - what the tests skipped, when vitest reports any;
  - the changed files `tsc` does not see, by name: tests, `scripts/`, and anything but `.ts` and `.tsx` (`include` and `exclude` of `tsconfig.json`). Its `exit=0` says nothing about them;
  - the changed files lint does not see, by name: `next lint` without a folder reads only `src` here, so not `.claude/`, `scripts/` or the configuration files at the root;
  - time limits: tests run here with a longer limit than CI's, so one that passes here can still time out in CI;
  - the build, and behavior on a deployment;
  - the live database, when the change touches a migration or a query;
  - anything the script printed as able to change any test;
  - any step that failed to run or was denied, with its message.

The patch file and the verbatim list of commands for a commit are `/checkpoint`'s; this skill writes neither.
