// Execution tests for the Claude Code PreToolUse guard in
// .claude/hooks/bash-guard.cjs. Each case spawns the real script with the hook
// input JSON on stdin and asserts the exit code (2 = blocked, 0 = pass) and,
// for blocks, the stderr reason.
//
// Run: npm run test   (vitest)

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const SCRIPT = path.resolve(__dirname, "../../../.claude/hooks/bash-guard.cjs");

function run(command: unknown, cwd?: string) {
  const input = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    cwd: cwd ?? process.cwd(),
    tool_input: { command },
  });
  const r = spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}

function runRaw(input: string) {
  const r = spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}

// A fresh repository in a temp directory, with core.hooksPath set to
// hooksPath when given and, unless hookFile is false, a .githooks/pre-commit
// file. The guard lets a commit through only where core.hooksPath is
// ".githooks" and that file exists.
function makeRepo(hooksPath?: string, hookFile = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bash-guard-repo-"));
  for (const args of [["init", "-q"], ...(hooksPath ? [["config", "core.hooksPath", hooksPath]] : [])]) {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }
  if (hookFile) {
    fs.mkdirSync(path.join(dir, ".githooks"));
    const hook = path.join(dir, ".githooks", "pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(hook, 0o755);
  }
  return dir;
}

// Forward slashes: an unquoted backslash is an escape to bash, and to the guard.
const slash = (p: string) => p.replace(/\\/g, "/");

const HEREDOC_COMMIT_WITH_TRAILER = [
  "git commit -m \"$(cat <<'EOF'",
  "Fix the thing",
  "",
  "Co-Authored-By: Someone <someone@example.com>",
  "EOF",
  ')"',
].join("\n");

const HEREDOC_COMMIT_MENTIONING_RULES = [
  "git commit -F - <<'EOF'",
  "Block git add -A and sed -i in the guard",
  "",
  "It doesn't stop git push --force via eval (that's a known gap).",
  "EOF",
].join("\n");

const SUBSTITUTION_COMMIT_MENTIONING_RULES = [
  "git commit -m \"$(cat <<'EOF'",
  "Don't run git add -A (it stages everything)",
  "EOF",
  ')"',
].join("\n");

describe("bash-guard: blocks", () => {
  const cases: Array<[string, string]> = [
    ["git add -A", "whole-tree staging"],
    ["git add --all", "whole-tree staging"],
    ["git add .", "whole-tree staging"],
    ["git add -- .", "whole-tree staging"],
    ["git add -u", "whole-tree staging"],
    ["git add --update", "whole-tree staging"],
    ["git add :/", "whole-tree staging"],
    ["git add -vA", "whole-tree staging"],
    ["cd /c/dev/noor && git add -A", "whole-tree staging"],
    ["git -C /c/dev/noor add -A", "whole-tree staging"],
    ['bash -c "git add -A"', "whole-tree staging"],
    ["git commit -a -m x", "commit -a"],
    ["git commit --all -m x", "commit -a"],
    ["git commit -am x", "commit -a"],
    // Prefixes git accepts for the long options, and other spellings of the
    // whole tree as a pathspec.
    ["git add --al", "whole-tree staging"],
    ["git add --upd", "whole-tree staging"],
    ["git add --u", "whole-tree staging"],
    ["git add --no-ignore-removal", "whole-tree staging"],
    ["git add --no-ig", "whole-tree staging"],
    ["git add ./", "whole-tree staging"],
    ["git add .//", "whole-tree staging"],
    ["git add src/..", "whole-tree staging"],
    ["git add ..", "whole-tree staging"],
    ["git add ':(top)'", "whole-tree staging"],
    ["git add ':(top).'", "whole-tree staging"],
    ["git add ':(top,icase)'", "whole-tree staging"],
    ["git add ':/:'", "whole-tree staging"],
    ["git add -- ':/.'", "whole-tree staging"],
    ["git commit --al -m x", "commit -a"],
    ["git commit --a -m x", "commit -a"],
    // Backslash spellings, which Git for Windows reads as separators. In the
    // source, '\\' is one backslash in the command; unquoted, bash needs two.
    ["git add '.\\'", "whole-tree staging"],
    ["git add .\\\\", "whole-tree staging"],
    ["git add 'src\\..'", "whole-tree staging"],
    ["git add src\\\\..", "whole-tree staging"],
    ["git add '.\\\\'", "whole-tree staging"],
    // git stage is git add under another name.
    ["git stage -A", "whole-tree staging"],
    ["git stage --all", "whole-tree staging"],
    ["git stage .", "whole-tree staging"],
    ["git stage '.\\'", "whole-tree staging"],
    // A whole-tree pathspec on a commit commits every tracked change.
    ["git commit . -m x", "whole-tree pathspec"],
    ["git commit -m x -- .", "whole-tree pathspec"],
    ["git commit -m x ':/'", "whole-tree pathspec"],
    ["git commit -m x '.\\'", "whole-tree pathspec"],
    ["git commit -i -m x src/..", "whole-tree pathspec"],
    ['git commit -m "x" -m "Co-Authored-By: A <a@example.com>"', "Co-Authored-By"],
    ['git commit -m "x\n\nco-authored-by: A <a@example.com>"', "Co-Authored-By"],
    [HEREDOC_COMMIT_WITH_TRAILER, "Co-Authored-By"],
    ["git push --force", "force push"],
    ["git push -f origin main", "force push"],
    ["git push --force-with-lease", "force push"],
    ["git push --force-with-lease=main:abc origin main", "force push"],
    ["git push -uf origin main", "force push"],
    ["git push origin +main", "force push"],
    ["sed -i 's/a/b/' x", "sed -i"],
    ["sed -i.bak 's/a/b/' x", "sed -i"],
    ["sed --in-place 's/a/b/' x", "sed -i"],
    ["sed -ni 's/a/b/p' x", "sed -i"],
    ["sed 's/a/b/' -i x", "sed -i"],
    ["grep -l foo * | xargs echo; sed -i 's/a/b/' x", "sed -i"],
  ];

  for (const [command, reason] of cases) {
    it(`blocks: ${JSON.stringify(command)}`, () => {
      const r = run(command);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(reason);
    });
  }
});

describe("bash-guard: commit -F file", () => {
  let dir: string;
  beforeAll(() => {
    // A repository with the hooks path set, so only the -F rule decides.
    dir = makeRepo(".githooks");
    fs.writeFileSync(path.join(dir, "with.txt"), "Fix\r\n\r\nCo-Authored-By: A <a@example.com>\r\n");
    fs.writeFileSync(path.join(dir, "without.txt"), "Fix the thing\n");
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("blocks a -F file that carries the trailer (relative to the hook cwd)", () => {
    const r = run("git commit -F with.txt", dir);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Co-Authored-By");
  });

  it("blocks --file=<absolute path> that carries the trailer", () => {
    // Forward slashes: an unquoted backslash is an escape to bash, and to the guard.
    const abs = path.join(dir, "with.txt").replace(/\\/g, "/");
    const r = run(`git commit --file=${abs}`, dir);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Co-Authored-By");
  });

  it("passes a -F file without the trailer", () => {
    expect(run("git commit -F without.txt", dir).status).toBe(0);
  });

  it("passes a -F file that does not exist (git reports that itself)", () => {
    expect(run("git commit -F missing.txt", dir).status).toBe(0);
  });
});

describe("bash-guard: passes", () => {
  // Commit cases need a repository with the hooks path set; the others ignore cwd.
  let repo: string;
  beforeAll(() => {
    repo = makeRepo(".githooks");
  });
  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const cases: string[] = [
    'echo "git add -A"',
    'grep -n "sed -i" f',
    "git add -- ./path",
    "git add .gitignore src/a.b.ts",
    "git add -- src/u.ts",
    "git add src/x.ts",
    // Narrower pathspecs and options that only look like the whole-tree ones.
    "git add ./src/x.ts",
    "git add src/",
    "git add ':(top)src/x.ts'",
    "git add ':/src/x.ts'",
    "git add src ':!src/x.ts'",
    "git add --chmod=+x scripts/x.sh",
    "git add --intent-to-add src/new.ts",
    "git add 'src\\x.ts'",
    "git stage src/x.ts",
    "git commit src/x.ts -m 'x'",
    "git commit -m 'x' -- src/x.ts",
    "git commit -i src/x.ts -m 'x'",
    "git commit -m 'x' ':/src/x.ts'",
    "git commit --allow-empty -m 'x'",
    "git commit --author='A <a@example.com>' -m 'x'",
    "git commit --amend -m 'x'",
    "git commit -m 'Record exit codes only where the result decides something'",
    HEREDOC_COMMIT_MENTIONING_RULES,
    SUBSTITUTION_COMMIT_MENTIONING_RULES,
    'git commit -m "fix"',
    'git commit -m "fix sed -i usage"',
    'git commit -m"add a test"',
    "git commit --amend --no-edit",
    "git log --grep=Co-Authored-By",
    "git push origin main",
    "git push -u origin chore/x",
    "git push origin HEAD:refs/heads/x",
    "sed -n 's/i/x/p' f",
    "sed -e 's/i/x/' f",
    "sed -n 1p CLAUDE.md",
    "npx vitest run > /c/Temp/out.txt 2>&1; echo \"exit=$?\"",
    "git diff --no-index -- /dev/null src/new.ts >> /c/Temp/new.diff",
  ];

  for (const command of cases) {
    it(`passes: ${JSON.stringify(command)}`, () => {
      const r = run(command, repo);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }
});

describe("bash-guard: commits must reach .githooks/pre-commit", () => {
  let hooked: string;
  let unhooked: string;
  let noHookFile: string;
  let notExecutable: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
    unhooked = makeRepo();
    noHookFile = makeRepo(".githooks", false);
    notExecutable = makeRepo(".githooks");
    fs.chmodSync(path.join(notExecutable, ".githooks", "pre-commit"), 0o644);
  });
  afterAll(() => {
    for (const d of [hooked, unhooked, noHookFile, notExecutable]) fs.rmSync(d, { recursive: true, force: true });
  });

  const blocked: Array<[string, string]> = [
    ['git commit --no-verify -m "x"', "--no-verify"],
    ['git commit --no-veri -m "x"', "--no-verify"],
    ['git commit -n -m "x"', "--no-verify"],
    ['git commit -nm "x"', "--no-verify"],
    ['git --attr-source HEAD commit -n -m "x"', "--no-verify"],
    ['git -c core.hooksPath=/tmp commit -m "x"', "core.hooksPath"],
    ['git -c core.hookspath=/tmp commit -m "x"', "core.hooksPath"],
    ['git -c core.hooksPath commit -m "x"', "core.hooksPath"],
    ["git --config-env=core.hooksPath=HP commit -m x", "core.hooksPath"],
    ["git --config-env core.hooksPath=HP commit -m x", "core.hooksPath"],
    ['git --git-dir .git commit -m "x"', "--git-dir"],
    ['git --git-dir=.git commit -m "x"', "--git-dir"],
    ['git --work-tree . commit -m "x"', "--git-dir"],
    ['GIT_DIR=.git git commit -m "x"', "GIT_DIR"],
    ['GIT_WORK_TREE=. git commit -m "x"', "GIT_DIR"],
    ['env GIT_DIR=.git git commit -m "x"', "GIT_DIR"],
    ['GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/x git commit -m "x"', "GIT_CONFIG_"],
    ['GIT_CONFIG_PARAMETERS="core.hooksPath=/x" git status', "GIT_CONFIG_"],
  ];
  for (const [command, reason] of blocked) {
    it(`blocks in a repository with the hooks path set: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(reason);
    });
  }

  it("blocks a commit where core.hooksPath is unset", () => {
    const r = run('git commit -m "x"', unhooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("git config core.hooksPath .githooks");
  });

  it("blocks a commit through git -C <dir> as -C, before core.hooksPath is read", () => {
    const r = run(`git -C ${slash(unhooked)} commit -m "x"`, hooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("git -C <dir> is blocked");
  });

  it("passes a commit where core.hooksPath is .githooks", () => {
    const r = run('git commit -m "x"', hooked);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("blocks a commit where core.hooksPath is .githooks but .githooks/pre-commit is missing", () => {
    const r = run('git commit -m "x"', noHookFile);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(".githooks/pre-commit is missing");
  });

  // Windows has no execute bit, so the guard skips this check there.
  it.skipIf(process.platform === "win32")("blocks a commit where .githooks/pre-commit is not executable", () => {
    const r = run('git commit -m "x"', notExecutable);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("not executable");
  });

  const passed = [
    'git commit -mnote',
    "git commit -uno -m x",
    "git commit -S -m x",
    "git commit -Sabc123 -m x",
  ];
  for (const command of passed) {
    it(`passes (no -n inside an attached value): ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }

  it("still sees -n after a bare -u or -S", () => {
    for (const command of ["git commit -u -n -m x", "git commit -S -n -m x"]) {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("--no-verify");
    }
  });
});

describe("bash-guard: unreadable input fails closed", () => {
  it("blocks when stdin is not JSON", () => {
    const r = runRaw("not json");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not read its input");
  });

  it("blocks when tool_input.command is missing", () => {
    const r = run(undefined);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not read its input");
  });
});

// Like run, with the guard's environment replaced.
function runWithEnv(command: string, cwd: string, env: NodeJS.ProcessEnv) {
  const input = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    cwd,
    tool_input: { command },
  });
  const r = spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8", env });
  return { status: r.status, stderr: r.stderr };
}

describe("bash-guard: the git it runs never comes from the hook cwd, and a -C commit is blocked", () => {
  let repo: string;
  let marker: string;
  beforeAll(() => {
    repo = makeRepo(".githooks");
    marker = path.join(repo, "PLANTED-GIT-RAN");
  });
  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  // Windows looks for git.com / git.exe in the child's cwd before PATH unless
  // NoDefaultCurrentDirectoryInExePath is set. The planted git.exe is a copy
  // of node, so "git config ..." and "git rev-parse ..." run the scripts named
  // config and rev-parse in that directory, which leave a marker and give the
  // answers that would let the commit through.
  it.skipIf(process.platform !== "win32")("ignores a git.exe planted in the repository (Windows)", () => {
    fs.copyFileSync(process.execPath, path.join(repo, "git.exe"));
    const leave = `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");`;
    fs.writeFileSync(path.join(repo, "config"), `${leave} process.stdout.write(".githooks\\n");`);
    fs.writeFileSync(path.join(repo, "rev-parse"), `${leave} process.stdout.write(${JSON.stringify(repo + "\n")});`);
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/^NoDefaultCurrentDirectoryInExePath$/i.test(k)) env[k] = v;
    }
    const r = runWithEnv('git commit -m "x"', repo, env);
    expect(fs.existsSync(marker)).toBe(false);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  // Elsewhere the same happens through a relative PATH entry such as ".".
  it.skipIf(process.platform === "win32")("ignores a relative PATH entry that points at the repository", () => {
    const planted = path.join(repo, "git");
    fs.writeFileSync(planted, `#!/bin/sh\ntouch '${marker}'\necho .githooks\n`);
    fs.chmodSync(planted, 0o755);
    const env = { ...process.env, PATH: "." + path.delimiter + (process.env.PATH ?? "") };
    const r = runWithEnv('git commit -m "x"', repo, env);
    expect(fs.existsSync(marker)).toBe(false);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("blocks a commit through git -C <local repository> from another cwd", () => {
    const r = run(`git -C ${slash(repo)} commit -m "x"`, os.tmpdir());
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("git -C <dir> is blocked");
  });
});

describe("bash-guard: UNC and device paths are blocked before they are opened", () => {
  let hooked: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
    fs.writeFileSync(path.join(hooked, "with.txt"), "Fix\n\nCo-Authored-By: A <a@example.com>\n");
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
  });

  // In the source, '\\' is one backslash in the command.
  const messageFiles = [
    "git commit -F //host.invalid/share/msg.txt",
    "git commit --file=//host.invalid/share/msg.txt",
    "git commit --file //host.invalid/share/msg.txt",
    "git commit -F//host.invalid/share/msg.txt",
    "git commit -F '\\\\host.invalid\\share\\msg.txt'",
    "git commit -F '\\/host.invalid/share/msg.txt'",
    "git commit -F '/\\host.invalid\\share\\msg.txt'",
    "git commit -F '\\\\.\\pipe\\msg'",
    "git commit -F '//?/C:/msg.txt'",
    "git commit -F '\\??\\C:\\msg.txt'",
  ];
  for (const command of messageFiles) {
    it(`blocks a -F value that is a UNC or device path: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("-F / --file names a UNC or device path");
    });
  }

  // A spelling that reaches a real local file holding the trailer: had the
  // guard read it, the answer would be the Co-Authored-By block.
  it("decides on the path without reading the file", () => {
    const abs = slash(path.join(hooked, "with.txt"));
    const spelled = process.platform === "win32" ? `//?/${abs}` : `/${abs}`;
    const r = run(`git commit -F ${spelled}`, hooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("-F / --file names a UNC or device path");
    expect(r.stderr).not.toContain("Co-Authored-By");
  });

  // Off Windows path.resolve turns a //host cwd into /host, so this is a
  // Windows case.
  it.skipIf(process.platform !== "win32")("blocks a relative -F under a UNC hook cwd (Windows)", () => {
    const r = run(`git -C ${slash(hooked)} commit -F msg.txt`, "//host.invalid/share");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("-F / --file names a UNC or device path");
  });

  const repoDirs = [
    'git -C //host.invalid/share commit -m "x"',
    "git -C '\\\\host.invalid\\share' commit -m x",
    "git -C '\\\\?\\UNC\\host.invalid\\share' commit -m x",
  ];
  for (const command of repoDirs) {
    it(`blocks a commit whose git -C directory is a UNC or device path: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("repository directory");
    });
  }

  it.skipIf(process.platform !== "win32")("blocks a commit whose hook cwd is a UNC path (Windows)", () => {
    const r = run('git commit -m "x"', "//host.invalid/share");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("repository directory");
  });

  it("blocks git add of a named file under a UNC -C as -C (git add runs no git)", () => {
    const r = run("git -C //host.invalid/share add src/x.ts", hooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("git -C <dir> is blocked");
  });
});

describe("bash-guard: backslashes inside double quotes follow bash", () => {
  let hooked: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
    fs.writeFileSync(path.join(hooked, "with.txt"), "Fix\n\nCo-Authored-By: A <a@example.com>\n");
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
  });

  // String.raw: each command is exactly what bash reads. Inside double quotes
  // bash keeps a backslash unless it precedes $ ` " \ or a newline, so each of
  // these hands git a value that starts with \\.
  const messageFiles = [
    String.raw`git commit -F "\\\host.invalid\share\m.txt"`,
    String.raw`git commit -F "\\\\host.invalid\\share\\m.txt"`,
    String.raw`git commit --file="\\\host.invalid\share\m.txt"`,
    String.raw`git commit -F "\\\?\C:\m.txt"`,
  ];
  for (const command of messageFiles) {
    it(`blocks a double-quoted UNC -F value: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("-F / --file names a UNC or device path");
    });
  }

  it("blocks a double-quoted UNC git -C directory", () => {
    const r = run(String.raw`git -C "\\\host.invalid\share" commit -m x`, hooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("repository directory");
  });

  // A Windows path in double quotes keeps its backslashes, so the guard reads
  // the file git will read and sees its trailer.
  it.skipIf(process.platform !== "win32")("reads a double-quoted Windows -F path as written (Windows)", () => {
    const r = run(`git commit -F "${path.join(hooked, "with.txt")}"`, hooked);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Co-Authored-By");
  });

  const passed = [
    String.raw`git commit -m "say \"hi\" and cost \$5"`,
    String.raw`git commit -m "a\tb and c\\d"`,
    String.raw`git add "src\x.ts"`,
  ];
  for (const command of passed) {
    it(`still passes: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }
});

describe("bash-guard: prefixes of --file are read as --file", () => {
  let hooked: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
    fs.writeFileSync(path.join(hooked, "with.txt"), "Fix\n\nCo-Authored-By: A <a@example.com>\n");
    fs.writeFileSync(path.join(hooked, "without.txt"), "Fix the thing\n");
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
  });

  const blockedUnc = [
    "git commit --fil=//host.invalid/share/m.txt",
    "git commit --fil //host.invalid/share/m.txt",
    "git commit --fi=//host.invalid/share/m.txt",
  ];
  for (const command of blockedUnc) {
    it(`blocks a UNC value: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("-F / --file names a UNC or device path");
    });
  }

  for (const command of ["git commit --fil=with.txt", "git commit --fil with.txt"]) {
    it(`blocks a trailer in the file: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Co-Authored-By");
    });
  }

  for (const command of ["git commit --fil=without.txt", "git commit --fil without.txt", "git commit --fixup HEAD"]) {
    it(`passes: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }
});

// The guard's environment with PATH replaced (every spelling of the name
// removed first, since Windows treats Path and PATH as one).
function envWithPath(value: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^path$/i.test(k)) env[k] = v;
  }
  env.PATH = value;
  return env;
}

// The directory of the real git on this machine's PATH.
function realGitDir(): string {
  const names = process.platform === "win32" ? ["git.exe", "git.com"] : ["git"];
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(dir)) continue;
    for (const name of names) {
      if (fs.existsSync(path.join(dir, name))) return dir;
    }
  }
  throw new Error("git not found on PATH");
}

describe("bash-guard: how git is found on PATH", () => {
  const win = process.platform === "win32";
  let hooked: string;
  let work: string;
  let nodeCopy: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
    work = fs.mkdtempSync(path.join(os.tmpdir(), "bash-guard-path-"));
    if (win) {
      nodeCopy = path.join(work, "node-copy.exe");
      fs.copyFileSync(process.execPath, nodeCopy);
    }
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });

  // A directory holding a stand-in git that appends the path it ran as to
  // <dir>/RAN, answers ".githooks" for config and `top` for rev-parse. On
  // Windows each name is a link to a copy of node, which reads "-C <repo>" as
  // its own --conditions option and runs the script named config or
  // rev-parse from its cwd, git's directory, where the guard starts it.
  function fakeGit(name: string, top: string, exeNames: string[] = ["git.exe"]) {
    const dir = path.join(work, name);
    fs.mkdirSync(dir);
    const ran = path.join(dir, "RAN");
    if (win) {
      for (const exe of exeNames) {
        try {
          fs.linkSync(nodeCopy, path.join(dir, exe));
        } catch {
          fs.copyFileSync(nodeCopy, path.join(dir, exe));
        }
      }
      const leave = `require("fs").appendFileSync(${JSON.stringify(ran)}, process.execPath + "\\n");`;
      fs.writeFileSync(path.join(dir, "config"), `${leave} process.stdout.write(".githooks\\n");`);
      fs.writeFileSync(path.join(dir, "rev-parse"), `${leave} process.stdout.write(${JSON.stringify(top + "\n")});`);
    } else {
      const script = [
        "#!/bin/sh",
        `echo "$0" >> '${ran}'`,
        'case "$3" in',
        "  config) echo .githooks ;;",
        `  rev-parse) echo '${top}' ;;`,
        "esac",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "git"), script + "\n");
      fs.chmodSync(path.join(dir, "git"), 0o755);
    }
    return { dir, ran };
  }

  it("blocks a commit, naming the cause, when git is not on PATH", () => {
    const empty = path.join(work, "empty");
    fs.mkdirSync(empty);
    for (const value of [empty, "", "."]) {
      const r = runWithEnv('git commit -m "x"', hooked, envWithPath(value));
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("git was not found on PATH");
    }
  });

  it.skipIf(!win)("uses a PATH entry wrapped in double quotes (Windows)", () => {
    const r = runWithEnv('git commit -m "x"', hooked, envWithPath(`"${realGitDir()}"`));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  // The stand-in sits behind a UNC or device spelling that reaches the same
  // local directory (\\?\C:\... on Windows, //tmp/... elsewhere); the real git
  // comes after it.
  it("skips a UNC or device PATH entry", () => {
    const fake = fakeGit("behind-unc", hooked);
    const spelled = win ? `\\\\?\\${fake.dir}` : `/${fake.dir}`;
    const r = runWithEnv('git commit -m "x"', hooked, envWithPath(spelled + path.delimiter + realGitDir()));
    expect(fs.existsSync(fake.ran)).toBe(false);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("blocks a commit whose repository top, as git reports it, is a UNC path", () => {
    const fake = fakeGit("unc-top", "//host.invalid/share");
    const r = runWithEnv('git commit -m "x"', hooked, envWithPath(fake.dir));
    expect(fs.readFileSync(fake.ran, "utf8")).not.toBe("");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("repository directory");
  });

  it.skipIf(!win)("picks git.com over git.exe in the same directory (Windows)", () => {
    const fake = fakeGit("com-and-exe", hooked, ["git.com", "git.exe"]);
    const r = runWithEnv('git commit -m "x"', hooked, envWithPath(fake.dir));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const ran = fs.readFileSync(fake.ran, "utf8").trim().split("\n");
    expect(ran.length).toBeGreaterThan(0);
    for (const line of ran) expect(path.basename(line.trim())).toBe("git.com");
  });
});

describe("bash-guard: git -C in global-option position is blocked", () => {
  let hooked: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
  });

  // In the source, '\\' is one backslash in the command.
  const blocked = [
    // Separate and attached value.
    "git -C . status",
    "git -C /c/dev/noor log --oneline",
    "git -C. status",
    "git -C/c/dev/noor status",
    "git -C C:/dev/noor diff",
    "git -C 'C:\\dev\\noor' status",
    // No subcommand at all.
    "git -C .",
    // After other global options.
    "git --no-pager -C . log",
    "git -c core.autocrlf=false -C . status",
    "git --git-dir=.git -C . status",
    "git -p -C . log",
    "git -C . -C sub status",
    // Quoted, and paths with spaces.
    'git -C "C:/Program Files/repo" status',
    "git -C 'dir with space' status",
    'git -C"dir with space" status',
    'git "-C" . status',
    "git '-C' . status",
    // Inside compound commands.
    "echo x && git -C . status",
    "git status; git -C . diff",
    "git status || git -C . log",
    "git log | git -C . status",
    "(git -C . status)",
    'bash -c "git -C . status"',
    'echo "$(git -C . rev-parse HEAD)"',
    "echo $(git -C . rev-parse HEAD)",
    // Wrappers and other spellings of git.
    "env git -C . status",
    "GIT_PAGER=cat git -C . log",
    "/usr/bin/git -C . status",
    "git.exe -C . status",
    "'C:/Program Files/Git/cmd/git.exe' -C . status",
    // Subcommands with rules of their own, when those rules pass.
    "git -C . push origin main",
    "git -C . add src/x.ts",
    "git -C . stage src/x.ts",
    "git -C . commit -m x",
    "git -C . fetch",
  ];
  for (const command of blocked) {
    it(`blocks: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("git -C <dir> is blocked");
      expect(r.stderr).toContain("from the current directory");
    });
  }

  // A rule that reads the command alone still names its own cause.
  const otherRuleFirst: Array<[string, string]> = [
    ["git -C . push --force", "force push"],
    ["git -C . add -A", "whole-tree staging"],
    ["git -C . commit -a -m x", "commit -a"],
    ["git -C . commit --no-verify -m x", "--no-verify"],
    ["git -C . -c core.hooksPath=/x status", "core.hooksPath"],
    ["git --git-dir=.git -C . commit -m x", "--git-dir"],
  ];
  for (const [command, reason] of otherRuleFirst) {
    it(`names the other rule first: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(reason);
    });
  }

  const passed = [
    // -C of other programs.
    "make -C build",
    "tar -C /tmp -xf a.tar",
    "grep -C 3 foo src/x.ts",
    "rg -C 2 foo",
    "echo git -C . status",
    // -C after the git subcommand is that subcommand's option.
    "git log -C",
    "git log -C -M --stat",
    "git diff -C HEAD~1",
    "git blame -C src/x.ts",
    "git grep -C 3 foo",
    "git commit -C HEAD",
    "git log --oneline -- -C",
    // Lowercase -c is another option.
    "git -c core.autocrlf=false status",
    // No -C at all.
    "git status",
    "git --no-pager log",
  ];
  for (const command of passed) {
    it(`passes: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }

  // A stand-in git on PATH leaves a marker whenever the guard runs it. The
  // commit without -C proves the stand-in runs; the one with -C must not.
  it("blocks a -C commit before the guard runs any git", () => {
    const win = process.platform === "win32";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bash-guard-dashc-"));
    const marker = path.join(dir, "RAN");
    try {
      if (win) {
        fs.copyFileSync(process.execPath, path.join(dir, "git.exe"));
        const leave = `require("fs").appendFileSync(${JSON.stringify(marker)}, "ran\\n");`;
        fs.writeFileSync(path.join(dir, "config"), `${leave} process.stdout.write(".githooks\\n");`);
        fs.writeFileSync(path.join(dir, "rev-parse"), `${leave} process.stdout.write(${JSON.stringify(hooked + "\n")});`);
      } else {
        const script = [
          "#!/bin/sh",
          `echo ran >> '${marker}'`,
          'case "$3" in',
          "  config) echo .githooks ;;",
          `  rev-parse) echo '${hooked}' ;;`,
          "esac",
        ].join("\n");
        fs.writeFileSync(path.join(dir, "git"), script + "\n");
        fs.chmodSync(path.join(dir, "git"), 0o755);
      }
      const env = envWithPath(dir);

      const control = runWithEnv('git commit -m "x"', hooked, env);
      expect(control.status).toBe(0);
      expect(fs.existsSync(marker)).toBe(true);
      fs.rmSync(marker);

      const r = runWithEnv(`git -C ${slash(hooked)} commit -m "x"`, os.tmpdir(), env);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("git -C <dir> is blocked");
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bash-guard: git global options before the subcommand", () => {
  let hooked: string;
  beforeAll(() => {
    hooked = makeRepo(".githooks");
  });
  afterAll(() => {
    fs.rmSync(hooked, { recursive: true, force: true });
  });

  // --shallow-file takes a separate value, which is skipped, so the rules of
  // the real subcommand still answer.
  const ruleAfterValue: Array<[string, string]> = [
    ["git --shallow-file x push --force", "force push"],
    ["git --shallow-file x -C . status", "git -C <dir> is blocked"],
    ["git --shallow-file x commit -a -m y", "commit -a"],
    ["git --shallow-file x add -A", "whole-tree staging"],
    ["git --namespace ns push --force", "force push"],
    // Without "=", --exec-path makes git print the path and exit; the guard
    // still reads the next word as the subcommand, which can only over-block.
    ["git --exec-path push --force", "force push"],
  ];
  for (const [command, reason] of ruleAfterValue) {
    it(`blocks with the subcommand's own rule: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(reason);
    });
  }

  const unknown = [
    "git --frobnicate x push --force",
    "git --frobnicate status",
    "git --super-prefix sub/ status",
    "git --no-pag log",
    "git -x status",
    "git -pP log",
    "git -ccore.autocrlf=false status",
    "git -- status",
    "git --no-pager --frobnicate x commit -m y",
  ];
  for (const command of unknown) {
    it(`blocks an option the guard does not know: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("global option the guard does not know");
    });
  }

  const passed = [
    "git --version",
    "git -v",
    "git --help",
    "git -h",
    "git --no-pager log",
    "git -P log",
    "git -p log",
    "git --paginate log",
    "git --git-dir=.git status",
    "git --work-tree=. status",
    "git --exec-path",
    "git --exec-path=/x status",
    "git --html-path",
    "git --man-path",
    "git --info-path",
    "git --list-cmds=main",
    "git --shallow-file x status",
    "git --shallow-file x push origin main",
    "git --attr-source HEAD status",
    "git --attr-source=HEAD status",
    "git --namespace ns log",
    "git --bare status",
    "git --no-replace-objects log",
    "git --no-lazy-fetch status",
    "git --no-optional-locks status",
    "git --no-advice status",
    "git --literal-pathspecs status",
    "git --glob-pathspecs status",
    "git --noglob-pathspecs status",
    "git --icase-pathspecs status",
    "git -c core.autocrlf=false --no-pager log",
  ];
  for (const command of passed) {
    it(`passes: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }

  // git turns -v / --version into "git version" and -h / --help into
  // "git help", and every word after it is an argument of that subcommand, so
  // git runs neither push nor -C here.
  const versionOrHelp = [
    "git --version --build-options",
    "git -v --build-options",
    "git --help -a",
    "git --help -g",
    "git -h -a",
    "git --no-pager --version --build-options",
    "git --version push --force",
    "git --help push --force",
    "git --help commit -a",
    "git --version --frobnicate x push --force",
    "git --version -C . status",
  ];
  for (const command of versionOrHelp) {
    it(`passes words after version or help: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });
  }

  // Options before -v / --version / -h / --help are still read as global ones.
  const beforeVersionOrHelp: Array<[string, string]> = [
    ["git -C . --version", "git -C <dir> is blocked"],
    ["git -C . --help push", "git -C <dir> is blocked"],
    ["git --frobnicate --version", "global option the guard does not know"],
    ["git -c core.hooksPath=/x --help", "core.hooksPath"],
  ];
  for (const [command, reason] of beforeVersionOrHelp) {
    it(`blocks an option before version or help: ${JSON.stringify(command)}`, () => {
      const r = run(command, hooked);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(reason);
    });
  }
});
