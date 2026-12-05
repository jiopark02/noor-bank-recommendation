import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: how the money screen is split into its four tabs. The page
 * is a client page with no DOM environment here, so these checks read source
 * text with comments removed. What each tab shows is executed in
 * moneyView.test.ts.
 *
 * Mutations that turn this file red:
 *   - the re-link block moved into a tab, so moving between tabs would end a
 *     running re-link's Link session                          -> T9
 *   - the insights no longer read from the answer, or not
 *     handed to the tabs that draw them                       -> T11
 *   - the add button no longer remounted when the number of
 *     banks changes                                           -> T20
 *   - a fifth tab, or the overview tab, back                  -> "four tabs"
 */

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(rel: string): string {
  return code(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n"));
}

const PAGE = read("../../app/money/page.tsx");
const TAB_FILES: Array<[string, string]> = [
  ["AccountsTab", read("../../app/money/AccountsTab.tsx")],
  ["CashFlowTab", read("../../app/money/CashFlowTab.tsx")],
  ["SpendTab", read("../../app/money/SpendTab.tsx")],
  ["DebtTab", read("../../app/money/DebtTab.tsx")],
  ["ConnectionManager", read("../../app/money/ConnectionManager.tsx")],
  ["TabState", read("../../app/money/TabState.tsx")],
  ["SpendingBars", read("../../app/money/SpendingBars.tsx")],
];
const MANAGER = TAB_FILES[4][1];

/** Where the page's markup starts choosing a tab. */
function firstTabBranch(): number {
  const at = PAGE.indexOf('{activeTab === "');
  expect(at, "the page's first tab branch").toBeGreaterThan(-1);
  return at;
}

describe("the money screen's tabs", () => {
  it("has exactly the four tabs, Accounts first and shown by default", () => {
    expect(PAGE).toContain('type TabId = "accounts" | "cash_flow" | "spend" | "debt";');
    expect(PAGE).toContain('useState<TabId>("accounts")');
    for (const label of ['label: "Accounts"', 'label: "Cash flow"', 'label: "Spend"', 'label: "Debt"']) {
      expect(PAGE, label).toContain(label);
    }
    expect(PAGE).not.toMatch(/overview|Overview|subscriptions|"transactions"/);
  });

  // T9 — mutation: the re-link block (its button, the Link button holding the
  // re-link token, or "Try again") moved into a tab.
  it("T9: the re-link block and its states sit outside the tabs", () => {
    const tabs = firstTabBranch();
    for (const marker of [
      "bankActionLines(view.actions, relinkNotice)",
      "handleRelink(action.itemId)",
      "linkTokenOverride={relinkToken}",
      "onClick={() => fetchData()}",
      "{relinkError && (",
    ]) {
      const at = PAGE.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      expect(at, `${marker} before the tabs`).toBeLessThan(tabs);
    }
    // The tab bar itself comes after the block: switching tabs re-renders
    // what follows it, never the block.
    expect(PAGE.indexOf('role="tablist"')).toBeGreaterThan(PAGE.indexOf("linkTokenOverride={relinkToken}"));
    for (const [file, source] of TAB_FILES) {
      expect(source, file).not.toMatch(/PlaidLinkButton|relinkToken|handleRelink|linkTokenOverride/);
    }
    // The exchange stays the screen's, outside every tab.
    expect(PAGE.split("usePlaidExchange(").length - 1).toBe(1);
    for (const [file, source] of TAB_FILES) expect(source, file).not.toContain("usePlaidExchange(");
    // So do the share prompt and the connect card.
    expect(PAGE.indexOf("<SharePrompt refreshKey={sharePromptKey} />")).toBeLessThan(tabs);
    expect(PAGE.indexOf("<ConnectBankCard")).toBeLessThan(tabs);
  });

  // T11 — mutation: the setInsights line removed, or the cash flow and debt
  // tabs built from something else.
  it("T11: the insights are read from the answer and handed to the cash flow and debt tabs", () => {
    const loadSummary = PAGE.slice(PAGE.indexOf("const loadSummary = useCallback("), PAGE.indexOf("const fetchData ="));
    const insightsAt = loadSummary.indexOf("setInsights(parseSummaryInsights(body));");
    expect(insightsAt).toBeGreaterThan(-1);
    expect(loadSummary.slice(0, insightsAt).lastIndexOf("if (!requestGate.isCurrent(token)) return;")).toBeGreaterThan(-1);
    expect(PAGE).toContain("const cashFlow = cashFlowTab(view, insights);");
    expect(PAGE).toContain("const debt = debtTab(view, bank, planAccounts, insights);");
    expect(PAGE).toContain("<CashFlowTab tab={cashFlow} />");
    expect(PAGE).toContain("<DebtTab tab={debt} />");
    expect(PAGE).toContain("setPlanAccounts(parsePlanAccounts(body));");
    expect(PAGE).toContain("const accounts = accountsTab(view, bank, planAccounts);");
    expect(PAGE).toContain("<AccountsTab tab={accounts} />");
  });

  // T11 (Linked banks) — mutation: the linked banks drawn after the accounts
  // again, or moved out of the accounts tab.
  it("T11: the accounts tab starts with the linked banks, then the accounts", () => {
    const branch = PAGE.slice(
      PAGE.indexOf('{activeTab === "accounts" && ('),
      PAGE.indexOf('{activeTab === "cash_flow"')
    );
    const managerAt = branch.indexOf("<ConnectionManager");
    const accountsAt = branch.indexOf("<AccountsTab tab={accounts} />");
    expect(managerAt).toBeGreaterThan(-1);
    expect(accountsAt).toBeGreaterThan(managerAt);
    expect(PAGE.split("<ConnectionManager").length - 1).toBe(1);
  });

  // T15 — mutations: the chart's section removed from the spend tab, moved
  // below the recurring charges, or fed anything but spendChart's answer.
  it("T15: the spend tab opens with spending by month, from spendChart", () => {
    const spend = TAB_FILES[2][1];
    expect(spend.split("<SpendingBars rows={chart.rows} selected={chart.selected} />").length - 1).toBe(1);
    // Nothing to draw is one sentence from planView, in the same section.
    expect(spend.split("{chart.line}").length - 1).toBe(1);
    expect(spend.indexOf("{chart.line}")).toBeLessThan(spend.indexOf("Recurring charges"));
    const chartAt = spend.indexOf("{SPENDING_CHART_TITLE}");
    expect(chartAt).toBeGreaterThan(-1);
    expect(chartAt).toBeLessThan(spend.indexOf("Recurring charges"));
    expect(spend).toContain("{SPENDING_CHART_NOTE}");
    expect(spend).not.toMatch(/\.reduce\(|\bformat\w*\(/);
    expect(PAGE).toContain("const spendingChart = spendChart(insights);");
    expect(PAGE).toContain("<SpendTab tab={spend} chart={spendingChart} />");
    expect(TAB_FILES[6][1]).not.toMatch(/\.reduce\(|\bformat\w*\(/);
  });

  // Mutation: the data-problem branch removed from the spend tab, so a chart
  // that could not be used leaves its title alone or the tab silent.
  it("a chart that could not be used draws its title and the data-problem sentence; hidden draws nothing", () => {
    const spend = TAB_FILES[2][1];
    const section = spend.slice(spend.indexOf('{chart.kind !== "hidden" && ('), spend.indexOf("Recurring charges"));
    expect(section).toContain("{SPENDING_CHART_TITLE}");
    expect(section).toMatch(/\{chart\.kind === "data_problem" && \(\s*<p[^>]*>\{SPENDING_CHART_DATA_PROBLEM\}<\/p>\s*\)\}/);
    // The section opens for every kind but hidden.
    expect(spend.split('{chart.kind !== "hidden" && (').length - 1).toBe(1);
  });

  // T16 — mutations: the months drawn as anything but buttons, the chosen
  // month not marked pressed, a target below 44px, a second piece of state,
  // the detail or totals worked out here, or a minus sign written here.
  it("T16: each month is a button that chooses it, and its detail comes from planView", () => {
    const bars = TAB_FILES[6][1];
    expect(bars.split("useState(").length - 1).toBe(1);
    expect(bars).toContain("useState(selected)");
    expect(bars).toContain("selectedSpendingRow(rows, month)");
    expect(bars).toMatch(/<button\s+key=\{row\.month\}\s+type="button"\s+aria-pressed=\{pressed\}/);
    expect(bars).toContain("onClick={() => setMonth(row.month)}");
    // 44px tall, with no width floor: six columns at 44px and their gaps are
    // wider than the narrowest screen's content.
    const column = /className=\{`(flex-1 [^`$]*)/.exec(bars);
    expect(column, "the month column's classes").not.toBeNull();
    const classes = (column as RegExpExecArray)[1].split(/\s+/);
    expect(classes).toContain("min-h-[44px]");
    expect(classes).toContain("min-w-0");
    expect(classes.filter((c) => /^min-w-\[/.test(c))).toEqual([]);
    expect(bars).toContain("{current.total}");
    expect(bars).toContain("current.detail.map(");
    expect(bars).toContain("{line.amount}");
    expect(bars).toContain("{row.srText}");
    expect(bars).not.toContain("-$");
    expect(bars).not.toMatch(/\bcents\b|totalCents|toFixed|toLocale/);
  });

  // T20 — mutation: the key removed from the add button.
  it("T20: the add button remounts when the number of banks changes", () => {
    expect(MANAGER).toMatch(/<AddBankButton\s+key=\{connectionCount\}/);
    expect(MANAGER).toContain("connectionCount={connectionCount}");
    expect(PAGE).toContain("connectionCount={plaidConnections.connections.length}");
  });

  it("the tab files make no request, write no storage, never sign out, and draw no emoji or middle dot", () => {
    for (const [file, source] of TAB_FILES) {
      expect(source, file).not.toMatch(/\bfetch\(/);
      expect(source, file).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
      expect(source, file).not.toMatch(/useRouter|router\.|clearLocalAuthState|signOut|\/login/);
      expect(source, file).not.toContain("·");
      expect(source, file).not.toMatch(/\p{Extended_Pictographic}/u);
    }
    expect(PAGE).not.toContain("·");
    expect(PAGE).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("uses the design tokens: no gradient, pill, 16px block or colour literal on the screen", () => {
    for (const [file, source] of [["page", PAGE], ...TAB_FILES] as Array<[string, string]>) {
      expect(source, file).not.toMatch(/gradient/);
      expect(source, file).not.toMatch(/noor-card|rounded-2xl|rounded-xl|rounded-lg\b/);
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(source, file).not.toMatch(/\b(?:text|bg|border)-(?:gray|red|green|amber|blue|purple|pink)-/);
      // Circles only for the loading mark.
      expect((source.match(/rounded-full/g) ?? []).length, file).toBeLessThanOrEqual(1);
    }
  });
});
