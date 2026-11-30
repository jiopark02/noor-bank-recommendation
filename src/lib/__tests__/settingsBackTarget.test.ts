import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  SETTINGS_BACK_FALLBACK,
  SETTINGS_BACK_TARGETS,
  settingsBackTarget,
  settingsEntryHref,
} from "@/lib/settingsBackTarget";

/**
 * Where the settings screen's back button goes, and the link that opens it.
 * The decision is executed here; the page's use of it is a source probe (S2),
 * since the click handler needs a router.
 *
 * Mutations and the tests each one turns red:
 *   settingsBackTarget accepting any value that starts with "/"   -> S1 outside the list
 *   the fallback changed, or a screen dropped from the list       -> S1 from each screen / missing value
 *   settingsEntryHref giving a link for a screen not in the list  -> S1 entry link
 *   the back button calling router.back(), or replacing with the
 *     raw query value                                             -> S2
 */

describe("settingsBackTarget (S1)", () => {
  it("from each screen with a settings entry: back to that screen", () => {
    expect(settingsBackTarget("?from=/dashboard")).toBe("/dashboard");
    expect(settingsBackTarget("?from=/plan")).toBe("/plan");
    expect([...SETTINGS_BACK_TARGETS].sort()).toEqual(["/dashboard", "/plan"]);
  });

  it("a missing or empty value falls back to the dashboard", () => {
    expect(SETTINGS_BACK_FALLBACK).toBe("/dashboard");
    for (const search of ["", "?", "?from=", "?other=/plan", "?back=/plan"]) {
      expect(settingsBackTarget(search), search).toBe(SETTINGS_BACK_FALLBACK);
    }
  });

  it("a value outside the list falls back to the dashboard, including off-site and look-alike paths", () => {
    for (const value of [
      "/money",
      "/chat",
      "/settings",
      "/admin",
      "https://example.com",
      "//example.com",
      "/\\example.com",
      "/plan/../admin",
      "/plan/",
      "/plan?x=1",
      "/Plan",
      " /plan",
      "javascript:alert(1)",
    ]) {
      expect(settingsBackTarget(`?from=${encodeURIComponent(value)}`), value).toBe(
        SETTINGS_BACK_FALLBACK
      );
    }
  });

  it("entry link: each listed screen links to settings with itself as the origin, and the back button returns there", () => {
    for (const screen of SETTINGS_BACK_TARGETS) {
      const href = settingsEntryHref(screen);
      expect(href).toBe(`/settings?from=${screen}`);
      const search = (href ?? "").slice((href ?? "").indexOf("?"));
      expect(settingsBackTarget(search)).toBe(screen);
    }
  });

  it("entry link: every other screen gets none", () => {
    for (const pathname of [
      null,
      "",
      "/",
      "/money",
      "/chat",
      "/settings",
      "/settings/household",
      "/plan/",
      "/plan/x",
      "/dashboard/x",
    ]) {
      expect(settingsEntryHref(pathname), String(pathname)).toBeNull();
    }
  });
});

/**
 * Every opening `<button ...>` tag that carries aria-label="Back". The tag
 * ends at the first `>` outside a `{...}` expression, so an arrow function in
 * an attribute does not end it early.
 */
function backButtonTags(source: string): string[] {
  const tags: string[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf("<button", from);
    if (start === -1) break;
    let depth = 0;
    let end = -1;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) {
        end = i;
        break;
      }
    }
    if (end === -1) throw new Error("unterminated <button tag");
    const tag = source.slice(start, end + 1);
    if (/aria-label="Back"/.test(tag)) tags.push(tag);
    from = end + 1;
  }
  return tags;
}

describe("settings page back button (S2)", () => {
  const PAGE = readFileSync(
    fileURLToPath(new URL("../../app/settings/page.tsx", import.meta.url)),
    "utf8"
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("has exactly one button labelled Back", () => {
    expect(backButtonTags(PAGE)).toHaveLength(1);
  });

  it("replaces the current entry with settingsBackTarget(window.location.search)", () => {
    const [tag] = backButtonTags(PAGE);
    expect(tag).toMatch(
      /onClick=\{\(\) => router\.replace\(settingsBackTarget\(window\.location\.search\)\)\}/
    );
  });

  it("never goes back through history or the referrer", () => {
    expect(PAGE).not.toMatch(/router\.back\(|history\.back\(|document\.referrer/);
  });
});
