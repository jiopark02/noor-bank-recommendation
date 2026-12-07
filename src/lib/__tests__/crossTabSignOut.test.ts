import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { protectedPrefixesFromMiddleware } from "./protectedPrefixSource";
import { stripComments } from "./sourceProbe";
import { isProtectedPathname } from "../crossTabSignOut";

/**
 * crossTabSignOut.ts, executed: when a SIGNED_OUT event makes a tab leave a
 * signed-in page for /login, and how the tab that runs the sign-out itself is
 * kept out of that.
 *
 * The suite has no DOM, so the module's DOM effects are injected and
 * recorded. Module-scope state (the in-flight mark, the redirected flag) is
 * reset by loading a fresh copy of the module for each test.
 */

type Module = typeof import("../crossTabSignOut");
let mod: Module;

beforeEach(async () => {
  vi.resetModules();
  mod = await import("../crossTabSignOut");
});

const PROTECTED = ["/dashboard", "/money", "/settings", "/chat", "/admin", "/plan"];
const UNPROTECTED = ["/", "/login", "/welcome", "/survey", "/forgot-password", "/demo", "/planning", "/settingsx"];
const OTHER_EVENTS = ["INITIAL_SESSION", "SIGNED_IN", "TOKEN_REFRESHED", "USER_UPDATED", "PASSWORD_RECOVERY"];

function recorder(pathname: string) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      pathname,
      hide: () => {
        calls.push("hide");
      },
      replace: (url: string) => {
        calls.push(`replace:${url}`);
      },
    },
  };
}

describe("decideSignedOutAction", () => {
  it.each(PROTECTED.flatMap((p) => [p, `${p}/nested`]))(
    "T1 SIGNED_OUT on %s leaves for /login",
    (pathname) => {
      expect(
        mod.decideSignedOutAction({ event: "SIGNED_OUT", pathname, ownSignOut: false })
      ).toBe("redirect-login");
    }
  );

  it.each(OTHER_EVENTS)("T2 %s on a protected page does nothing", (event) => {
    expect(
      mod.decideSignedOutAction({ event, pathname: "/dashboard", ownSignOut: false })
    ).toBe("none");
  });

  it.each(UNPROTECTED)("T3 SIGNED_OUT on %s does nothing", (pathname) => {
    expect(
      mod.decideSignedOutAction({ event: "SIGNED_OUT", pathname, ownSignOut: false })
    ).toBe("none");
  });

  it("T4 SIGNED_OUT while this tab is signing out does nothing, even on a protected page", () => {
    expect(
      mod.decideSignedOutAction({ event: "SIGNED_OUT", pathname: "/settings", ownSignOut: true })
    ).toBe("none");
  });
});

describe("the protected list is the middleware's list", () => {
  it("T5 names the same prefixes as PROTECTED_PREFIXES in middleware.ts", () => {
    expect([...mod.SIGNED_OUT_REDIRECT_PREFIXES].sort()).toEqual(
      [...protectedPrefixesFromMiddleware()].sort()
    );
  });
});

describe("withOwnSignOut", () => {
  it("T6 marks the tab only while the sign-out runs, after success and after a throw", async () => {
    expect(mod.isOwnSignOutInFlight()).toBe(false);

    let seenInside = false;
    await mod.withOwnSignOut(async () => {
      seenInside = mod.isOwnSignOutInFlight();
    });
    expect(seenInside).toBe(true);
    expect(mod.isOwnSignOutInFlight()).toBe(false);

    await expect(
      mod.withOwnSignOut(async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(mod.isOwnSignOutInFlight()).toBe(false);

    // A SIGNED_OUT delivered inside the call does not navigate; one after it does.
    const inside = recorder("/settings");
    await mod.withOwnSignOut(async () => {
      expect(mod.runSignedOutNavigation("SIGNED_OUT", inside.deps)).toBe(false);
    });
    expect(inside.calls).toEqual([]);
    const after = recorder("/settings");
    expect(mod.runSignedOutNavigation("SIGNED_OUT", after.deps)).toBe(true);
  });
});

describe("runSignedOutNavigation and handlePageShow", () => {
  it("T9 hides the content before replacing the document, and re-leaves only a restored document that left", () => {
    // A restored document that never left stays.
    const before = recorder("/dashboard");
    expect(mod.handlePageShow(true, before.deps)).toBe(false);
    expect(before.calls).toEqual([]);

    const nav = recorder("/dashboard");
    expect(mod.runSignedOutNavigation("SIGNED_OUT", nav.deps)).toBe(true);
    expect(nav.calls).toEqual(["hide", "replace:/login"]);

    // An ordinary page show is not a restore.
    const fresh = recorder("/dashboard");
    expect(mod.handlePageShow(false, fresh.deps)).toBe(false);
    expect(fresh.calls).toEqual([]);

    const restored = recorder("/dashboard");
    expect(mod.handlePageShow(true, restored.deps)).toBe(true);
    expect(restored.calls).toEqual(["replace:/login"]);
  });

  it("T9 still replaces the document when hiding throws", () => {
    const calls: string[] = [];
    expect(() =>
      mod.runSignedOutNavigation("SIGNED_OUT", {
        pathname: "/money",
        hide: () => {
          throw new Error("hide failed");
        },
        replace: (url) => {
          calls.push(url);
        },
      })
    ).toThrow("hide failed");
    expect(calls).toEqual(["/login"]);
  });

  it("T9 does nothing off the protected pages or on other events", () => {
    const off = recorder("/login");
    expect(mod.runSignedOutNavigation("SIGNED_OUT", off.deps)).toBe(false);
    const other = recorder("/dashboard");
    expect(mod.runSignedOutNavigation("SIGNED_IN", other.deps)).toBe(false);
    expect(off.calls).toEqual([]);
    expect(other.calls).toEqual([]);
  });
});

/**
 * Source probe: every sign-out started where SIGNED_OUT would send the tab to
 * /login goes through withOwnSignOut. Comment-free text with whitespace
 * folded; it reads the text only and cannot show that the wrapped call runs
 * at runtime.
 *
 * A sign-out call is `runSignOut(` or `.auth.signOut(`. A `.auth.signOut(`
 * inside the arguments of a `runSignOut(` call is the dependency that call is
 * given, so it belongs to that call. Not scanned: test code, route handlers
 * under app/api and the middleware, which never run in a browser tab and so
 * cannot be told apart from another tab's event there. The definition of
 * runSignOut is not a call; it is taken out before the search.
 */
describe("sign-out call sites", () => {
  const SRC = fileURLToPath(new URL("../../", import.meta.url));
  const SIGN_OUT_CALLS = ["runSignOut(", ".auth.signOut("];

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    readdirSync(dir).forEach((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === "__tests__" || name === "node_modules") return;
        out.push(...sourceFiles(full));
      } else if (/\.(ts|tsx)$/.test(name)) {
        out.push(full);
      }
    });
    return out;
  }

  function rel(full: string): string {
    return relative(SRC, full).split(sep).join("/");
  }

  function runsInBrowserTab(path: string): boolean {
    return !path.startsWith("app/api/") && path !== "middleware.ts";
  }

  // "app/survey/page.tsx" -> "/survey"; null for a file that is not a page.
  function pageRoute(path: string): string | null {
    const m = /^app\/(.*)page\.tsx$/.exec(path);
    if (!m) return null;
    return `/${m[1].replace(/\/$/, "")}`;
  }

  function indexesOf(text: string, needle: string): number[] {
    const out: number[] = [];
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) out.push(i);
    return out;
  }

  /** The index just past the parenthesis that closes the one opening at `open`. */
  function closeParen(text: string, open: string, at: number, path: string): number {
    let depth = 0;
    for (let i = at + open.length - 1; i < text.length; i += 1) {
      if (text[i] === "(") depth += 1;
      if (text[i] === ")") depth -= 1;
      if (depth === 0) return i + 1;
    }
    throw new Error(`${path}: the call at ${at} never closes; re-point this probe.`);
  }

  type Call = { start: number; end: number };

  /** Each sign-out call in order, a `.auth.signOut(` inside a runSignOut call folded into it. */
  function signOutCalls(text: string, path: string): Call[] {
    const outer: Call[] = indexesOf(text, "runSignOut(").map((start) => ({
      start,
      end: closeParen(text, "runSignOut(", start, path),
    }));
    const direct: Call[] = indexesOf(text, ".auth.signOut(")
      .filter((at) => !outer.some((c) => at > c.start && at < c.end))
      .map((start) => ({ start, end: closeParen(text, ".auth.signOut(", start, path) }));
    return outer.concat(direct).sort((a, b) => a.start - b.start);
  }

  const files = sourceFiles(SRC)
    .map((full) => ({ path: rel(full), full }))
    .filter((f) => runsInBrowserTab(f.path))
    .map((f) => ({
      path: f.path,
      text: stripComments(readFileSync(f.full, "utf8"))
        .replace(/\s+/g, " ")
        .split("function runSignOut(")
        .join("function runSignOut_definition("),
    }));
  const callers = files.filter((f) => SIGN_OUT_CALLS.some((needle) => f.text.includes(needle)));

  it("T7(a) the browser files that sign out are the known set, so a new caller must be classified", () => {
    expect(callers.map((f) => f.path).sort()).toEqual([
      "app/forgot-password/page.tsx",
      "app/settings/page.tsx",
      "app/survey/page.tsx",
    ]);
  });

  it("T7(b) outside an unprotected page, withOwnSignOut opens after the previous sign-out call and before each one", () => {
    callers.forEach((f) => {
      const route = pageRoute(f.path);
      if (route !== null && !isProtectedPathname(route)) return;
      const calls = signOutCalls(f.text, f.path);
      expect(calls.length, f.path).toBeGreaterThan(0);
      calls.forEach((call, i) => {
        const from = i === 0 ? 0 : calls[i - 1].end;
        expect(f.text.slice(from, call.start), `${f.path} sign-out call ${i + 1}`).toContain("withOwnSignOut(");
      });
    });
  });

  it("T7(c) the account deletion request runs inside the handler's one withOwnSignOut, before its sign-out", () => {
    const settings = files.filter((f) => f.path === "app/settings/page.tsx")[0].text;
    const from = settings.indexOf("const handleDeleteAccount = async");
    const to = settings.indexOf("const handleExportData = async", from);
    if (from < 0 || to < 0) {
      throw new Error("settings/page.tsx: could not bound handleDeleteAccount; re-point these anchors.");
    }
    const handler = settings.slice(from, to);
    expect(indexesOf(handler, "withOwnSignOut(").length).toBe(1);
    const wrap = handler.indexOf("withOwnSignOut(");
    const request = handler.indexOf("fetch('/api/account/delete'");
    const signOut = handler.indexOf("runSignOut(");
    expect(request).toBeGreaterThan(wrap);
    expect(signOut).toBeGreaterThan(request);
    expect(closeParen(handler, "withOwnSignOut(", wrap, "handleDeleteAccount")).toBeGreaterThan(signOut);
  });
});

/**
 * Source probe: ClientLayout clears storage and then hands the same event to
 * the navigation, and listens for a page restored from the back-forward
 * cache. It cannot show that the subscription fires at runtime.
 */
describe("ClientLayout wiring for the sign-out navigation", () => {
  const LAYOUT = readFileSync(
    fileURLToPath(new URL("../../components/layout/ClientLayout.tsx", import.meta.url)),
    "utf8"
  ).replace(/\s+/g, " ");

  it("T8 clears storage, then runs the navigation, with the live pathname and a whole-document replace", () => {
    expect(LAYOUT).toContain(
      "handleAuthEventForLocalState(event); runSignedOutNavigation(event, { pathname: window.location.pathname, hide: () => setHidden(true), replace: (url) => window.location.replace(url), });"
    );
  });

  it("T8 registers and removes the pageshow listener, and renders nothing once hidden", () => {
    expect(LAYOUT).toContain('window.addEventListener("pageshow", onPageShow);');
    expect(LAYOUT).toContain('window.removeEventListener("pageshow", onPageShow);');
    expect(LAYOUT).toContain("handlePageShow(e.persisted, {");
    expect(LAYOUT).toContain("if (hidden) return null;");
  });

  it("T8 takes both functions from crossTabSignOut", () => {
    expect(LAYOUT).toMatch(
      /import \{[^}]*\bhandlePageShow\b[^}]*\brunSignedOutNavigation\b[^}]*\} from "@\/lib\/crossTabSignOut"/
    );
  });
});
