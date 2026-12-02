import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: where the money and plan screens, the spending chart and the
 * dashboard's household row set their figures.
 *
 * The UI face's tabular figures widen its comma and period to a digit's
 * width ("$43 , 200 . 00"), so no file of these screens sets tabular-nums or
 * a monospace face. An amount carries ui-amount, defined once in
 * globals.css; a sentence carries neither.
 *
 * Mutations that turn this file red:
 *   - tabular-nums back on any element of these screens        -> "no tabular"
 *   - ui-amount on a sentence, or an amount without it         -> "amounts"
 *   - ui-amount setting tabular figures again, or the UI face's
 *     weight back to regular                                    -> "globals"
 */

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
}

const SCREEN_FILES: Array<[string, string]> = [
  ["money/page", code(read("../../app/money/page.tsx"))],
  ["AccountsTab", code(read("../../app/money/AccountsTab.tsx"))],
  ["CashFlowTab", code(read("../../app/money/CashFlowTab.tsx"))],
  ["SpendTab", code(read("../../app/money/SpendTab.tsx"))],
  ["DebtTab", code(read("../../app/money/DebtTab.tsx"))],
  ["ConnectionManager", code(read("../../app/money/ConnectionManager.tsx"))],
  ["TabState", code(read("../../app/money/TabState.tsx"))],
  ["plan/page", code(read("../../app/plan/page.tsx"))],
  ["PlanContent", code(read("../../app/plan/PlanContent.tsx"))],
  ["PlanCharts", code(read("../../app/plan/PlanCharts.tsx"))],
  ["SpendingBars", code(read("../../app/money/SpendingBars.tsx"))],
  ["SharedAccounts", code(read("../../app/dashboard/SharedAccounts.tsx"))],
  ["HouseholdCard", code(read("../../app/dashboard/HouseholdCard.tsx"))],
];

const CSS = read("../../app/globals.css");

/** Each element whose only child is one expression: its class string and the expression. */
function expressionElements(source: string): Array<{ className: string; expr: string }> {
  const out: Array<{ className: string; expr: string }> = [];
  const re = /className="([^"]*)"[^<>]*>\s*\{([\w.]+)\}\s*</g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) out.push({ className: m[1], expr: m[2] });
  return out;
}

/** `current` is a shared account's balance on the household row. */
const AMOUNT = /\.(amount|total|current)$/;
const SENTENCE = /(^|\.)(line|note|sentence|heading|statement|lines)$/;

describe("figures on the money and plan screens", () => {
  it("no tabular figures and no monospace face on any of their files", () => {
    for (const [file, source] of SCREEN_FILES) {
      expect(source, file).not.toContain("tabular-nums");
      expect(source, file).not.toMatch(/font-mono|monospace|font-variant-numeric/);
    }
  });

  it("amounts carry ui-amount, sentences do not", () => {
    let amounts = 0;
    let sentences = 0;
    for (const [file, source] of SCREEN_FILES) {
      for (const el of expressionElements(source)) {
        const classes = el.className.split(/\s+/);
        if (AMOUNT.test(el.expr)) {
          amounts++;
          expect(classes, `${file}: {${el.expr}}`).toContain("ui-amount");
        } else if (SENTENCE.test(el.expr)) {
          sentences++;
          expect(classes, `${file}: {${el.expr}}`).not.toContain("ui-amount");
        }
      }
    }
    // The pattern still finds both kinds; if either count drops to zero the
    // markup moved and this probe must be re-pointed.
    expect(amounts).toBeGreaterThan(0);
    expect(sentences).toBeGreaterThan(0);
  });

  it("globals: ui-amount is defined once with default figures, and the UI face starts one weight up", () => {
    const css = code(CSS);
    expect(css).not.toContain("tabular-nums");
    expect(css.match(/\.ui-amount\s*\{/g)?.length ?? 0).toBe(1);
    const amount = css.slice(css.indexOf(".ui-amount"), css.indexOf("}", css.indexOf(".ui-amount")));
    expect(amount).toContain("font-variant-numeric: normal;");
    expect(amount).toContain("var(--font-ui)");
    const ui = css.slice(css.indexOf(".font-ui {"), css.indexOf("}", css.indexOf(".font-ui {")));
    expect(ui).toContain("font-weight: 500;");
    const display = css.slice(css.indexOf(".font-display {"), css.indexOf("}", css.indexOf(".font-display {")));
    expect(display).toContain("font-weight: 400;");
  });
});
