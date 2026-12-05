import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";

/**
 * The settings entry (the gear at the top right). It appears only on the
 * screens settingsBackTarget.ts lists, and links to settings naming that
 * screen. Header and PageLayout are rendered to markup for a given current
 * path; whether the plan screen draws the header is a source check.
 *
 * Mutations and the tests each one turns red (H1):
 *   the gear drawn on every screen, or on a screen outside the list  -> "no entry"
 *   the gear linking to bare /settings                               -> "names the screen", source scan
 *   the plan screen dropping its header                              -> "plan screen draws the header"
 */

const nav = vi.hoisted(() => ({ pathname: "/dashboard" as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

import { Header } from "@/components/layout/Header";
import { PageLayout } from "@/components/layout/PageLayout";

function settingsLinks(html: string): string[] {
  const out: string[] = [];
  const re = /<a\b([^>]*)>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const href = /\bhref="([^"]*)"/.exec(m[1])?.[1] ?? "";
    if (href.startsWith("/settings")) out.push(m[1]);
  }
  return out;
}

function renderHeader(pathname: string | null): string {
  nav.pathname = pathname;
  return renderToStaticMarkup(createElement(Header));
}

const SRC = fileURLToPath(new URL("../..", import.meta.url));

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

describe("settings entry (H1)", () => {
  it.each(["/dashboard", "/plan"])("names the screen on %s", (pathname) => {
    const found = settingsLinks(renderHeader(pathname));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`href="/settings?from=${pathname}"`);
    expect(found[0]).toContain('aria-label="Settings"');
  });

  it.each(["/money", "/chat", "/settings", "/settings/household", "/plan/x", "/"])(
    "no entry on %s",
    (pathname) => {
      expect(settingsLinks(renderHeader(pathname))).toEqual([]);
    }
  );

  it("the money screen's layout draws no entry and the four tabs", () => {
    nav.pathname = "/money";
    const html = renderToStaticMarkup(
      createElement(PageLayout, null, createElement("p", null, "body"))
    );
    expect(settingsLinks(html)).toEqual([]);
    // The tabs only: the logo in the header also links to the dashboard.
    const tabBar = html.slice(html.indexOf("<nav"));
    expect(tabBar.indexOf("<nav")).toBe(0);
    expect(tabBar.match(/<a\b[^>]*\bhref="\/(dashboard|chat|money|plan)"/g) ?? []).toHaveLength(4);
  });

  it("plan screen draws the header", () => {
    const plan = readFileSync(path.join(SRC, "app", "plan", "page.tsx"), "utf8");
    expect(plan).toContain("<Header />");
  });

  it("no screen or component outside the demo links to bare /settings", () => {
    const files = [
      ...filesUnder(path.join(SRC, "app")).filter(
        (file) => !file.split(path.sep).includes("demo")
      ),
      ...filesUnder(path.join(SRC, "components")),
    ];
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((file) =>
      /href=(?:"\/settings"|\{['"`]\/settings['"`]\})/.test(readFileSync(file, "utf8"))
    );
    expect(offenders).toEqual([]);
  });
});
