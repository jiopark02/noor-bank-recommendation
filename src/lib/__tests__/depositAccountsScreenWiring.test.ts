import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./sourceProbe";

/**
 * Source probe: how the deposit account screen reads the session and the
 * comparison, and what it keeps out of the browser bundle. The decisions are
 * executed in depositAccountsClient.test.ts and depositAccountsView.test.ts;
 * a page cannot be executed here (no DOM), so these checks read source text
 * with comments removed. A name passed through a variable is not seen.
 *
 * Mutations and the test each one turns red:
 *   W1  the page reading the session through getSessionSafe, under another
 *       label, without retries, or signing out on anything but the sign-out
 *       decision
 *   W2  the comparison mounted before the session is confirmed (including
 *       before any session read, because a confirmed or delayed state starts
 *       true), mounted more than once, or the tab bar not last in the page's
 *       flow
 *   W3  a request made from the page or the content directly, another
 *       session read, or the loader called more than once in the hook
 *   W4  the request gate check before writing state removed, a timer that
 *       reads again, the retry called anywhere but the failed comparison's
 *       button, or the unconfirmed sign-in's button doing anything but
 *       reloading the page
 *   W5  a screen file writing browser storage or logging, reading a response
 *       body, formatting a figure, drawing a rank, using hover-only text or a
 *       colour literal, or a figure drawn without the amount style
 *   W6  a screen module importing depositAccounts.ts or another server module
 *       or package by value, directly or through another module
 *   W7  the plan screen's link to the comparison drawn under a condition
 *       (inside the sheet's states, say), drawn twice, or pointing elsewhere
 */

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relative: string): string {
  return stripComments(readFileSync(path.join(SRC_DIR, relative), "utf8").replace(/\r\n/g, "\n"));
}

function flat(source: string): string {
  return source.replace(/\s+/g, " ");
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

const PAGE_FILE = "app/plan/deposit-accounts/page.tsx";
const CONTENT_FILE = "app/plan/deposit-accounts/DepositAccountsContent.tsx";
const HOOK_FILE = "hooks/useDepositAccounts.ts";
const CLIENT_FILE = "lib/depositAccountsClient.ts";
const VIEW_FILE = "lib/depositAccountsView.ts";

const PAGE = flat(read(PAGE_FILE));
const CONTENT = flat(read(CONTENT_FILE));
const HOOK = flat(read(HOOK_FILE));
const CLIENT = flat(read(CLIENT_FILE));
const VIEW = flat(read(VIEW_FILE));

describe("the page's session read (W1, W2)", () => {
  it("W1 reads the session the way the plan screen does", () => {
    expect(PAGE).not.toContain("getSessionSafe");
    expect(PAGE).toContain(
      'await retryUntilAnswered( (timeoutMs, attempt) => readSession(timeoutMs, "plan-mount", attempt), shouldRetrySessionRead, PROTECTED_SESSION_RETRY, { sleep: waitMs, isCancelled: () => cancelled } );'
    );
    expect(PAGE).toContain("const action = decideProtectedMount(read);");
    expect(count(PAGE, "clearLocalAuthState()")).toBe(1);
    expect(count(PAGE, 'router.replace("/login")')).toBe(1);
    expect(PAGE).toContain('if (action === "sign-out") { clearLocalAuthState(); router.replace("/login"); return; }');
    expect(PAGE).toContain('if (action === "show-delayed" || read.status !== "session") { setSessionDelayed(true); return; }');
    expect(PAGE).toContain("onClick={() => window.location.reload()}");
    for (const [name, source] of [
      ["content", CONTENT],
      ["hook", HOOK],
      ["client", CLIENT],
      ["view", VIEW],
    ]) {
      expect(source, name).not.toMatch(/getSessionSafe|getSupabaseBearerHeaders|signOut|runSignOut|clearLocalAuthState/);
    }
  });

  it("W2 mounts the comparison once, only after the session is confirmed, with the tab bar last", () => {
    const notConfirmed = PAGE.indexOf("if (!sessionChecked) {");
    const confirmedRender = PAGE.lastIndexOf("return (");
    expect(notConfirmed).toBeGreaterThan(-1);
    // Neither state starts confirmed or delayed: the first render is the spinner.
    expect(PAGE).toContain("const [sessionChecked, setSessionChecked] = useState(false);");
    expect(PAGE).toContain("const [sessionDelayed, setSessionDelayed] = useState(false);");
    expect(PAGE.indexOf("setSessionChecked(true);")).toBeGreaterThan(PAGE.indexOf('if (action === "show-delayed"'));
    expect(confirmedRender).toBeGreaterThan(notConfirmed);
    expect(PAGE.slice(notConfirmed, confirmedRender)).toContain("return (");
    expect(count(PAGE, "<DepositAccountsContent")).toBe(1);
    expect(PAGE.indexOf("<DepositAccountsContent")).toBeGreaterThan(confirmedRender);
    expect(PAGE).toContain("<Header />");
    expect(PAGE).toMatch(/<BottomNav \/> <\/div> \); }\s*$/);
  });
});

describe("the comparison's request (W3, W4)", () => {
  it("W3 the hook's one loader call is the screen's only request", () => {
    expect(count(HOOK, "loadDepositAccounts(")).toBe(1);
    expect(HOOK).toContain(
      'loadDepositAccounts( () => readSession(undefined, "plan-mount"), browserHouseholdHttp, browserTimeZone() );'
    );
    expect(count(CONTENT, "useDepositAccounts()")).toBe(1);
    for (const [name, source] of [
      ["page", PAGE],
      ["content", CONTENT],
      ["hook", HOOK],
      ["client", CLIENT],
      ["view", VIEW],
    ]) {
      expect(source, name).not.toMatch(/\bfetch\(/);
    }
    for (const [name, source] of [
      ["page", PAGE],
      ["content", CONTENT],
    ]) {
      expect(source, name).not.toMatch(/loadDepositAccounts|browserHouseholdHttp|householdCall/);
    }
  });

  it("W4 only the latest read writes state, nothing reads on a timer, and only the button retries", () => {
    const start = HOOK.indexOf("const run = useCallback(");
    const end = HOOK.indexOf("}, [requestGate]);", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const run = HOOK.slice(start, end);
    const begin = run.indexOf("const token = requestGate.begin();");
    const gate = run.indexOf("if (!requestGate.isCurrent(token)) return;");
    expect(begin).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(begin);
    expect(count(run, "setLoad(")).toBe(1);
    expect(run.indexOf("setLoad(")).toBeGreaterThan(gate);
    expect(HOOK).toMatch(/return \(\) => \{ requestGate\.begin\(\); \};/);
    for (const [name, source] of [
      ["page", PAGE],
      ["content", CONTENT],
      ["hook", HOOK],
    ]) {
      expect(source, name).not.toMatch(/setInterval|setTimeout|retryUntilAnswered\([^)]*loadDepositAccounts/);
    }
    expect(count(CONTENT, "onClick={retry}")).toBe(1);
    expect(CONTENT).not.toMatch(/\bretry\(/);
    // Each button sits in its own state's branch: the unconfirmed sign-in
    // reloads the page, and only the failed comparison reads again.
    const reload = "onClick={() => window.location.reload()}";
    expect(count(CONTENT, reload)).toBe(1);
    const unconfirmedAt = CONTENT.indexOf('if (screen.kind === "unconfirmed") {');
    const failedAt = CONTENT.indexOf('if (screen.kind === "failed") {');
    expect(unconfirmedAt).toBeGreaterThan(-1);
    expect(failedAt).toBeGreaterThan(unconfirmedAt);
    expect(CONTENT.slice(unconfirmedAt, failedAt)).toContain(reload);
    expect(CONTENT.slice(unconfirmedAt, failedAt)).not.toContain("onClick={retry}");
    // The comparison's render is the content's last return.
    const failedEnd = CONTENT.lastIndexOf("return (");
    expect(failedEnd).toBeGreaterThan(failedAt);
    expect(CONTENT.slice(failedAt, failedEnd)).not.toContain(reload);
    expect(CONTENT.slice(failedAt, failedEnd)).toContain("onClick={retry}");
  });
});

describe("what the screen files touch and draw (W5)", () => {
  it("W5 no storage, no logging, no figures made here, nothing only on hover", () => {
    for (const [name, source] of [
      ["page", PAGE],
      ["content", CONTENT],
      ["hook", HOOK],
      ["client", CLIENT],
      ["view", VIEW],
    ]) {
      expect(source, name).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
      expect(source, name).not.toMatch(/\bconsole\./);
    }
    for (const [name, source] of [
      ["page", PAGE],
      ["content", CONTENT],
    ]) {
      expect(source, name).not.toMatch(/\.json\(\)/);
      expect(source, name).not.toMatch(/formatCents|toFixed|Intl\.|Cents\s*[-+*/]|Bps/);
      expect(source, name).not.toMatch(/\.rank\b|\branked\b/);
      expect(source, name).not.toMatch(/\bhover:|\btitle=|accent|shadow/);
      expect(source, name).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    }
    // A figure row carries the amount style; a Yes, No or sentence row does not.
    expect(CONTENT).toContain('className={row.figure ? "shrink-0 text-ui-ink ui-amount" : "shrink-0 text-ui-ink"}');
    expect(count(CONTENT, "ui-amount")).toBe(1);
  });
});

describe("the plan screen's link (W7)", () => {
  it("W7 the plan screen draws the link once, beside the sheet, under no condition", () => {
    const plan = flat(read("app/plan/page.tsx"));
    const sheet = flat(read("app/plan/PlanContent.tsx"));
    expect(count(plan, "href={DEPOSIT_ACCOUNTS_HREF}")).toBe(1);
    expect(count(plan, "{DEPOSIT_UI.planLink}")).toBe(1);
    expect(sheet).not.toMatch(/DEPOSIT_ACCOUNTS_HREF|DEPOSIT_UI|deposit-accounts/);
    // In the confirmed screen's return, straight after the sheet and before the tab bar.
    const confirmedRender = plan.lastIndexOf("return (");
    const sheetAt = plan.indexOf("<PlanContent />");
    const linkAt = plan.indexOf("href={DEPOSIT_ACCOUNTS_HREF}");
    const navAt = plan.indexOf("<BottomNav />");
    expect(sheetAt).toBeGreaterThan(confirmedRender);
    expect(linkAt).toBeGreaterThan(sheetAt);
    expect(navAt).toBeGreaterThan(linkAt);
    // Nothing between the sheet and the link opens a condition.
    expect(plan.slice(sheetAt, linkAt)).not.toMatch(/&&|\?|\bif\b/);
    expect(VIEW).toContain('export const DEPOSIT_ACCOUNTS_HREF = "/plan/deposit-accounts";');
    expect(existsSync(path.join(SRC_DIR, PAGE_FILE))).toBe(true);
  });
});

// ---- W6: the screen's browser modules and what they import -----------------------

/** The src file an import names, or null for a package. */
function resolveImport(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.indexOf("@/") === 0) base = path.join(SRC_DIR, spec.slice(2));
  else if (spec.indexOf(".") === 0) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  // A stylesheet or data file: it brings in no module, so the walk stops there.
  if (existsSync(base) && statSync(base).isFile()) return base;
  throw new Error(`could not resolve ${spec} from ${fromFile}`);
}

/** Every import or re-export that can bring in a value; `import type` and `export type` bring none. */
function valueImports(file: string): string[] {
  if (!/\.tsx?$/.test(file)) return [];
  const source = stripComments(readFileSync(file, "utf8"));
  const found: string[] = [];
  const pattern = /\b(import|export)\s+(type\s+)?([^;'"]*?\bfrom\s+)?["']([^"']+)["']/g;
  let m = pattern.exec(source);
  while (m !== null) {
    if (m[2] === undefined) found.push(m[4]);
    m = pattern.exec(source);
  }
  return found;
}

/** Every src file and every package reached by value from `start`. */
function valueClosure(start: string): { files: string[]; packages: string[] } {
  const files: string[] = [];
  const packages: string[] = [];
  const queue = [path.join(SRC_DIR, start)];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const rel = path.relative(SRC_DIR, file).split(path.sep).join("/");
    if (files.indexOf(rel) >= 0) continue;
    files.push(rel);
    for (const spec of valueImports(file)) {
      const target = resolveImport(file, spec);
      if (target === null) {
        if (packages.indexOf(spec) < 0) packages.push(spec);
      } else {
        queue.push(target);
      }
    }
  }
  return { files, packages };
}

const SERVER_MODULES = [
  "lib/depositAccounts.ts",
  "lib/depositAccountsStore.ts",
  "lib/residenceStore.ts",
  "lib/supabase.ts",
  "lib/plaid.ts",
  "lib/plaidEngineAdapter.ts",
  "lib/plaidApiUtils.ts",
  "lib/requestAuthRefusal.ts",
  "lib/apiAuth.ts",
];
const SERVER_PACKAGES = ["next/server", "@sungwon0162/cf-engine", "plaid"];

describe("the screen's browser modules (W6)", () => {
  it.each([PAGE_FILE, CONTENT_FILE, HOOK_FILE, CLIENT_FILE, VIEW_FILE])(
    "W6 %s reaches no server module or package by value",
    (start) => {
      const { files, packages } = valueClosure(start);
      expect(files).toContain(start);
      for (const server of SERVER_MODULES) expect(files, server).not.toContain(server);
      for (const pkg of SERVER_PACKAGES) expect(packages, pkg).not.toContain(pkg);
    }
  );

  it("W6 the walk does find a server module where one is imported", () => {
    const { files, packages } = valueClosure("app/api/finance/deposit-accounts/route.ts");
    expect(files).toContain("lib/depositAccounts.ts");
    expect(packages).toContain("next/server");
    expect(packages).toContain("@sungwon0162/cf-engine");
    // A type-only import brings in nothing.
    expect(valueImports(path.join(SRC_DIR, CLIENT_FILE))).not.toContain("./depositAccounts");
    // The page does reach the screen's own modules.
    const page = valueClosure(PAGE_FILE).files;
    for (const own of [CONTENT_FILE, HOOK_FILE, CLIENT_FILE, VIEW_FILE]) expect(page, own).toContain(own);
  });
});
