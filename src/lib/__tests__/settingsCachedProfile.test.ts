import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, it, expect } from "vitest";

/**
 * How the settings screen reads the cached profile. A page file may export
 * only what Next.js allows, so parseCachedProfile is not exported: P1 takes
 * its source out of the page, transpiles it and runs it; P2 is a source probe
 * of the page's one read of the key.
 *
 * Mutations and the tests each one turns red:
 *   JSON.parse outside a try, or the catch rethrowing          -> P1 broken JSON
 *   the object check dropped, or null / arrays let through     -> P1 not an object
 *   the effect calling JSON.parse on the stored text again     -> P2
 *   the page writing or removing the key                       -> P2
 */

const RAW = readFileSync(
  fileURLToPath(new URL("../../app/settings/page.tsx", import.meta.url)),
  "utf8"
).replace(/\r\n/g, "\n");
const PAGE = RAW.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function loadParseCachedProfile(): (raw: string | null) => unknown {
  const start = RAW.indexOf("function parseCachedProfile(");
  if (start === -1) throw new Error("parseCachedProfile not found in the settings page");
  const end = RAW.indexOf("\n}\n", start);
  if (end === -1) throw new Error("end of parseCachedProfile not found");
  const source = "type UserProfile = Record<string, unknown>;\n" + RAW.slice(start, end + 2);
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2017, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(js + "\nreturn parseCachedProfile;")() as (raw: string | null) => unknown;
}

describe("parseCachedProfile (P1)", () => {
  const parse = loadParseCachedProfile();

  it("a stored object is the profile", () => {
    expect(parse('{"firstName":"A","lastName":"B","email":"a@example.com"}')).toEqual({
      firstName: "A",
      lastName: "B",
      email: "a@example.com",
    });
    expect(parse("{}")).toEqual({});
  });

  it("nothing stored is no profile", () => {
    expect(parse(null)).toBeNull();
    expect(parse("")).toBeNull();
  });

  it("broken JSON is no profile, without a throw", () => {
    for (const raw of ["{", "{firstName:", "undefined", "[object Object]", "\u0000"]) {
      expect(() => parse(raw), raw).not.toThrow();
      expect(parse(raw), raw).toBeNull();
    }
  });

  it("JSON that is not an object is no profile", () => {
    for (const raw of ["null", "true", "0", '"text"', "[]", '[{"firstName":"A"}]']) {
      expect(parse(raw), raw).toBeNull();
    }
  });
});

describe("settings page cached profile read (P2)", () => {
  it("the one read of the key goes through parseCachedProfile", () => {
    const reads = PAGE.match(/localStorage\.getItem\(\s*['"]noor_user_profile['"]\s*\)/g) ?? [];
    expect(reads).toHaveLength(1);
    expect(PAGE).toMatch(
      /parseCachedProfile\(\s*localStorage\.getItem\(\s*['"]noor_user_profile['"]\s*\)\s*\)/
    );
  });

  it("JSON.parse appears only inside parseCachedProfile", () => {
    const start = PAGE.indexOf("function parseCachedProfile(");
    const end = PAGE.indexOf("\n}\n", start);
    const outside = PAGE.slice(0, start) + PAGE.slice(end);
    expect(outside).not.toMatch(/JSON\.parse\(/);
  });

  it("the page never writes or removes the key", () => {
    expect(PAGE).not.toMatch(/(setItem|removeItem)\(\s*['"]noor_user_profile['"]/);
  });
});
