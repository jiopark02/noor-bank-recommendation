import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";

/**
 * The header's inner row is as wide as the screen's body. Header and
 * PageLayout are rendered to markup for a given current path; the plan
 * screen's body width is a source check (the page reads the session first).
 *
 * Mutations and the tests each one turns red:
 *   headerColumnWidth always answering the narrow column          -> "plan header"
 *   headerColumnWidth answering the wide column on another screen -> "other screens"
 *   the plan body given a width other than PLAN_COLUMN_WIDTH      -> "plan body"
 */

const nav = vi.hoisted(() => ({ pathname: "/dashboard" as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

import { Header } from "@/components/layout/Header";
import { PageLayout } from "@/components/layout/PageLayout";
import { COLUMN_WIDTH, PLAN_COLUMN_WIDTH } from "@/components/layout/columnWidth";

/** The max-w-* classes of the header's inner row, in the rendered markup. */
function headerRowWidths(html: string): string[] {
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  const row = /<header[^>]*>\s*<div\b[^>]*\bclass="([^"]*)"/.exec(header);
  if (row === null) throw new Error("no inner row in the header");
  return row[1].split(/\s+/).filter((c) => c.startsWith("max-w-"));
}

function mainWidths(html: string): string[] {
  const main = /<main\b[^>]*\bclass="([^"]*)"/.exec(html);
  if (main === null) throw new Error("no main element");
  return main[1].split(/\s+/).filter((c) => c.startsWith("max-w-"));
}

describe("header column width", () => {
  it("plan header: the inner row is the plan column", () => {
    nav.pathname = "/plan";
    expect(headerRowWidths(renderToStaticMarkup(createElement(Header)))).toEqual([PLAN_COLUMN_WIDTH]);
    expect(PLAN_COLUMN_WIDTH).toBe("max-w-6xl");
  });

  it.each(["/dashboard", "/money"])("other screens: %s keeps the header and the body at the narrow column", (pathname) => {
    nav.pathname = pathname;
    const html = renderToStaticMarkup(createElement(PageLayout, null, createElement("p", null, "body")));
    expect(headerRowWidths(html)).toEqual([COLUMN_WIDTH]);
    expect(mainWidths(html)).toEqual([COLUMN_WIDTH]);
    expect(COLUMN_WIDTH).toBe("max-w-2xl");
  });

  it.each(["/plan/x", "/settings", null])("other screens: %s keeps the narrow column", (pathname) => {
    nav.pathname = pathname;
    expect(headerRowWidths(renderToStaticMarkup(createElement(Header)))).toEqual([COLUMN_WIDTH]);
  });

  it("plan body: the plan screen's body is the plan column, named once", () => {
    const page = readFileSync(fileURLToPath(new URL("../../app/plan/page.tsx", import.meta.url)), "utf8");
    expect(page).toContain("<main className={`${PLAN_COLUMN_WIDTH} mx-auto");
    expect(page).not.toMatch(/max-w-(?!sm\b)\w+/);
  });
});
