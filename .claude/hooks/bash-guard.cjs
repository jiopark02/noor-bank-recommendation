#!/usr/bin/env node
// PreToolUse guard for the Bash tool. Reads the hook input JSON from stdin and
// exits 2 (blocking, stderr is the reason Claude sees) when the command:
//   - stages the whole tree (git add or git stage with -A / -u, --all /
//     --update / --no-ignore-removal or any prefix git accepts for them, or a
//     pathspec that names the whole tree: . / ./ / .\ / :/ / :(top) / .. and
//     the like)
//   - commits every tracked change (git commit -a, --all or a prefix of it,
//     or a whole-tree pathspec such as git commit . -m x)
//   - carries a Co-Authored-By trailer into a commit (message, heredoc or -F file)
//   - skips the git hooks on a commit (--no-verify, an abbreviation of it down
//     to --no-veri, or -n), overrides core.hooksPath with git -c /
//     --config-env, sets any GIT_CONFIG_* variable in front of git, points a
//     commit elsewhere with --git-dir / --work-tree / GIT_DIR= / GIT_WORK_TREE=,
//     or commits in a repository whose core.hooksPath is not .githooks or
//     that has no .githooks/pre-commit, or (off Windows) one that is not
//     executable (anything unreadable also blocks); .githooks/pre-commit is
//     what refuses a commit on main
//   - commits whose repository directory (git -C or the hook cwd), whose
//     repository top, or whose -F / --file value (or a prefix of --file git
//     accepts) is a UNC or device path, as written: two leading slashes or
//     backslashes in any mix, or \??\; the guard itself never opens such a
//     path or starts a process in one, since on Windows that alone can
//     authenticate to a remote host
//   - commits when git is not found on PATH (absolute entries only)
//   - runs git in another directory with the global option -C (as its own
//     word or with the path attached), also after other global options that
//     are listed in GIT_GLOBAL_FLAGS, carry their value after "=", or are
//     listed in GIT_GLOBAL_WITH_VALUE, whose separate value the guard skips;
//     -C after the subcommand (git log -C, git commit -C HEAD) is that
//     subcommand's own option and passes. A rule that reads the command alone
//     answers first; the -C block comes before the guard runs any git
//   - runs git with any other option before the subcommand (one in neither
//     list, and not a "--" long option with its value after "="), since a
//     separate value it takes would be read as the subcommand and hide the
//     rest of the command from every git rule. -v / --version / -h / --help
//     end the global options: git turns them into the version or help
//     subcommand and passes it every later word, so those words (-C, push
//     --force or an unknown option alike) pass
//   - force-pushes (--force, -f, --force-with-lease, +refspec)
//   - edits in place with sed (-i / --in-place), which rewrites CRLF files
// Anything else exits 0 with no output, so the normal permission flow applies.
//
// This is a guardrail, not a security boundary. Not followed or not checked:
//   - shell-expanded globs (git add *), eval, variables, xargs, and env with
//     options (env -i git add -A)
//   - git add / git stage / git commit pathspecs that reach the whole tree in
//     other ways: a quoted glob git expands itself ('*', ':(glob)**'), an
//     absolute path to the repository, only exclude pathspecs (git add ':!x'
//     adds everything else), or a list read with --pathspec-from-file
//   - git aliases, including ones defined on the spot with -c alias.*=...
//   - config pulled in by -c include.path=... or includeIf
//   - a GIT_COMMON_DIR assignment
//   - git that is not the first word of a simple command, which every git
//     rule here (add, commit, push, -C and the unknown global option block
//     alike) misses: a { ...; } group, a shell keyword such as if / then /
//     while, !, an uppercase GIT, a wrapper outside env / command / exec /
//     time / nohup (timeout 5 git ...), or a backtick substitution, which is
//     not analysed as $( ) is
//   - a global option the lists describe wrongly: one in GIT_GLOBAL_FLAGS or
//     spelled with "=" that git would still read with a separate value, or
//     one in GIT_GLOBAL_WITH_VALUE that git reads without one; the lists
//     follow the git(1) options of the git release they were checked against,
//     plus --shallow-file, which git(1) does not document but git accepts
//   - --exec-path=<dir>, which makes git look for its subcommand programs in
//     another directory
//   - a cd earlier on the line: the core.hooksPath and hook-file reads use
//     the hook cwd (a commit with the user's own git -C is blocked before
//     them; the guard passes that directory to the git it runs as -C)
//   - a GIT_DIR exported earlier (export GIT_DIR=...; git commit); assignments
//     are seen only in front of the git word itself
//   - prefixes of --no-verify shorter than --no-veri
//   - edits to .githooks/pre-commit itself, or to git config other than by -c
//   - a network share reached indirectly: the UNC and device check reads only
//     how a path is spelled, so a share mapped to a drive letter (Z:\...), a
//     junction or symbolic link to one, a .git file whose gitdir (or a
//     commondir) points at one, or an include.path that names one looks
//     local; the git the guard runs can still open it
//   - $'...' quoting, whose escapes are not decoded
//   - commits on main that never run pre-commit (git merge, cherry-pick,
//     rebase, plumbing such as commit-tree / update-ref); those stay behind
//     the permission prompt
//   - commands run through the PowerShell tool, which this Bash matcher never
//     sees (the git hook still applies to them)
//
// The guard runs git by an absolute path found once on PATH, from git's own
// directory, with the repository passed as git -C. Empty, relative, UNC and
// device PATH entries are skipped; an absolute entry is trusted as the
// user's choice. A bare "git" would let Windows pick a git.exe or git.com
// from the child's cwd before PATH.

"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const MAX_DEPTH = 3;

const MESSAGES = {
  add: "bash-guard: whole-tree staging is blocked; stage files by path.",
  commitAll:
    "bash-guard: commit -a stages every tracked change; stage files by path, then commit.",
  commitPathspec:
    "bash-guard: commit with a whole-tree pathspec commits every tracked change; stage files by path, then commit.",
  coAuthor:
    "bash-guard: commit message contains Co-Authored-By; remove the trailer.",
  noVerify: "bash-guard: commit --no-verify / -n skips the pre-commit hook; commit without it.",
  hooksPathOverride: "bash-guard: git -c core.hooksPath overrides the repository's hooks; drop the -c option.",
  hooksPathUnset:
    "bash-guard: commit is blocked because core.hooksPath is not .githooks in this repository (or could not be read); run: git config core.hooksPath .githooks",
  hookFileMissing:
    "bash-guard: commit is blocked because .githooks/pre-commit is missing at the top of this repository (or the top could not be read); commit from a checkout that has it.",
  hookNotExecutable:
    "bash-guard: commit is blocked because .githooks/pre-commit is not executable, so git would skip it; restore its execute bit (chmod +x .githooks/pre-commit).",
  gitDirOverride:
    "bash-guard: commit with --git-dir / --work-tree / GIT_DIR / GIT_WORK_TREE is blocked; run it from inside the repository instead.",
  gitConfigEnv:
    "bash-guard: GIT_CONFIG_* in front of git can override core.hooksPath; drop the assignment.",
  gitNotFound:
    "bash-guard: commit is blocked because git was not found on PATH (only absolute PATH entries are searched), so core.hooksPath could not be read; put git's directory on PATH as an absolute path.",
  networkRepoDir:
    "bash-guard: commit is blocked because its repository directory (git -C, the hook cwd or the repository top) is a UNC or device path, which the guard does not open; commit from a local checkout.",
  networkMessageFile:
    "bash-guard: commit -F / --file names a UNC or device path, which the guard does not open; write the message to a local file and pass that.",
  gitDashC:
    "bash-guard: git -C <dir> is blocked; run the git command from the current directory without -C.",
  gitUnknownGlobal:
    "bash-guard: a git global option the guard does not know (before the subcommand) is blocked, since a value it takes could hide the subcommand; drop the option or ask the operator.",
  push: "bash-guard: force push is blocked; push without force or ask the operator.",
  sed: "bash-guard: sed -i rewrites line endings on this CRLF tree; use the Edit tool or perl -i and check the CR count.",
};

const CO_AUTHOR = /co-authored-by/i;

// ---------------------------------------------------------------------------
// Tokenizer
//
// Splits a command string into simple commands. Each simple command is
// { words: string[], raw: string }, where raw is the source text of that
// command plus the bodies of any heredocs it declared. Quotes are removed from
// words; $(...) is kept verbatim inside the word and its contents are also
// analysed as commands of their own (subs). Heredoc bodies are never parsed
// as commands.
// ---------------------------------------------------------------------------

// Reads a heredoc delimiter starting at s[j] (just past "<<"). Returns
// { delim, stripTabs, next }.
function readHeredocDelim(s, j) {
  let stripTabs = false;
  if (s[j] === "-") {
    stripTabs = true;
    j++;
  }
  while (s[j] === " " || s[j] === "\t") j++;
  let delim = "";
  while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
    if (s[j] === "'" || s[j] === '"') {
      const q = s[j];
      const end = s.indexOf(q, j + 1);
      const stop = end === -1 ? s.length : end;
      delim += s.slice(j + 1, stop);
      j = stop + 1;
    } else if (s[j] === "\\") {
      delim += s[j + 1] || "";
      j += 2;
    } else {
      delim += s[j];
      j++;
    }
  }
  return { delim, stripTabs, next: j };
}

// Starting just past a newline, skips the bodies of the given heredocs and
// returns { next, bodies }.
function skipHeredocBodies(s, i, heredocs) {
  const bodies = [];
  for (const h of heredocs) {
    const lines = [];
    while (i < s.length) {
      let nl = s.indexOf("\n", i);
      if (nl === -1) nl = s.length;
      const line = s.slice(i, nl).replace(/\r$/, "");
      i = nl + 1;
      const cmp = h.stripTabs ? line.replace(/^\t+/, "") : line;
      if (cmp === h.delim) break;
      lines.push(line);
    }
    bodies.push(lines.join("\n"));
  }
  return { next: i, bodies };
}

function readSubstitution(s, i) {
  // s[i] === "(" right after "$". Returns the index just past the matching ")".
  // Heredoc bodies inside are skipped, so an apostrophe or parenthesis in a
  // commit message body does not unbalance the scan.
  let depth = 1;
  let j = i + 1;
  let quote = null;
  let pending = [];
  while (j < s.length && depth > 0) {
    const c = s[j];
    if (!quote && c === "<" && s[j + 1] === "<" && s[j + 2] !== "<") {
      const h = readHeredocDelim(s, j + 2);
      pending.push(h);
      j = h.next;
      continue;
    }
    if (!quote && c === "\n" && pending.length) {
      j = skipHeredocBodies(s, j + 1, pending).next;
      pending = [];
      continue;
    }
    if (quote) {
      if (c === "\\" && quote === '"') {
        j += 2;
        continue;
      }
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "\\") {
      j += 2;
      continue;
    } else if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
    }
    j++;
  }
  return j;
}

function tokenize(s) {
  const commands = [];
  const subs = [];
  let words = [];
  let word = "";
  let inWord = false;
  let segStart = 0;
  let pendingHeredocs = [];
  let heredocBodies = [];
  let dropNextWord = false;

  function endWord() {
    if (inWord) {
      if (dropNextWord) {
        dropNextWord = false;
      } else {
        words.push(word);
      }
    }
    word = "";
    inWord = false;
  }

  function endCommand(endIdx) {
    endWord();
    if (words.length > 0 || heredocBodies.length > 0) {
      commands.push({
        words,
        raw: s.slice(segStart, endIdx) + "\n" + heredocBodies.join("\n"),
      });
    }
    words = [];
    heredocBodies = [];
    dropNextWord = false;
  }

  function readHeredocBodies(i) {
    // i is the index just past a newline. Consumes every pending heredoc body.
    const { next, bodies } = skipHeredocBodies(s, i, pendingHeredocs);
    heredocBodies.push(...bodies);
    pendingHeredocs = [];
    return next;
  }

  let i = 0;
  while (i < s.length) {
    const c = s[i];

    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      const stop = end === -1 ? s.length : end;
      word += s.slice(i + 1, stop);
      inWord = true;
      i = stop + 1;
      continue;
    }

    if (c === '"') {
      inWord = true;
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        // As in bash: inside double quotes a backslash escapes only $ ` " \
        // and a newline (which it removes with itself); before anything else
        // it stays, so "\\\host\share" is \\host\share, as git receives it.
        if (s[j] === "\\" && j + 1 < s.length) {
          const next = s[j + 1];
          if (next === "\n") {
            j += 2;
            continue;
          }
          if (next === "$" || next === "`" || next === '"' || next === "\\") {
            word += next;
            j += 2;
            continue;
          }
          word += "\\";
          j += 1;
          continue;
        }
        if (s[j] === "$" && s[j + 1] === "(") {
          const end = readSubstitution(s, j + 1);
          word += s.slice(j, end);
          subs.push(s.slice(j + 2, end - 1));
          j = end;
          continue;
        }
        word += s[j];
        j++;
      }
      i = j + 1;
      continue;
    }

    if (c === "\\") {
      if (s[i + 1] === "\n") {
        i += 2;
        continue;
      }
      word += s[i + 1] || "";
      inWord = true;
      i += 2;
      continue;
    }

    if (c === "$" && s[i + 1] === "(") {
      const end = readSubstitution(s, i + 1);
      word += s.slice(i, end);
      subs.push(s.slice(i + 2, end - 1));
      inWord = true;
      i = end;
      continue;
    }

    if (c === "\n") {
      endCommand(i);
      i = readHeredocBodies(i + 1);
      segStart = i;
      continue;
    }

    if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      endCommand(i);
      i++;
      while (i < s.length && (s[i] === "&" || s[i] === "|" || s[i] === ";")) i++;
      segStart = i;
      continue;
    }

    if (c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
      // Heredoc: <<DELIM, <<-DELIM, <<'DELIM', <<"DELIM"
      endWord();
      const h = readHeredocDelim(s, i + 2);
      pendingHeredocs.push({ delim: h.delim, stripTabs: h.stripTabs });
      i = h.next;
      continue;
    }

    if (c === "<" || c === ">") {
      // Redirection: drop an all-digit fd prefix and the target word.
      if (inWord && /^\d+$/.test(word)) {
        word = "";
        inWord = false;
      } else {
        endWord();
      }
      let j = i + 1;
      while (j < s.length && /[<>&|]/.test(s[j])) j++;
      // "2>&1" style: the target is an fd and part of the operator.
      if (s[j - 1] === "&" && /\d/.test(s[j] || "")) {
        while (j < s.length && /\d/.test(s[j])) j++;
      } else {
        dropNextWord = true;
      }
      i = j;
      continue;
    }

    if (c === " " || c === "\t" || c === "\r") {
      endWord();
      i++;
      continue;
    }

    word += c;
    inWord = true;
    i++;
  }
  endCommand(s.length);

  return { commands, subs };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

function baseName(w) {
  return w.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
}

// Scans a short-option cluster such as "-am" letter by letter. Returns
// { letters, valueLetter } where letters are the flags seen before the first
// letter that takes a value, and valueLetter is that letter (or null) along
// with whether its value is attached in the same token.
function scanCluster(token, valueLetters) {
  const letters = [];
  for (let k = 1; k < token.length; k++) {
    const ch = token[k];
    letters.push(ch);
    if (valueLetters.includes(ch)) {
      return { letters, valueLetter: ch, attached: token.slice(k + 1) };
    }
  }
  return { letters, valueLetter: null, attached: "" };
}

// Walks an argument list, separating options from operands. longWithValue
// lists long options that take a separate value when written without "=".
// attachedOnly lists value letters whose value is optional and only ever
// attached (-uno, -S<key>), so they never consume the next argument.
// abbreviatedWithValue lists long options that also take a separate value
// when written as a prefix git accepts (--fil for --file; see abbreviates).
function parseArgs(args, valueLetters, longWithValue, attachedOnly = [], abbreviatedWithValue = []) {
  const longs = [];
  const shortLetters = [];
  const operands = [];
  const values = []; // { opt, value }
  let k = 0;
  let endOfOptions = false;
  while (k < args.length) {
    const a = args[k];
    if (endOfOptions) {
      operands.push(a);
    } else if (a === "--") {
      endOfOptions = true;
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      longs.push(name);
      if (eq !== -1) {
        values.push({ opt: name, value: a.slice(eq + 1) });
      } else if (
        (longWithValue.includes(name) || abbreviates(name, abbreviatedWithValue)) &&
        k + 1 < args.length
      ) {
        values.push({ opt: name, value: args[k + 1] });
        k++;
      }
    } else if (a.startsWith("-") && a.length > 1) {
      const { letters, valueLetter, attached } = scanCluster(a, valueLetters);
      shortLetters.push(...letters);
      if (valueLetter) {
        if (attached !== "") {
          values.push({ opt: "-" + valueLetter, value: attached });
        } else if (k + 1 < args.length && !attachedOnly.includes(valueLetter)) {
          values.push({ opt: "-" + valueLetter, value: args[k + 1] });
          k++;
        }
      }
    } else {
      operands.push(a);
    }
    k++;
  }
  return { longs, shortLetters, operands, values };
}

// Global options git reads before the subcommand. Those that take a separate
// value (the next word) are in GIT_GLOBAL_WITH_VALUE; those that take none
// are in GIT_GLOBAL_FLAGS. Anything else in that position is blocked: an
// option the guard does not know may take a separate value, which would then
// be read as the subcommand and hide the rest of the command from every git
// rule. --shallow-file is not in git(1); it is listed because the git program
// accepts it, with a separate value.
// --exec-path takes its value only after "="; without one, it and --html-path,
// --man-path and --info-path make git print a path and exit. The guard still
// reads the next word as the subcommand, which can only over-block.
const GIT_GLOBAL_WITH_VALUE = [
  "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source", "--shallow-file",
];
// git turns these into the version or help subcommand, and every word after
// them is an argument of that subcommand, not a global option.
const GIT_GLOBAL_AS_SUBCOMMAND = ["-v", "--version", "-h", "--help"];
const GIT_GLOBAL_FLAGS = [
  "-p", "--paginate", "-P", "--no-pager",
  "--exec-path", "--html-path", "--man-path", "--info-path",
  "--bare", "--no-replace-objects", "--no-lazy-fetch", "--no-optional-locks", "--no-advice",
  "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs",
];

// True for a global option the guard can step over without reading a value
// from the next word: a known flag, a long option with its value after "=",
// or -C with the path attached.
function isSingleWordGlobalOption(a) {
  if (GIT_GLOBAL_FLAGS.includes(a)) return true;
  if (a.startsWith("--") && a.indexOf("=") > 2) return true;
  return a.startsWith("-C") && a.length > 2;
}

// Git accepts any unambiguous prefix of a long option, so --al is --all and
// --upd is --update. A long option counts as one of the given names when it
// is "--" plus at least one letter and a prefix of that name. A prefix git
// would reject as ambiguous is blocked too, which costs nothing.
function abbreviates(longName, fullNames) {
  return longName.length >= 3 && fullNames.some((f) => f.startsWith(longName));
}

// Options of git add that stage every change in the tree when no narrower
// pathspec is given (--no-ignore-removal is a spelling of --all).
const ADD_WHOLE_TREE_LONGS = ["--all", "--update", "--no-ignore-removal"];

// True when a git add / stage / commit pathspec names the whole tree: ".",
// "./", ".\", ":/", ":(top)", ":(top)." and the like, a path that normalizes
// to "." (src/.., src\..),
// or one that climbs out of the current directory (..). The magic prefix is
// read in its long form ":(top,icase)" and its short form ":/"; an exclude
// pathspec (":!x", ":^x", ":(exclude)x") never counts.
function isWholeTreePathspec(operand) {
  let rest = operand;
  if (rest.startsWith(":(")) {
    const close = rest.indexOf(")");
    if (close === -1) return false;
    const magic = rest
      .slice(2, close)
      .split(",")
      .map((m) => m.trim().toLowerCase());
    if (magic.includes("exclude")) return false;
    rest = rest.slice(close + 1);
  } else if (rest.startsWith(":")) {
    let k = 1;
    while (k < rest.length && "/!^".includes(rest[k])) {
      if (rest[k] !== "/") return false;
      k++;
    }
    if (rest[k] === ":") k++;
    rest = rest.slice(k);
  }
  // Git for Windows reads a backslash in a pathspec as a separator (.\ is ./,
  // src\.. is src/..), so it is read as one here too. Elsewhere this only
  // blocks a name that holds a backslash, which costs nothing.
  const slashed = rest.replace(/\\/g, "/");
  const normalized = path.posix.normalize(slashed === "" ? "." : slashed).replace(/\/+$/, "");
  return normalized === "." || /^\.\.(\/\.\.)*$/.test(normalized);
}

function checkGitAdd(args) {
  const p = parseArgs(args, [], ["--chmod", "--pathspec-from-file"]);
  if (p.longs.some((l) => abbreviates(l, ADD_WHOLE_TREE_LONGS))) return MESSAGES.add;
  if (p.shortLetters.includes("A") || p.shortLetters.includes("u")) return MESSAGES.add;
  if (p.operands.some(isWholeTreePathspec)) return MESSAGES.add;
  return null;
}

// True for a path that starts with two separators in any mix of / and \
// (\\host\share, //host/share, \/host, \\.\device, \\?\C:\x) or with the NT
// prefix \??\. On Windows, opening such a path, or starting a process with
// it as cwd, can reach a remote host and send the user's credentials to it.
// Off Windows a leading // is a local path, and blocking it costs nothing.
function isNetworkOrDevicePath(p) {
  return /^[\\/]{2}/.test(p) || /^[\\/]\?\?[\\/]/.test(p);
}

// The absolute path of git, looked up once on PATH. Empty and relative
// entries ("." included) are skipped, so the current directory never
// supplies the binary, and so are UNC and device entries, without being
// opened. Every absolute entry (a drive-letter path on Windows, a /-rooted
// one elsewhere; surrounding double quotes are removed on Windows) is
// trusted as the user's choice: one that names a directory inside the
// repository still supplies git from there, and one on a mapped network
// drive is opened. On Windows the names tried in each entry are git.com then
// git.exe, the order a bare "git" uses. null when none is found, which
// blocks every commit.
let resolvedGit;
function resolveGit() {
  if (resolvedGit !== undefined) return resolvedGit;
  resolvedGit = null;
  const win = process.platform === "win32";
  const names = win ? ["git.com", "git.exe"] : ["git"];
  const entries = (process.env.PATH || "").split(path.delimiter);
  for (const entry of entries) {
    const dir = win ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (isNetworkOrDevicePath(dir)) continue;
    if (win ? !/^[A-Za-z]:[\\/]/.test(dir) : !dir.startsWith("/")) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (!win) fs.accessSync(candidate, fs.constants.X_OK);
      } catch (e) {
        continue;
      }
      resolvedGit = candidate;
      return resolvedGit;
    }
  }
  return resolvedGit;
}

// Runs git in repoDir through git -C, from git's own directory, and returns
// its trimmed stdout, or null when git is not found, fails or times out.
function runGit(repoDir, args) {
  const git = resolveGit();
  if (!git) return null;
  let r;
  try {
    r = spawnSync(git, ["-C", repoDir].concat(args), {
      cwd: path.dirname(git),
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
  } catch (e) {
    return null;
  }
  if (r.error || r.status !== 0) return null;
  return r.stdout.trim();
}

// The pre-commit hook in .githooks refuses commits on main, so a commit must
// run where git will find it. Reads core.hooksPath in repoDir (the hook cwd,
// since a commit with the user's own git -C is blocked before this read),
// passing it to git as -C; anything other than ".githooks", including
// unset or unreadable, blocks.
function checkHooksPath(repoDir) {
  if (runGit(repoDir, ["config", "--get", "core.hooksPath"]) !== ".githooks") return MESSAGES.hooksPathUnset;
  return null;
}

// core.hooksPath being .githooks is not enough if the checkout has no
// .githooks/pre-commit: git then runs no hook at all. Reads the top of the
// repository at repoDir; unreadable blocks.
function checkHookFile(repoDir) {
  const top = runGit(repoDir, ["rev-parse", "--show-toplevel"]);
  if (!top) return MESSAGES.hookFileMissing;
  if (isNetworkOrDevicePath(top)) return MESSAGES.networkRepoDir;
  const hook = path.join(top, ".githooks", "pre-commit");
  try {
    if (!fs.statSync(hook).isFile()) return MESSAGES.hookFileMissing;
  } catch (e) {
    return MESSAGES.hookFileMissing;
  }
  // Git skips a hook without the execute bit. Windows has no such bit, and
  // Git for Windows runs the hook regardless.
  if (process.platform !== "win32") {
    try {
      fs.accessSync(hook, fs.constants.X_OK);
    } catch (e) {
      return MESSAGES.hookNotExecutable;
    }
  }
  return null;
}

// Git accepts any unambiguous prefix of a long option; --no-veri is the
// shortest that this check treats as --no-verify.
function isNoVerify(longName) {
  return longName.length >= "--no-veri".length && "--no-verify".startsWith(longName);
}

function checkGitCommit(args, raw, cwd, repoDir, networkDirArg, dashC) {
  const p = parseArgs(
    args,
    ["m", "F", "c", "C", "t", "u", "S"],
    [
      "--message", "--file", "--author", "--date", "--template", "--reuse-message",
      "--reedit-message", "--fixup", "--squash", "--cleanup", "--trailer",
      "--pathspec-from-file",
    ],
    ["u", "S"],
    ["--file"]
  );
  if (p.longs.some((l) => abbreviates(l, ["--all"])) || p.shortLetters.includes("a")) return MESSAGES.commitAll;
  // git commit <pathspec> commits every tracked change the pathspec reaches,
  // staged or not, so a whole-tree pathspec is commit -a by another name.
  if (p.operands.some(isWholeTreePathspec)) return MESSAGES.commitPathspec;
  if (p.longs.some(isNoVerify) || p.shortLetters.includes("n")) return MESSAGES.noVerify;
  if (CO_AUTHOR.test(raw)) return MESSAGES.coAuthor;
  for (const v of p.values) {
    // --fil, --fil=x and the like are --file to git, so they are read alike.
    if ((v.opt === "-F" || abbreviates(v.opt, ["--file"])) && v.value !== "-") {
      const file = path.resolve(cwd, v.value);
      // Decided before the read: the raw value covers //host on every
      // platform, the resolved one a relative name under a UNC hook cwd.
      if (isNetworkOrDevicePath(v.value) || isNetworkOrDevicePath(file)) return MESSAGES.networkMessageFile;
      let text = "";
      try {
        text = fs.readFileSync(file, "utf8");
      } catch (e) {
        text = "";
      }
      if (CO_AUTHOR.test(text)) return MESSAGES.coAuthor;
    }
  }
  if (networkDirArg || isNetworkOrDevicePath(repoDir)) return MESSAGES.networkRepoDir;
  // Before git is looked up or run: a -C commit never starts a git process.
  if (dashC) return MESSAGES.gitDashC;
  if (!resolveGit()) return MESSAGES.gitNotFound;
  return checkHooksPath(repoDir) || checkHookFile(repoDir);
}

const HOOKS_PATH_SETTING = /^core\.hookspath(=|$)/i;

function checkGitPush(args) {
  const p = parseArgs(args, ["o"], ["--repo", "--receive-pack", "--exec", "--push-option"]);
  if (p.longs.some((l) => l === "--force" || l === "--force-with-lease")) return MESSAGES.push;
  if (p.shortLetters.includes("f")) return MESSAGES.push;
  if (p.operands.some((o) => o.startsWith("+"))) return MESSAGES.push;
  return null;
}

function checkSed(args) {
  const p = parseArgs(args, ["e", "f", "l"], ["--expression", "--file", "--line-length"]);
  if (p.longs.includes("--in-place")) return MESSAGES.sed;
  if (p.shortLetters.includes("i")) return MESSAGES.sed;
  return null;
}

function checkCommand(cmd, cwd, depth) {
  const words = cmd.words.slice();
  // Leading assignments and wrappers, in any order (env GIT_DIR=x git ...).
  // Each assignment's name is checked before it is dropped.
  let gitDirEnv = false;
  let gitConfigEnv = false;
  while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || ["env", "command", "exec", "time", "nohup"].includes(words[0]))) {
    const assigned = words[0].split("=")[0];
    if (assigned === "GIT_DIR" || assigned === "GIT_WORK_TREE") gitDirEnv = true;
    if (assigned.startsWith("GIT_CONFIG_")) gitConfigEnv = true;
    words.shift();
  }
  if (words.length === 0) return null;

  const name = baseName(words[0]);
  const args = words.slice(1);

  if ((name === "bash" || name === "sh") && depth < MAX_DEPTH) {
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a) && k + 1 < args.length) {
        return analyse(args[k + 1], cwd, depth + 1);
      }
    }
    return null;
  }

  if (name === "sed") return checkSed(args);

  if (name === "git") {
    if (gitConfigEnv) return MESSAGES.gitConfigEnv;
    let k = 0;
    // Absolute, because git runs from its own directory with this as -C.
    let repoDir = path.resolve(cwd);
    // A -C value that is a UNC or device path as written (path.resolve off
    // Windows would turn //host into /host).
    let networkDirArg = false;
    let gitDirOption = false;
    // -C in global-option position, as "-C <dir>" or with the path attached.
    let dashC = false;
    while (k < args.length && args[k].startsWith("-")) {
      const a = args[k];
      // Read as the subcommand below, which no rule of its own matches.
      if (GIT_GLOBAL_AS_SUBCOMMAND.includes(a)) break;
      if (a.startsWith("-C")) dashC = true;
      if (a.startsWith("--config-env=") && HOOKS_PATH_SETTING.test(a.slice("--config-env=".length))) {
        return MESSAGES.hooksPathOverride;
      }
      const optName = a.split("=")[0];
      if (optName === "--git-dir" || optName === "--work-tree") gitDirOption = true;
      if (GIT_GLOBAL_WITH_VALUE.includes(a)) {
        const v = args[k + 1];
        if ((a === "-c" || a === "--config-env") && v !== undefined && HOOKS_PATH_SETTING.test(v)) {
          return MESSAGES.hooksPathOverride;
        }
        // Successive -C options resolve against each other, as git does.
        if (a === "-C" && v !== undefined) {
          if (isNetworkOrDevicePath(v)) networkDirArg = true;
          repoDir = path.resolve(repoDir, v);
        }
        k += 2;
      } else if (isSingleWordGlobalOption(a)) {
        k += 1;
      } else {
        return MESSAGES.gitUnknownGlobal;
      }
    }
    const sub = args[k];
    const rest = args.slice(k + 1);
    const dashCReason = dashC ? MESSAGES.gitDashC : null;
    // git stage is a built-in synonym of git add, not an alias.
    if (sub === "add" || sub === "stage") return checkGitAdd(rest) || dashCReason;
    if (sub === "commit") {
      if (gitDirEnv || gitDirOption) return MESSAGES.gitDirOverride;
      return checkGitCommit(rest, cmd.raw, cwd, repoDir, networkDirArg, dashC);
    }
    if (sub === "push") return checkGitPush(rest) || dashCReason;
    return dashCReason;
  }
  return null;
}

function analyse(command, cwd, depth) {
  const { commands, subs } = tokenize(command);
  for (const cmd of commands) {
    const reason = checkCommand(cmd, cwd, depth);
    if (reason) return reason;
  }
  if (depth < MAX_DEPTH) {
    for (const sub of subs) {
      const reason = analyse(sub, cwd, depth + 1);
      if (reason) return reason;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function block(message) {
  process.stderr.write(message + "\n");
  process.exit(2);
}

function main(input) {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch (e) {
    block("bash-guard could not read its input; report this");
    return;
  }
  const command = payload && payload.tool_input && payload.tool_input.command;
  if (typeof command !== "string") {
    block("bash-guard could not read its input; report this");
    return;
  }
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();

  let reason;
  try {
    reason = analyse(command, cwd, 0);
  } catch (e) {
    block("bash-guard failed while checking the command; report this: " + (e && e.message));
    return;
  }
  if (reason) block(reason);
  process.exit(0);
}

let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
});
process.stdin.on("end", () => main(data));
