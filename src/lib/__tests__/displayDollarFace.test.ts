import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import tailwindConfig from "../../../tailwind.config";
import { SRC } from "./sourceProbe";

/**
 * Source probe: a '$' in display text is drawn by the UI face, and nothing
 * else in display text is.
 *
 * Mutations that turn this file red:
 *   - the face's unicode-range widened beyond U+0024              -> "face"
 *   - the face pointed at a file other than the UI face's          -> "face"
 *   - the face dropped from the front of the display stack          -> "stack"
 */

const GLOBALS = path.join(SRC, "app", "globals.css");
const FAMILY = "Noor Display Dollar";

function faces(css: string): string[] {
  return (css.match(/@font-face\s*\{[^}]*\}/g) ?? []).filter((b) => b.includes(`'${FAMILY}'`));
}

describe("the dollar sign in display text", () => {
  it("face: one face, covering U+0024 alone, from the UI face's file", () => {
    const found = faces(readFileSync(GLOBALS, "utf8"));
    expect(found).toHaveLength(1);
    const face = found[0];
    expect(/unicode-range:\s*([^;]+);/.exec(face)?.[1]).toBe("U+0024");
    const url = /src:\s*url\('([^']+)'\)\s*format\('woff2'\)/.exec(face)?.[1];
    expect(url).toBeDefined();
    const layout = readFileSync(path.join(SRC, "app", "layout.tsx"), "utf8");
    const uiFile = /const uiFont = localFont\(\{\s*src: \[\{ path: '([^']+)'/.exec(layout)?.[1];
    expect(uiFile).toBeDefined();
    expect(path.resolve(path.dirname(GLOBALS), url!)).toBe(path.resolve(path.join(SRC, "app"), uiFile!));
    expect(face).toContain("font-display: swap;");
  });

  it("stack: the display family starts with that face, then the display face", () => {
    const display = (tailwindConfig.theme?.extend?.fontFamily as Record<string, string[]>).display;
    expect(display[0]).toBe(`"${FAMILY}"`);
    expect(display[1]).toBe("var(--font-display)");
  });
});
