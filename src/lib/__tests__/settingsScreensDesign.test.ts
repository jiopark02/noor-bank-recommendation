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
 *   a default palette colour under any colour prefix (text, bg, border,
 *     ring, divide, fill, stroke, gradient stops, outline, placeholder...) -> T5
 *   a shadow class, a gradient, or a radius class other than the ui radius
 *     tokens and rounded-full, directional and arbitrary ones included     -> T5
 *   text drawn in the danger colour instead of a dot                       -> T5
 *   another circle beyond the number the file draws now                    -> T5
 *   font-ui dropped from any full-screen root that draws text             -> T5
 *   "never", "everything", "all your data", "$" or a figure in the deletion
 *     words; "including" dropped from the first paragraph; the closing
 *     paragraph removed; the export row's old words back on the screen     -> T4
 *   the deletion dialog's title, paragraphs or button words, or the delete
 *     row's description, written on the screen instead of read from
 *     REAUTH_UI                                                            -> T4
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function flat(source: string): string {
  return stripComments(source).replace(/\s+/g, " ");
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(`could not bound the region between \`${from}\` and \`${to}\`; re-point these anchors.`);
  }
  return source.slice(start, end);
}

/** Every match of a global pattern, without String.prototype.matchAll. */
function allMatches(source: string, pattern: RegExp, group: number): string[] {
  const found: string[] = [];
  const re = new RegExp(pattern.source, "g");
  let m = re.exec(source);
  while (m !== null) {
    found.push(m[group]);
    m = re.exec(source);
  }
  return found;
}

// Tailwind's default palette and every class prefix that takes a colour.
const PALETTE =
  "(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)";
const COLOUR_PREFIX =
  "(?:text|bg|border(?:-[xytrblse])?|ring(?:-offset)?|divide|outline|fill|stroke|from|via|to|placeholder|caret|accent|decoration|shadow)";
const DEFAULT_PALETTE_CLASS = new RegExp(`\\b${COLOUR_PREFIX}-${PALETTE}-\\d`);

// A radius class, any side or corner, any value: the ui radius tokens and
// rounded-full only.
const RADIUS_CLASS = /(?:^|[\s"'`:])(rounded(?:-[^\s"'`]*)?)(?=[\s"'`]|$)/;
const ALLOWED_RADIUS = /^rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?-(?:ui-lg|ui-sm|full)$/;

// The opening tag of a full-screen root. A root that draws only a loading
// mark carries role="status" and no text, so it needs no font.
const FULL_SCREEN_ROOT = /<div className="[^"]*\bmin-h-screen\b[^"]*"[^>]*>/;

// One file per line: [name, path, the number of circles the file draws now].
const SCREENS: Array<[string, string, number]> = [
  ["SharePrompt", "../../app/settings/household/SharePrompt.tsx", 1],
  ["accept", "../../app/settings/household/accept/page.tsx", 1],
  ["household", "../../app/settings/household/page.tsx", 1],
  ["settings", "../../app/settings/page.tsx", 3],
  ["ResidenceStateField", "../../app/settings/ResidenceStateField.tsx", 1],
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

  it("the settings screen reads the deletion words from REAUTH_UI and writes none of them itself", () => {
    const source = flat(read("../../app/settings/page.tsx"));
    const dialog = slice(source, "{activeModal === 'delete' && (", "</Modal>");
    expect(dialog).toContain("{REAUTH_UI.deleteTitle}");
    expect(dialog).toContain("{REAUTH_UI.deleteBody.map((paragraph) => (");
    expect(dialog).toContain("{paragraph}");
    expect(dialog).toContain("{deleteButtonLabel(reauthStage, reauthBusy)}");
    expect(count(source, "REAUTH_UI.deleteBody")).toBe(1);
    expect(count(source, 'label="Delete account" description={REAUTH_UI.deleteRowDescription}')).toBe(1);
    for (const text of [REAUTH_UI.deleteTitle, ...REAUTH_UI.deleteBody, REAUTH_UI.deleteRowDescription]) {
      expect(source).not.toContain(text);
    }
  });
});

describe("T5 the settings screens use the design tokens", () => {
  it.each(SCREENS)("%s draws nothing DESIGN.md rules out", (_name, path, circles) => {
    const source = flat(read(path));
    expect(source).not.toMatch(/gradient/);
    expect(source).not.toMatch(/noor-card/);
    for (const radius of allMatches(source, RADIUS_CLASS, 1)) {
      expect(radius).toMatch(ALLOWED_RADIUS);
    }
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    expect(source).not.toMatch(/rgba?\(/);
    expect(source).not.toMatch(DEFAULT_PALETTE_CLASS);
    expect(source).not.toMatch(/fontFamily|\bFONT\b|\bACCENT/);
    expect(source).not.toMatch(/shadow/i);
    expect(source).not.toMatch(/uppercase|tracking-wide/);
    expect(source).not.toMatch(/text-ui-danger\b/);
    expect(source).not.toMatch(/·/);
    expect((source.match(/rounded-full/g) ?? []).length).toBeLessThanOrEqual(circles);
    expect(source).toMatch(/return \( <div className="[^"]*\bfont-ui\b/);
    const roots = allMatches(source, FULL_SCREEN_ROOT, 0);
    if (path.endsWith("page.tsx")) expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) {
      expect(root).toMatch(/className="[^"]*\bfont-ui\b[^"]*"|role="status"/);
    }
  });
});
