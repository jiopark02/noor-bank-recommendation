import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";

/**
 * The bottom tab bar, rendered to markup for a given current path. There is
 * no DOM here, so this shows what is drawn, not what a tap does.
 *
 * Mutations and the tests each one turns red:
 *   two tabs swapped, a tab's path changed, or the settings tab back  -> N1
 *   a tab active on any path that merely starts with its letters, or
 *     active only on its exact path                                  -> N2
 *   a tab active under /settings (a settings tab, or a default tab
 *     when no path matches)                                          -> N3
 */

const nav = vi.hoisted(() => ({ pathname: "/dashboard" as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

import { BottomNav } from "@/components/layout/BottomNav";

function render(pathname: string | null): string {
  nav.pathname = pathname;
  return renderToStaticMarkup(createElement(BottomNav));
}

/** Every link in the markup as [href, visible text, current]. */
function links(html: string): Array<[string, string, boolean]> {
  const out: Array<[string, string, boolean]> = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attrs = m[1];
    const href = /\bhref="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const text = m[2].replace(/<[^>]*>/g, "").trim();
    out.push([href, text, /\baria-current="page"/.test(attrs)]);
  }
  return out;
}

describe("bottom tabs", () => {
  it("N1 four tabs in order: Dashboard, AI, Money, Plan", () => {
    expect(links(render("/dashboard")).map(([href, text]) => [href, text])).toEqual([
      ["/dashboard", "Dashboard"],
      ["/chat", "AI"],
      ["/money", "Money"],
      ["/plan", "Plan"],
    ]);
  });

  it.each([
    ["/dashboard", "/dashboard"],
    ["/chat", "/chat"],
    ["/money", "/money"],
    ["/plan", "/plan"],
    ["/plan/x", "/plan"],
  ])("N2 on %s exactly one tab is current: %s", (pathname, expected) => {
    const current = links(render(pathname)).filter(([, , isCurrent]) => isCurrent);
    expect(current.map(([href]) => href)).toEqual([expected]);
  });

  it.each(["/planning", "/moneyx", "/"])("N2 on %s no tab is current", (pathname) => {
    expect(links(render(pathname)).filter(([, , isCurrent]) => isCurrent)).toEqual([]);
  });

  it.each(["/settings", "/settings/household", "/settings/household/accept"])(
    "N3 on %s no tab is current",
    (pathname) => {
      const all = links(render(pathname));
      expect(all).toHaveLength(4);
      expect(all.filter(([, , isCurrent]) => isCurrent)).toEqual([]);
    }
  );
});
