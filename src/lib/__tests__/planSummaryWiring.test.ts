import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source probe: how the plan screen reads the finance summary and draws it.
 * The decisions are executed in planView.test.ts; a page cannot be executed
 * here (no DOM), so these checks read source text with comments removed.
 * Each test names the mutation that turns it red. A name passed through a
 * variable is not seen.
 */

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(relative: string): string {
  return code(readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8").replace(/\r\n/g, "\n"));
}

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(`could not bound \`${from}\` .. \`${to}\`; re-point these anchors.`);
  }
  return source.slice(start, end + to.length);
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

const HOOK = read("../../hooks/usePlanSummary.ts");
const SHARED_HOOK = read("../../hooks/usePlanSharedAccounts.ts");
const CONTENT = read("../../app/plan/PlanContent.tsx");
const CHARTS = read("../../app/plan/PlanCharts.tsx");
const SHEET = read("../../app/plan/planSheet.ts");
const PAGE = read("../../app/plan/page.tsx");

describe("the plan screen's summary read", () => {
  // Mutation: another route is fetched from the hook or the screen, or a
  // request made other than through the summary hook and the shared loader.
  it("W1: the screen's requests are the summary hook's one request and the shared loader's read; no plan file fetches", () => {
    expect(count(HOOK, "fetch(")).toBe(1);
    expect(HOOK).toMatch(/fetch\("\/api\/finance\/summary", \{\s*method: "POST",/);
    for (const [name, source] of [
      ["PlanContent", CONTENT],
      ["PlanCharts", CHARTS],
      ["planSheet", SHEET],
      ["shared hook", SHARED_HOOK],
      ["page", PAGE],
    ]) {
      expect(source, name).not.toMatch(/\bfetch\(/);
    }
  });

  // Mutation: the shared accounts read through anything but the dashboard
  // list's loader, with another session read, more than once per load, or
  // without dropping an answer that arrives after the screen has gone.
  it("W12: the shared accounts are read through the shared loader, on the plan's session read, once per active run", () => {
    expect(count(SHARED_HOOK, "loadSharedAccounts(")).toBe(1);
    expect(SHARED_HOOK).toContain('loadSharedAccounts(() => readSession(undefined, "plan-mount"), browserHouseholdHttp)');
    expect(SHARED_HOOK).not.toMatch(/getSessionSafe|getSupabaseBearerHeaders|signOut|runSignOut/);
    expect(SHARED_HOOK).toMatch(/if \(!cancelled\) setShared\(/);
    expect(SHARED_HOOK).toMatch(/return \(\) => \{\s*cancelled = true;\s*\};/);
  });

  // Mutation: the shared read started while the summary is loading, failed
  // or answered no bank; its effect not keyed on that, so a retry does not
  // read again; or an earlier answer kept while inactive.
  it("W14: the shared read runs only while the summary answer is loaded, again after each retry", () => {
    expect(count(CONTENT, "usePlanSharedAccounts(")).toBe(1);
    expect(CONTENT).toContain('usePlanSharedAccounts(state.kind === "loaded")');
    const effect = slice(SHARED_HOOK, "useEffect(() => {", "}, [active]);");
    const gate = effect.indexOf('if (!active) {\n      setShared({ kind: "loading" });\n      return;\n    }');
    expect(gate).toBeGreaterThan(-1);
    expect(effect.indexOf("loadSharedAccounts(")).toBeGreaterThan(gate);
    // The retry passes through loading, which turns the read off and on again.
    expect(HOOK).toMatch(/const retry = useCallback\(\(\) => \{\s*setState\(\{ kind: "loading" \}\);\s*load\(\);/);
  });

  // Mutation: the second scope drawn without the choice offering it, or the
  // right column drawn in the second scope without saying it is the user's
  // own data.
  it("W13: the second scope is drawn only while offered, and the right column then says it is the user's only", () => {
    expect(CONTENT).toContain('scope === "with_shared" && choice.kind === "choice"');
    expect(count(CONTENT, "nowWithShared(")).toBe(1);
    expect(CONTENT).toContain("ownOnly={withShared !== null}");
    expect(CONTENT).toContain("{ownOnly && <p");
    expect(CONTENT).toContain('if (choice.kind === "none") return null;');
  });

  // Mutation: the body asks for the transaction list, or carries anything
  // else; the zone kept with the answer is read again instead of being the
  // one the request carried.
  it("W2: the request body carries the time zone only, and the answer keeps that same zone", () => {
    expect(count(HOOK, "browserTimeZone()")).toBe(1);
    expect(HOOK).toContain("const timeZone = browserTimeZone();");
    expect(HOOK).toContain("body: JSON.stringify({ timeZone }),");
    expect(HOOK).toContain('next = answer.kind === "loaded" ? { ...answer, timeZone } : answer;');
    expect(HOOK).not.toMatch(/new Date\(/);
    expect(count(HOOK, "JSON.stringify(")).toBe(1);
    expect(HOOK).not.toContain("includeTransactions");
    expect(HOOK).not.toMatch(/userId|user_id/);
  });

  // Mutation: withFetchTimeout is removed, the signal is not passed, or the
  // body is read outside the timed call.
  it("W3: the request and its body read run under the bank screens' limit", () => {
    const timed = slice(HOOK, "withFetchTimeout(", "next = ");
    expect(timed).toMatch(/^withFetchTimeout\(\s*BANK_SCREEN_FETCH_TIMEOUT_MS,\s*async \(signal\) =>/);
    const request = slice(timed, '"/api/finance/summary"', "planSheetAnswer(");
    expect(request).toMatch(/\n\s*signal,\n/);
    expect(request).toContain("await response.json()");
  });

  // Mutation: the request gate check before writing state is removed.
  it("W4: only the latest request writes state, and leaving the screen drops a late answer", () => {
    const load = slice(HOOK, "const load = useCallback(", "}, [requestGate]);");
    expect(load.indexOf("const token = requestGate.begin();")).toBeGreaterThan(-1);
    const gate = load.indexOf("if (!requestGate.isCurrent(token)) return;");
    expect(gate).toBeGreaterThan(-1);
    const writes: number[] = [];
    for (let at = load.indexOf("setState("); at >= 0; at = load.indexOf("setState(", at + 1)) writes.push(at);
    expect(writes.length).toBeGreaterThan(0);
    for (const at of writes) expect(at).toBeGreaterThan(gate);
    const effect = slice(HOOK, "useEffect(() => {", "}, [load, requestGate]);");
    expect(effect).toMatch(/return \(\) => \{\s*requestGate\.begin\(\);\s*\};/);
  });

  // Mutation: any of the plan files writes browser storage or logs.
  it("W5: nothing is written to browser storage or the console", () => {
    for (const [name, source] of [
      ["hook", HOOK],
      ["shared hook", SHARED_HOOK],
      ["PlanContent", CONTENT],
      ["PlanCharts", CHARTS],
      ["planSheet", SHEET],
      ["page", PAGE],
    ]) {
      expect(source, name).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
      expect(source, name).not.toMatch(/\bconsole\./);
    }
  });

  // Mutation: the accent colour, a shadow, a colour literal or a hover-only
  // title is used in the charts or the screen.
  it("W6: the charts and the screen use the grey tokens only, and nothing appears only on hover", () => {
    for (const [name, source] of [["PlanContent", CONTENT], ["PlanCharts", CHARTS]]) {
      expect(source, name).not.toMatch(/accent/i);
      expect(source, name).not.toMatch(/shadow/);
      expect(source, name).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(source, name).not.toMatch(/\btitle=/);
      expect(source, name).not.toMatch(/\bhover:/);
    }
  });

  // Mutation: the screen reads the response body itself instead of through
  // the parsers.
  it("W7: the screen draws only what the parsers and planSheet return", () => {
    expect(HOOK).toContain("planSheetAnswer(response.ok, body)");
    expect(CONTENT).not.toMatch(/\.json\(\)/);
    expect(CONTENT).toContain("planSheet(state, state.timeZone, new Date())");
    expect(CHARTS).not.toMatch(/\.json\(\)|\bfetch\(/);
    // Amounts are formatted in planSheet, never in the components.
    for (const [name, source] of [["PlanContent", CONTENT], ["PlanCharts", CHARTS]]) {
      expect(source, name).not.toMatch(/formatCents|toFixed|Intl\.|Cents\s*[-+*/]/);
    }
  });

  // F9 — mutation: the date line drawn without its condition, so a screen with
  // no bank read draws an empty paragraph.
  it("W9: the date line is drawn only when there is one", () => {
    expect(count(CONTENT, "{sheet.asOf}")).toBe(1);
    expect(CONTENT).toMatch(/\{sheet\.asOf !== "" && <p[^>]*>\{sheet\.asOf\}<\/p>\}/);
  });

  // Mutation: the spending bar maps row.segments instead of row.bars. The bar
  // is drawn on the money screen's spend tab now.
  it("W8: the spending bar draws only the parts planView marks as drawn", () => {
    const bars = read("../../app/money/SpendingBars.tsx");
    expect(count(bars, "row.bars.map(")).toBe(1);
    expect(bars).not.toContain("row.segments");
  });

  // Mutation: the debts side drawn without its condition, so a null side is
  // handed to BalanceSide, or the debts cell left empty when nothing is owed.
  it("W10: the debts side is drawn only when planSheet gives one, else its sentence", () => {
    expect(count(CONTENT, "<BalanceSide side={mine.debts}")).toBe(1);
    expect(CONTENT).toContain('{mine.kind === "total" && mine.debts !== null && <BalanceSide side={mine.debts} fill="owe" />}');
    expect(CONTENT).toContain('{mine.kind === "total" && mine.debts === null && <CellLine line={NOTHING_OWED} />}');
  });

  // Mutation: a cell dropped when it has no data, instead of keeping its
  // frame with a sentence.
  it("W11: the assets, debts and net worth cells each draw a sentence when there is no total", () => {
    expect(count(CONTENT, "<BalanceSide side={mine.assets}")).toBe(1);
    expect(CONTENT).toContain('{mine.kind === "total" && <BalanceSide side={mine.assets} fill="own" />}');
    expect(count(CONTENT, '{mine.kind === "lines" && <CellLine line={NOT_ADDED_UP} />}')).toBe(2);
    expect(CONTENT).toContain('{mine.kind === "lines" && mine.lines.map(');
    // With no bank, each of the three cells draws the sentence.
    expect(count(CONTENT, '{mine.kind === "blank" && <CellLine line={mine.line} />}')).toBe(3);
  });

  // Mutation: a right-column cell drawn only in some states, a cell titled
  // with the column's own title, or the no-bank screen laid out apart from
  // the sheet's cells.
  it("W15: the right column's four cells are drawn unconditionally, under one column title", () => {
    const column = slice(CONTENT, "function NextCycleCells(", "function NextStepCell(");
    for (const title of ["COMING_IN_TITLE", "GOING_OUT_TITLE", "LEFT_OVER_TITLE"]) {
      expect(count(column, `<Cell heading={${title}}>`), title).toBe(1);
    }
    expect(count(column, "<NextStepCell step={step} />")).toBe(1);
    expect(column).not.toMatch(/cycle === null|cycle\.kind|heading=\{cycle\.title\}|heading=\{title\}/);
    expect(CONTENT).not.toMatch(/heading=\{(title|cycle\.title|NOW_TITLE)\}/);
    expect(CONTENT).toContain("const blank = planSheetNoBank(BLOCK_NO_CONNECTION);");
    expect(count(CONTENT, "<SheetBody")).toBe(2);
  });

  // T14. Mutations: the spending chart's section put back on the plan
  // screen, or planScreen handing it a chart again.
  it("T14: the plan screen draws no spending-by-month chart", () => {
    for (const [name, source] of [["PlanContent", CONTENT], ["PlanCharts", CHARTS], ["page", PAGE]]) {
      expect(source, name).not.toMatch(
        /SpendingBars|SPENDING_CHART_TITLE|SPENDING_CHART_NOTE|SPENDING_SERIES|planSpendingChart|\bchart\b/
      );
    }
  });
});
