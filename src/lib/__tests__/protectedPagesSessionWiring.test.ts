import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source probe: /money, /chat, /plan and /settings read the session the way the dashboard does
 * (sessionFlowWiring.test.ts holds the dashboard), and the dashboard replaces a
 * cached user id that names another user. The decisions are executed in
 * protectedMount.test.ts. A page cannot be executed here (no DOM), so what the
 * screens show is a live check. Order checks compare text position only.
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function flat(source: string): string {
  return source.replace(/\s+/g, " ");
}

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(
      `could not bound the region between \`${from}\` and \`${to}\`; re-point these anchors.`
    );
  }
  return source.slice(start, end);
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

const MONEY = flat(code(read("../../app/money/page.tsx")));
const CHAT = flat(code(read("../../app/chat/page.tsx")));
const CHAT_HOOK = flat(code(read("../../hooks/useChat.ts")));
const CHAT_VIEW = flat(code(read("../../app/chat/ChatView.tsx")));
const DASHBOARD = flat(code(read("../../app/dashboard/page.tsx")));
const PLAN = flat(code(read("../../app/plan/page.tsx")));
const SETTINGS = flat(code(read("../../app/settings/page.tsx")));

describe.each([
  ["money", MONEY, "money-mount", "() => cancelled"],
  ["chat", CHAT, "chat-mount", "() => !isMounted"],
  ["plan", PLAN, "plan-mount", "() => cancelled"],
  ["settings", SETTINGS, "settings-mount", "() => cancelled"],
])("%s mount", (_name, page, label, cancelled) => {
  it("reads through readSession with retries, not getSessionSafe", () => {
    expect(page).not.toContain("getSessionSafe");
    expect(page).toContain(
      `await retryUntilAnswered( (timeoutMs, attempt) => readSession(timeoutMs, "${label}", attempt), shouldRetrySessionRead, PROTECTED_SESSION_RETRY, { sleep: waitMs, isCancelled: ${cancelled} } );`
    );
    expect(page).toContain("const action = decideProtectedMount(read);");
  });

  it("clears local state and leaves only on the sign-out decision", () => {
    expect(count(page, "clearLocalAuthState()")).toBe(1);
    expect(count(page, 'router.replace("/login")')).toBe(1);
    expect(page).toContain(
      'if (action === "sign-out") { clearLocalAuthState(); router.replace("/login"); return; }'
    );
  });

  it("shows the delay screen on unavailable without clearing or leaving", () => {
    const delayed = slice(page, 'if (action === "show-delayed"', "return; }");
    expect(delayed).toContain("setSessionDelayed(true);");
    expect(delayed).not.toContain("clearLocalAuthState");
    expect(delayed).not.toContain("router.");
    expect(page).toContain("if (sessionDelayed) {");
    expect(page).toContain("onClick={() => window.location.reload()}");
  });
});

describe("plan screen", () => {
  it("draws the screen only after the session is confirmed", () => {
    expect(PLAN).toContain("setSessionChecked(true);");
    const confirmed = PLAN.indexOf("setSessionChecked(true);");
    expect(confirmed).toBeGreaterThan(PLAN.indexOf('if (action === "show-delayed"'));
    expect(PLAN.indexOf("if (!sessionChecked) {")).toBeGreaterThan(-1);
    expect(PLAN.lastIndexOf("return (")).toBeGreaterThan(PLAN.indexOf("if (!sessionChecked) {"));
  });

  // Red if: PlanContent is rendered by any return before the confirmed
  // screen's (the delay screen's, or the spinner's inside
  // `if (!sessionChecked) {`), the spinner's early return is removed so the
  // confirmed screen renders before the check, PlanContent is rendered more
  // than once, or the page reads data or storage itself. The confirmed
  // screen's return is the last `return (` in the page.
  it("reads data only through PlanContent, after the session is confirmed, and writes no browser storage", () => {
    expect(PLAN).not.toMatch(/\bfetch\(/);
    expect(PLAN).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
    expect(PLAN).not.toContain("supabase.from(");
    expect(PLAN).not.toContain("getSessionSafe");
    const notConfirmed = PLAN.indexOf("if (!sessionChecked) {");
    const confirmedRender = PLAN.lastIndexOf("return (");
    expect(notConfirmed).toBeGreaterThan(-1);
    expect(confirmedRender).toBeGreaterThan(notConfirmed);
    expect(PLAN.slice(notConfirmed, confirmedRender)).toContain("return (");
    expect(PLAN.slice(0, confirmedRender)).not.toContain("<PlanContent");
    expect(count(PLAN, "<PlanContent")).toBe(1);
    expect(PLAN.indexOf("<PlanContent")).toBeGreaterThan(confirmedRender);
  });

  it("keeps the bottom nav last in its flow", () => {
    expect(PLAN).toMatch(/<BottomNav \/> <\/div> \); }\s*$/);
  });
});

describe("settings screen", () => {
  it("draws only a spinner until the session is confirmed", () => {
    const confirmed = SETTINGS.indexOf("setSessionChecked(true);");
    expect(confirmed).toBeGreaterThan(SETTINGS.indexOf('if (action === "show-delayed"'));
    const gate = SETTINGS.indexOf("if (!sessionChecked) {");
    expect(gate).toBeGreaterThan(-1);
    const main = SETTINGS.indexOf('<div className="min-h-screen bg-white font-ui text-ui-ink"');
    expect(main).toBeGreaterThan(gate);
    expect(SETTINGS.indexOf("{fullName ||")).toBeGreaterThan(gate);
  });

  it("keeps the bottom nav last in its flow", () => {
    expect(SETTINGS).toMatch(/<BottomNav \/> <\/div> \); }\s*$/);
  });
});

describe("chat mount", () => {
  it("no longer reloads itself on a missing session", () => {
    expect(CHAT).not.toContain("noor_auth_stale_reload");
    expect(CHAT).not.toContain("sessionStorage");
  });

  // S9. Red if: the chat page or its hook reads or writes browser storage
  // again (a pending prompt read from localStorage, say). A source probe of
  // comment-free text.
  it("the chat page and its hook touch no browser storage", () => {
    for (const source of [CHAT, CHAT_HOOK]) {
      expect(source).not.toMatch(/localStorage|sessionStorage/);
    }
  });

  // S9, the drawing half. Red if: the chat view reads or writes browser
  // storage.
  it("the chat view touches no browser storage", () => {
    expect(CHAT_VIEW).not.toMatch(/localStorage|sessionStorage/);
  });
});

describe("dashboard identity", () => {
  it("replaces a cached id that names another user, after the session read", () => {
    const sessionAt = DASHBOARD.indexOf("const action = decideDashboardMount(read);");
    const checkAt = DASHBOARD.indexOf(
      'decideLocalIdentity(storedUserId, read.session.user.id) === "replace"'
    );
    expect(sessionAt).toBeGreaterThan(-1);
    expect(checkAt).toBeGreaterThan(sessionAt);
    expect(DASHBOARD).toContain(
      "replaceLocalIdentity(read.session.user.id); setUserId(read.session.user.id);"
    );
  });
});
