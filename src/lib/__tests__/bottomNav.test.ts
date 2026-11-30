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
 *   the pill shape or the shadow back, the current and other tabs'
 *     colours swapped, a token's value changed, or the column count
 *     written as a fixed number                                      -> N4
 */

const nav = vi.hoisted(() => ({ pathname: "/dashboard" as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

import { BottomNav } from "@/components/layout/BottomNav";
import tailwindConfig from "../../../tailwind.config";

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

describe("tab bar shape", () => {
  /** The opening tag of every link, with whether it is the current tab. */
  function linkTags(html: string): Array<[string, boolean]> {
    return (html.match(/<a\b[^>]*>/g) ?? []).map((tag) => [
      tag,
      /\baria-current="page"/.test(tag),
    ]);
  }

  it("N4 the bar and its tabs use the design tokens: 12px radius, line border, no pill, no shadow", () => {
    const html = render("/money");
    expect(html).not.toContain("rounded-full");
    expect(html).not.toMatch(/shadow/);
    const bar = /<nav\b[^>]*>\s*<div\b([^>]*)>/.exec(html)?.[1] ?? "";
    expect(bar).toMatch(/\brounded-ui-lg\b/);
    expect(bar).toMatch(/\bborder-ui-line\b/);
    expect(bar).not.toMatch(/\bgrid-cols-\d/);
    expect(bar).toContain("grid-template-columns:repeat(4, minmax(0, 1fr))");

    const tags = linkTags(html);
    expect(tags).toHaveLength(4);
    for (const [tag, isCurrent] of tags) {
      expect(tag).toMatch(/\brounded-ui-lg\b/);
      expect(tag).not.toMatch(/style="[^"]*color/);
      if (isCurrent) {
        expect(tag).toMatch(/\btext-ui-ink\b/);
        expect(tag).not.toMatch(/\btext-ui-muted\b/);
      } else {
        expect(tag).toMatch(/\btext-ui-muted\b/);
        expect(tag).not.toMatch(/\btext-ui-ink\b/);
      }
    }
    expect(tags.filter(([, isCurrent]) => isCurrent)).toHaveLength(1);

    const labels = html.match(/<span\b[^>]*>(Dashboard|AI|Money|Plan)<\/span>/g) ?? [];
    expect(labels).toHaveLength(4);
    for (const label of labels) expect(label).toMatch(/\btext-\[11px\]/);
  });

  it("N4 the tokens hold the values the design names", () => {
    const extend = (tailwindConfig.theme?.extend ?? {}) as {
      colors?: { ui?: Record<string, string> };
      borderRadius?: Record<string, string>;
    };
    expect(extend.colors?.ui?.ink).toBe("#000000");
    expect(extend.colors?.ui?.muted).toBe("#555555");
    expect(extend.colors?.ui?.line).toBe("#E6E6E8");
    expect(extend.borderRadius?.["ui-lg"]).toBe("12px");
  });
});
