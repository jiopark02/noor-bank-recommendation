import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./sourceProbe";
import { REAUTH_UI } from "../accountReauthClient";

/**
 * The settings screens follow DESIGN.md: the ui tokens only, no gradient,
 * shadow, colour literal, default palette colour, fixed font stack, small
 * capitals, red text or middle dot, and circles only where a screen draws an
 * avatar, a loading mark or a status dot. A source probe of comment-free
 * text; how the screens look is checked on a deployment.
 *
 * Mutations and the test each one turns red:
 *   a colour literal in a style ({ color: '#EF4444' }, rgba(...))          -> T5
 *   a fixed font stack constant brought back                               -> T5
 *   a shadow class, a gradient, or a 16px-and-up radius class              -> T5
 *   text drawn in the danger colour instead of a dot                       -> T5
 *   another circle beyond the file's limit                                 -> T5
 *   "never", "everything", "all your data", "$" or a figure in the deletion
 *     words; "including" dropped from the first paragraph; the closing
 *     paragraph removed; the export row's old words back on the screen     -> T4
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function flat(source: string): string {
  return stripComments(source).replace(/\s+/g, " ");
}

// One file per line: [name, path, most circles the file may draw].
const SCREENS: Array<[string, string, number]> = [
  ["SharePrompt", "../../app/settings/household/SharePrompt.tsx", 2],
  ["accept", "../../app/settings/household/accept/page.tsx", 1],
  ["household", "../../app/settings/household/page.tsx", 1],
  ["settings", "../../app/settings/page.tsx", 3],
];

describe("T4 the deletion words promise nothing and do not claim to list everything", () => {
  it("no promise, no amount or figure, no claim of all the data", () => {
    const words = [
      REAUTH_UI.deleteTitle,
      ...REAUTH_UI.deleteBody,
      REAUTH_UI.deleteRowDescription,
      REAUTH_UI.deleteConfirm,
    ];
    for (const text of words) {
      expect(text).not.toMatch(/\b(?:safe|safely|guaranteed?|never)\b/i);
      expect(text).not.toMatch(/all your data/i);
      expect(text).not.toMatch(/\beverything\b/i);
      expect(text).not.toMatch(/\$|\d/);
    }
  });

  it("three paragraphs: examples first, the closing sentence last", () => {
    expect(REAUTH_UI.deleteBody).toHaveLength(3);
    expect(REAUTH_UI.deleteBody[0]).toContain("including");
    expect(REAUTH_UI.deleteBody[2]).toBe("This cannot be undone.");
  });

  it("the settings screen carries none of the old words", () => {
    const source = flat(read("../../app/settings/page.tsx"));
    expect(source).not.toMatch(/all your data/i);
    expect(source).not.toMatch(/\beverything\b/i);
    expect(source).not.toContain("(GDPR)");
    expect(source).not.toContain("Noor v1");
  });
});

describe("T5 the settings screens use the design tokens", () => {
  it.each(SCREENS)("%s draws nothing DESIGN.md rules out", (_name, path, circles) => {
    const source = flat(read(path));
    expect(source).not.toMatch(/gradient/);
    expect(source).not.toMatch(/noor-card|rounded-(?:2xl|3xl|xl|lg|md)\b/);
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    expect(source).not.toMatch(/rgba?\(/);
    expect(source).not.toMatch(/\b(?:text|bg|border)-(?:gray|red|green|emerald|amber|blue|purple|indigo|violet|pink)-/);
    expect(source).not.toMatch(/fontFamily|\bFONT\b|\bACCENT/);
    expect(source).not.toMatch(/shadow/i);
    expect(source).not.toMatch(/uppercase|tracking-wide/);
    expect(source).not.toMatch(/text-ui-danger\b/);
    expect(source).not.toMatch(/·/);
    expect((source.match(/rounded-full/g) ?? []).length).toBeLessThanOrEqual(circles);
    expect(source).toMatch(/return \( <div className="[^"]*\bfont-ui\b/);
  });
});
