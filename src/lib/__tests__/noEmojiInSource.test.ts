import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { codeBySourceFile } from "./sourceProbe";

/**
 * Source probe: no emoji in the code under src/ or in the screen strings
 * file. Comments are left out (codeBySourceFile strips them), so a note to a
 * reader is not a screen character. The copyright sign is the one pictograph
 * the code may write, on the landing page's and the emails' footers.
 *
 * Mutation that turns this file red: an emoji, or an emoji presentation
 * selector, written into any string or markup under src/ or messages/en.json.
 */

const PICTOGRAPH = /\p{Extended_Pictographic}|\u{FE0F}|\u{20E3}/gu;
const ALLOWED = ["©"];

function hits(source: string): string[] {
  const out: string[] = [];
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const ch of lines[i].match(PICTOGRAPH) ?? []) {
      if (ALLOWED.indexOf(ch) < 0) out.push(`${i + 1}: U+${ch.codePointAt(0)?.toString(16).toUpperCase()} ${ch}`);
    }
  }
  return out;
}

describe("no emoji in what the app can show", () => {
  it("no file under src/ writes one outside its comments", () => {
    const found: string[] = [];
    codeBySourceFile().forEach((source, file) => {
      for (const hit of hits(source)) found.push(`${file}:${hit}`);
    });
    expect(found).toEqual([]);
  });

  it("the screen strings file has none", () => {
    const json = readFileSync(fileURLToPath(new URL("../../../messages/en.json", import.meta.url)), "utf8");
    expect(hits(json)).toEqual([]);
  });

  it("the probe finds an emoji, and lets the copyright sign through", () => {
    expect(hits('const a = "\u{1F3E0}";')).toHaveLength(1);
    expect(hits('const a = "❤️";')).toHaveLength(2);
    expect(hits("<span>© 2026</span>")).toEqual([]);
  });
});
