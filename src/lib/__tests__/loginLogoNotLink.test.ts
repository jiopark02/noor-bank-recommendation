import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * The NOOR heading on the login screen is not a link. Source check with
 * comments removed: the page reads the session on mount and is not rendered
 * here.
 *
 * Mutation that turns it red: the heading wrapped in a Link or an anchor
 * again (to /waitlist or anywhere else).
 */

const PAGE = readFileSync(fileURLToPath(new URL("../../app/login/page.tsx", import.meta.url)), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\}/g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("login logo", () => {
  it("the NOOR heading is not inside a link, and nothing links to the waitlist", () => {
    const at = PAGE.search(/>\s*NOOR\s*<\/h1>/);
    expect(at, "the NOOR heading moved; re-point this probe").toBeGreaterThan(-1);
    const open = PAGE.lastIndexOf("<h1", at);
    const close = PAGE.indexOf("</h1>", at);
    expect(open).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(at);
    // Between the start of the logo block and the heading's end, no link opens.
    const blockStart = PAGE.lastIndexOf('<div className="text-center mb-12">', open);
    expect(blockStart, "the logo block moved; re-point this probe").toBeGreaterThan(-1);
    const block = PAGE.slice(blockStart, close);
    expect(block).not.toMatch(/<Link\b|<a\b/);
    expect(block).not.toMatch(/href=/);
    // The heading after the block is not closed by a link either.
    expect(PAGE.slice(close, close + 40)).not.toMatch(/<\/Link>|<\/a>/);
    expect(PAGE).not.toContain("/waitlist");
  });
});
