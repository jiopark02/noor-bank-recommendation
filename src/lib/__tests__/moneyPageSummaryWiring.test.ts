import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: the money screen's figures, accounts and re-link targets come
 * from the finance summary route, and the screen keeps no arithmetic of its own
 * over bank data.
 *
 * WHY A SOURCE PROBE
 * money/page.tsx and its tab files are client components with no DOM
 * environment here, and a page file may not export helpers. What the tabs
 * show is decided by moneyView.ts (executed by moneyView.test.ts) over
 * bankSummaryView and planView; this file checks that the page and the tab
 * files go through those helpers and have not grown their own path around
 * them.
 *
 * Mutations that turn this file red:
 *   - the re-link target taken from a position in the connection list
 *   - the accounts route fetched again, or a total computed in the page
 *   - the summary reset moved after the first await
 *   - the figures decided without summaryLoadInputs / decideBankView
 *   - a re-link failure written into the hook's shared `error`, or fed into
 *     the figures' inputs by the page
 *   - an amount formatted in the page or a tab file instead of moneyView
 *   - the time zone kept with the answer read again instead of being the one
 *     the request carried
 */

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(rel: string): string {
  return code(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n"));
}

const PAGE = read("../../app/money/page.tsx");
const VIEW = read("../../app/money/moneyView.ts");
const SPEND = read("../../app/money/SpendTab.tsx");
const MANAGER = read("../../app/money/ConnectionManager.tsx");
/** The files that draw: the page and every tab file. moneyView decides; these lay out. */
const DRAWING: Array<[string, string]> = [
  ["page", PAGE],
  ["AccountsTab", read("../../app/money/AccountsTab.tsx")],
  ["CashFlowTab", read("../../app/money/CashFlowTab.tsx")],
  ["SpendTab", SPEND],
  ["DebtTab", read("../../app/money/DebtTab.tsx")],
  ["ConnectionManager", MANAGER],
  ["TabState", read("../../app/money/TabState.tsx")],
];
/** Every file of the money screen. */
const MONEY: Array<[string, string]> = [...DRAWING, ["moneyView", VIEW]];

function sliceOf(source: string, file: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(
      `${file}: could not bound the region between \`${from}\` and \`${to}\`; re-point these anchors.`
    );
  }
  return source.slice(start, end);
}

function slice(from: string, to: string): string {
  return sliceOf(PAGE, "money/page.tsx", from, to);
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

describe("money screen reads the finance summary", () => {
  it("re-links the connection the summary named, never a list position", () => {
    for (const [file, source] of MONEY) expect(source, file).not.toMatch(/connections\[\s*0\s*\]/);
    expect(PAGE).toContain("handleRelink(action.itemId)");
    expect(PAGE).toContain('action.kind === "relink"');
  });

  // Red if: the transactions route (or any other bank-data route) is fetched
  // again: figures and the list come from one read.
  it("fetches the summary for figures and the list, and no other bank-data route", () => {
    for (const [file, source] of MONEY) {
      expect(source, file).not.toContain("/api/plaid/accounts");
      expect(source, file).not.toContain("/api/plaid/transactions");
      if (file !== "page") expect(source, file).not.toMatch(/\bfetch(?:OrFail)?\(/);
    }
    const fetched = (PAGE.match(/\bfetch(?:OrFail)?\(\s*"([^"]+)"/g) ?? []).map((m) =>
      m.replace(/\bfetch(?:OrFail)?\(\s*"/, "").replace(/"$/, "")
    );
    // The token exchange is not made from the page: usePlaidExchange makes it.
    expect(fetched).toEqual(["/api/finance/summary"]);
  });

  // Red if: the summary request stops naming the browser's time zone, so the
  // server counts dates in UTC for every user, or stops asking for the list
  // this screen draws; or the zone the screen reads its dates in is read
  // again instead of being the one the request carried.
  it("sends the browser's time zone with the summary request, asks for the list, and keeps that zone", () => {
    const loadSummary = slice("const loadSummary = useCallback(", "const fetchData =");
    expect(count(PAGE, "browserTimeZone()")).toBe(1);
    expect(loadSummary).toContain("const timeZone = browserTimeZone();");
    expect(loadSummary).toContain("body: JSON.stringify({ timeZone, includeTransactions: true }),");
    expect(loadSummary).toContain("setSentTimeZone(timeZone);");
    expect(PAGE).toContain("moneyUpdatedLine(view, bank, sentTimeZone)");
    expect(PAGE.match(/setSentTimeZone\(/g) ?? []).toHaveLength(1);
  });

  // Red if: a list that does not read fails the whole load, so the figures
  // are not drawn.
  it("a list of the wrong shape does not stop the figures", () => {
    const loadSummary = slice("const loadSummary = useCallback(", "const fetchData =");
    const afterRead = loadSummary.slice(loadSummary.indexOf("readJsonOrFail(res, BANK_DATA_LOAD_FAILED)"));
    expect(afterRead).toMatch(
      /if \(parsed === null\) \{\s*throw new Error\(BANK_DATA_LOAD_FAILED\);\s*\}/
    );
    // That is the only throw between reading the body and drawing it.
    const upToDraw = afterRead.slice(0, afterRead.indexOf("setHasMoneyData(true);"));
    expect(upToDraw.match(/\bthrow\b/g) ?? []).toHaveLength(1);
    expect(upToDraw).not.toMatch(
      /(?:parseSummaryTransactions|parsePlanAccounts|parseSummaryInsights)\([^)]*\)\s*(?:===|!==|\?\?|\|\|)/
    );
    const bankAt = upToDraw.indexOf("setBank(parsed);");
    const listAt = upToDraw.indexOf("setTransactionList(parseSummaryTransactions(body));");
    expect(bankAt).toBeGreaterThan(-1);
    expect(listAt).toBeGreaterThan(bankAt);
    expect(upToDraw.indexOf("setPlanAccounts(parsePlanAccounts(body));")).toBeGreaterThan(bankAt);
    expect(upToDraw.indexOf("setInsights(parseSummaryInsights(body));")).toBeGreaterThan(bankAt);
    expect(upToDraw.lastIndexOf("if (!requestGate.isCurrent(token)) return;")).toBeLessThan(bankAt);
    expect(PAGE).toContain("spendTab(view, bank, transactionList)");
    expect(VIEW).toContain("transactionListView(view, list)");
  });

  // Red if: a list that could not be read is drawn as no rows, without a word.
  it("says in the list area when the list could not be read", () => {
    expect(VIEW).toContain('{ kind: "unavailable", line: TRANSACTIONS_UNAVAILABLE }');
    expect(SPEND).toMatch(
      /\{value\.transactions\.kind === "unavailable" && \([\s\S]*?\{value\.transactions\.line\}[\s\S]*?\)\}/
    );
  });

  // Red if: an answer is drawn without asking whether it belongs to the
  // latest load (a late answer could cover a newer one).
  it("draws an answer only while it belongs to the latest load", () => {
    const loadSummary = slice("const loadSummary = useCallback(", "const fetchData =");
    const fetchData = slice("const fetchData = useCallback(", "useEffect(() => {");
    expect(PAGE).toContain("const [requestGate] = useState(createRequestGate);");
    expect(fetchData).toMatch(/const token = requestGate\.begin\(\);/);
    expect(fetchData.indexOf("requestGate.begin()")).toBeLessThan(fetchData.indexOf("if (!userId"));
    // Every state write in the loader comes after a current-load check.
    for (const write of [
      "setBank(parsed);",
      "setInsights(parseSummaryInsights(body));",
      "setSentTimeZone(timeZone);",
      "setError(err instanceof Error",
      "refetchConnections();",
    ]) {
      const at = loadSummary.indexOf(write);
      expect(at, write).toBeGreaterThan(-1);
      const before = loadSummary.slice(0, at);
      expect(before.lastIndexOf("if (!requestGate.isCurrent(token)) return;"), write).toBeGreaterThan(-1);
    }
    expect(fetchData).toContain("if (requestGate.isCurrent(token)) setError(BANK_DATA_LOAD_FAILED);");
    expect(fetchData).toContain("if (requestGate.isCurrent(token)) setIsLoadingData(false);");
  });

  // Red if: a rejected fetch or an unparsable body puts the browser's or the
  // parser's wording on the screen; or the server's error text is drawn.
  it("shows no browser, parser or server wording", () => {
    const fetchOrFail = slice("async function fetchOrFail(", "async function readJsonOrFail(");
    const readJsonOrFail = slice("async function readJsonOrFail(", "export default function");
    for (const helper of [fetchOrFail, readJsonOrFail]) {
      expect(helper).toMatch(/catch\s*\{\s*throw new Error\(message\);\s*\}/);
      expect(helper).not.toContain(".message");
    }
    // The one fetch left in the screen is the call inside fetchOrFail.
    expect(MONEY.map(([, s]) => s.match(/\bfetch\(/g) ?? []).flat()).toHaveLength(1);
    const loadSummary = slice("const loadSummary = useCallback(", "const fetchData =");
    expect(loadSummary).toMatch(/fetchOrFail\(\s*"\/api\/finance\/summary"[\s\S]*?BANK_DATA_LOAD_FAILED\s*\)/);
    expect(loadSummary).toContain("readJsonOrFail(res, BANK_DATA_LOAD_FAILED)");
    expect(loadSummary).not.toMatch(/\.json\(\)(?!\.catch\()/);
    const fetchData = slice("const fetchData = useCallback(", "useEffect(() => {");
    expect(fetchData).not.toMatch(/setError\(err/);
    // The failed-load box is moneyLoadFailedLine's fixed sentence, never `error`.
    expect(PAGE).toContain("const loadFailedMessage = moneyLoadFailedLine(moneyDisplay, error);");
    expect(PAGE).not.toMatch(/\{error\}|error \?\?/);
  });

  // Red if: a transaction date goes back through the viewer's local zone.
  it("shows each transaction's calendar date as given", () => {
    expect(VIEW).toContain("formatCalendarDay(txn.date)");
    for (const [file, source] of MONEY) expect(source, file).not.toMatch(/new Date\(/);
  });

  // Red if: the window heading is a literal again, apart from the window the
  // route computes over.
  it("takes the window heading from the shared constant", () => {
    for (const [file, source] of MONEY) expect(source, file).not.toContain("Last 90 days");
    expect(VIEW).toContain("windowLabel: DISPLAY_WINDOW_LABEL,");
    expect(SPEND).toContain("{value.windowLabel}");
  });

  // Red if: a charge whose date has passed is shown as "Next expected" again.
  it("does not call a past-due date the next one", () => {
    expect(VIEW).toContain('item.pastDue ? "Was expected " : "Next expected "');
    expect(MONEY.map(([, s]) => s.match(/Next expected/g) ?? []).flat()).toHaveLength(1);
  });

  it("keeps no arithmetic of its own over bank data", () => {
    for (const [file, source] of MONEY) {
      expect(source, file).not.toMatch(/\.reduce\(/);
      expect(source, file).not.toContain("Net Worth");
      expect(source, file).not.toContain("Spending by Category");
      expect(source, file).not.toContain("CATEGORY_COLORS");
      expect(source, file).not.toContain("CATEGORY_ICONS");
      expect(source, file).not.toContain("current_balance");
      expect(source, file).not.toContain("credit_limit");
      // Subscriptions come from the engine, not from the transactions route.
      expect(source, file).not.toContain(".subscriptions");
    }
    // What the user owns and owes is the plan's own figure, from planView only.
    expect(VIEW).toMatch(/import \{[^}]*\bplanNetWorth\b[^}]*\} from "@\/lib\/planView";/);
    expect(VIEW).toMatch(/import \{[^}]*\bnetWorthView\b[^}]*\} from "@\/lib\/planView";/);
    expect(VIEW).toMatch(/import \{[^}]*\bplanAccountGroups\b[^}]*\} from "@\/lib\/planView";/);
    for (const [file, source] of DRAWING) expect(source, file).not.toMatch(/\bplanNetWorth\(/);
  });

  // F10 — mutation: src/lib/categoryIcons.ts brought back with no importer.
  it("keeps no orphaned category icon module", () => {
    expect(existsSync(fileURLToPath(new URL("../categoryIcons.ts", import.meta.url)))).toBe(false);
  });

  it("drops the previous answer before the request", () => {
    const fetchData = slice("const fetchData = useCallback(", "useEffect(() => {");
    const resetAt = fetchData.search(
      /setHasMoneyData\(false\);\s*setError\(null\);\s*setBank\(null\);/
    );
    expect(resetAt).toBeGreaterThan(-1);
    expect(resetAt).toBeLessThan(fetchData.indexOf("await "));
  });

  it("decides what to show through bankSummaryView and moneyView", () => {
    expect(PAGE).toMatch(/decideBankView\(\{\s*\.\.\.summaryLoadInputs\(\{/);
    expect(PAGE).toContain("const moneyDisplay: MoneyDisplayState = view.figures;");
    expect(PAGE).toContain("parseFinanceSummaryResponse(");
    expect(VIEW).toContain("missingBanksNote(view.missingFrom)");
    for (const call of [
      "accountsTab(view, bank, planAccounts)",
      "cashFlowTab(view, insights)",
      "spendTab(view, bank, transactionList)",
      "debtTab(view, bank, planAccounts, insights)",
    ]) {
      expect(PAGE, call).toContain(call);
    }
  });

  // Red if: the hook writes a re-link failure into its shared `error` again,
  // or the page feeds its own re-link failure into the figures' inputs.
  it("a failed re-link request stays on its bank's line", () => {
    const hook = read("../../hooks/usePlaidConnections.ts");
    const fetchStart = hook.indexOf("const fetchConnections =");
    const fetchEnd = hook.indexOf("const disconnect =", fetchStart);
    expect(fetchStart).toBeGreaterThan(-1);
    expect(fetchEnd).toBeGreaterThan(fetchStart);
    const outsideListRead = hook.slice(0, fetchStart) + hook.slice(fetchEnd);
    expect(hook.slice(fetchStart, fetchEnd)).toContain("setError(");
    expect(outsideListRead).not.toContain("setError(");

    const inputs = slice("...summaryLoadInputs({", "}),");
    expect(inputs).toContain("connectionsFailed: !!plaidConnections.error,");
    expect(inputs).not.toContain("relink");

    const handleRelink = slice("const handleRelink = useCallback(", "const handleRelinkSuccess");
    expect(handleRelink).toContain("setRelinkNotice({ itemId, kind: result.kind });");
    expect(handleRelink).toMatch(
      /catch \(err\) \{[^}]*setRelinkNotice\(\{ itemId, kind: "start_failed" \}\);/
    );
    expect(PAGE).toContain("bankActionLines(view.actions, relinkNotice)");
  });
});

/*
 * Dollar amounts on the screen.
 *
 * Every amount and sentence the tabs draw is written by moneyView, which
 * draws no amount while loading, with no connection or after a failed load
 * (moneyView.test.ts, T12). The page and the tab files only lay out the
 * strings they are given.
 *
 * Mutations that turn this block red:
 *   - an amount formatted in the page or a tab file
 *   - a list no longer emptied when a load starts, or filled from anything but
 *     the loader's answer
 */
const FORMAT_CALL = /\bformat(?:Cents|CentsOrDash|MonthlyOrUnknown|Spending|CalendarDay|InstantDay)\(/;

describe("money screen: no amount drawn while loading or after a failure", () => {
  it("the page and the tab files format no amount and no date", () => {
    for (const [file, source] of DRAWING) {
      expect(source, file).not.toMatch(FORMAT_CALL);
      expect(source, file).not.toMatch(/toFixed\(|toLocaleString\(|toLocaleDateString\(/);
    }
    // The formatting moneyView does is executed in moneyView.test.ts.
    expect(VIEW).toMatch(FORMAT_CALL);
  });

  it("the answer is set only by the loader and emptied when a load starts", () => {
    const fetchData = slice("const fetchData = useCallback(", "useEffect(() => {");
    const firstAwait = fetchData.indexOf("await ");
    const reset = fetchData.slice(fetchData.indexOf("setHasMoneyData(false);"), firstAwait);
    for (const clear of ["setBank(null);", "setTransactionList(null);", "setPlanAccounts(null);", "setInsights(null);"]) {
      expect(reset, clear).toContain(clear);
    }

    const loadSummary = slice("const loadSummary = useCallback(", "const fetchData =");
    const elsewhere = PAGE.replace(loadSummary, "");
    expect(loadSummary).toContain("setBank(parsed);");
    for (const setter of ["setBank", "setTransactionList", "setPlanAccounts", "setInsights", "setSentTimeZone"]) {
      // Set only from the loader's answer; anywhere else it is cleared.
      expect(loadSummary.match(new RegExp(`${setter}\\(`, "g")) ?? [], setter).toHaveLength(1);
      expect(elsewhere.match(new RegExp(`${setter}\\((?!null\\))`, "g")) ?? [], setter).toEqual([]);
    }
    // The loader runs only from fetchData, after its reset.
    expect(elsewhere.match(/loadSummary\(/g) ?? []).toHaveLength(1);
    expect(fetchData).toContain("loadSummary(plaidHeaders, token)");
  });
});

/*
 * The screen sees only the fields bankSummaryView checks, and shows the
 * incomplete-period and missing-bank lines on the list, both from the one
 * answer.
 *
 * Mutations that turn this block red:
 *   - the summary state typed with the route's full body type again
 *   - a line dropped from the list
 */
describe("money screen: checked fields and the incomplete-period line", () => {
  it("holds the responses in the checked types only", () => {
    expect(PAGE).toContain("useState<ScreenSummaryResponse | null>(null)");
    for (const [file, source] of MONEY) {
      expect(source, file).not.toContain("parseTransactionsListResponse");
      expect(source, file).not.toMatch(/\bFinanceSummaryResponse\b/);
      expect(source, file).not.toMatch(/\bTransactionsListResponse\b/);
      expect(source, file).not.toMatch(/\bDisplayTransaction\b/);
      expect(source, file).not.toMatch(/\bFinancialSummary\b/);
      expect(source, file).not.toMatch(/\bas any\b|as unknown as/);
    }
  });

  it("puts the period and missing-bank lines on the list", () => {
    expect(VIEW).toContain("periodNote: summaryPeriodNote(view, r),");
    expect(VIEW).toContain("missingNote: missingBanksNote(view.missingFrom),");
    const list = sliceOf(SPEND, "SpendTab.tsx", "Transactions</h2>", "value.transactions.rows.map(");
    expect(list).toContain("{value.periodNote}");
    expect(list).toContain("{value.missingNote}");
    expect(list).toContain("{value.windowLabel}");
  });
});

/*
 * Every field the check lists is read by a screen or by bankSummaryView, so
 * the check does not refuse bodies over a field nothing reads. Name-level
 * only: it sees `.field` anywhere in those sources. The other direction (a
 * field read but not listed) is a type error, because the screens hold the
 * checked types.
 *
 * Mutation that turns this red: a field added to a list that no screen reads,
 * unless its path is in SENT_AHEAD_OF_SCREENS.
 */

/*
 * Fields sent ahead of the screen that will read them: what safe-to-spend
 * keeps back, its itemized totals, the horizon's start and length, and its
 * aggregate inputs.
 * Exempt by full path, so the same name listed anywhere else is still
 * checked. Every path here must be a listed field.
 */
const SENT_AHEAD_OF_SCREENS = [
  "summary.safeToSpend.keepCents",
  "summary.safeToSpend.horizon.from",
  "summary.safeToSpend.horizon.days",
  "summary.safeToSpend.totals.upcomingRecurringCents",
  "summary.safeToSpend.totals.reservedCreditCents",
  "summary.safeToSpend.totals.bufferCents",
  "summary.safeToSpend.totals.essentialCents",
  "summary.safeToSpend.totals.discretionaryCents",
  "summary.safeToSpend.totals.lastYearReserveCents",
  "summary.safeToSpend.totals.plannedExpensesCents",
  "summary.safeToSpend.totals.pendingMovesCents",
  "summary.safeToSpend.totals.nextCycleDeficitCents",
  "summary.safeToSpend.totals.detectedTransfersCents",
  "summary.safeToSpend.inputs",
  "summary.safeToSpend.inputs.cushionFloor",
  "summary.safeToSpend.inputs.cushionFloor.cents",
  "summary.safeToSpend.inputs.cushionFloor.source",
  "summary.safeToSpend.inputs.cushionFloor.asOf",
  "summary.safeToSpend.inputs.essential",
  "summary.safeToSpend.inputs.essential.cents",
  "summary.safeToSpend.inputs.essential.days",
  "summary.safeToSpend.inputs.essential.windowDays",
  "summary.safeToSpend.inputs.discretionary",
  "summary.safeToSpend.inputs.discretionary.cents",
  "summary.safeToSpend.inputs.discretionary.days",
  "summary.safeToSpend.inputs.discretionary.windowDays",
];

describe("the field lists name only fields that are read", () => {
  it("each listed field name is read somewhere", async () => {
    const { SUMMARY_RESPONSE_FIELDS, SUMMARY_TRANSACTIONS_FIELDS, SUMMARY_NEXT_ACTION_FIELDS } =
      await import("../bankSummaryView");
    const view = read("../bankSummaryView.ts");
    const listStart = view.indexOf("const CONNECTION_FIELDS =");
    const listEnd = view.indexOf("export type ScreenSummaryResponse");
    expect(listStart).toBeGreaterThan(-1);
    expect(listEnd).toBeGreaterThan(listStart);
    const readers =
      view.slice(0, listStart) +
      view.slice(listEnd) +
      MONEY.map(([, s]) => s).join("\n") +
      read("../../app/dashboard/page.tsx") +
      read("../../app/dashboard/dashboardView.ts");

    // Each listed name, with the paths it is listed at.
    const names = new Map<string, string[]>();
    const walk = (node: unknown, path: string[]) => {
      if (node === null || typeof node !== "object") return;
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        if (key === "oneOf") continue;
        if (key === "listOf" || key === "orNull") {
          walk(child, path);
          continue;
        }
        const at = path.concat(key);
        names.set(key, (names.get(key) ?? []).concat(at.join(".")));
        walk(child, at);
      }
    };
    walk(SUMMARY_RESPONSE_FIELDS, []);
    walk(SUMMARY_TRANSACTIONS_FIELDS, ["transactions"]);
    // The next step's fields sit under the summary's `nextAction`.
    walk({ nextAction: SUMMARY_NEXT_ACTION_FIELDS }, ["summary"]);
    expect(names.has("nextAction")).toBe(true);
    expect(names.has("pick")).toBe(true);
    expect(names.size).toBeGreaterThan(20);

    const listedPaths = new Set(Array.from(names.values()).reduce((a, b) => a.concat(b), []));
    expect(SENT_AHEAD_OF_SCREENS.filter((p) => !listedPaths.has(p))).toEqual([]);

    const unread = Array.from(names.keys()).filter(
      (n) =>
        !new RegExp(`\\.${n}\\b`).test(readers) &&
        !names.get(n)!.every((p) => SENT_AHEAD_OF_SCREENS.indexOf(p) >= 0)
    );
    expect(unread).toEqual([]);
  });
});

/*
 * The linked-bank list under the accounts tab: its rows and their status
 * labels come from linkedBankRows (executed by linkedBankRows.test.ts), over
 * the connection list and the summary of this load. Neither the page nor the
 * list decides a label of its own, and the remove control is drawn for every
 * row.
 *
 * Mutations that turn this block red:
 *   - a label decided from the listed connection's stored status
 *   - the rows mapped from the connection list directly
 *   - the remove control drawn only for a row with (or without) a label
 */
describe("money screen: linked banks", () => {
  const LINKED = sliceOf(MANAGER, "ConnectionManager.tsx", "Linked banks</h2>", "</ul>");

  it("takes rows and labels from linkedBankRows over the summary of this load", () => {
    expect(PAGE).toContain("rows={linkedBankRows(plaidConnections.connections, bank)}");
    expect(LINKED).toContain("rows.map((row) => (");
    expect(LINKED.match(/\.map\(/g) ?? []).toHaveLength(1);
    for (const [file, source] of MONEY) {
      expect(source, file).not.toContain("Needs attention");
      expect(source, file).not.toMatch(/\bconn\b/);
    }
    expect(LINKED).not.toMatch(/\.status\b/);
    expect(LINKED).not.toMatch(/"Connected"|"active"/);
  });

  it("draws the remove control for every row, whatever its label", () => {
    const controls = LINKED.indexOf("{confirmingItemId === row.itemId ? (");
    expect(controls).toBeGreaterThan(0);
    // The label is read in the status line only, before the controls.
    const statusLine = LINKED.slice(0, controls);
    expect(statusLine.match(/statusLabel/g) ?? []).toHaveLength(2);
    expect(statusLine).toContain("{row.statusLabel !== null && (");
    expect(statusLine).toContain("{row.statusLabel}");
    const rest = LINKED.slice(controls);
    expect(rest).not.toContain("statusLabel");
    // Nothing between the row's opening and its controls, and nothing inside
    // them, makes the controls conditional on anything but the confirm step.
    expect(rest).not.toContain("&&");
    expect(rest.match(/ \? \(| : \(/g) ?? []).toHaveLength(2);
    // Locked only while a removal runs (moneyRemoveWiring.test.ts, T4).
    expect(rest).toMatch(
      /\) : \(\s*<button\s+type="button"\s+onClick=\{\(\) => onAskRemove\(row\.itemId\)\}\s+disabled=\{locked\}\s+className="[^"]*"\s*>\s*Remove permanently/
    );
    // Confirming removes the bank the confirm step names; it takes none of its own.
    expect(rest).toMatch(/onClick=\{onConfirmRemove\}/);
  });

  // Mutation: the remove control drawn as a bordered button again, or
  // without its 44px height.
  it("draws the remove control as a quiet text button in the row, still 44px tall", () => {
    const remove = /disabled=\{locked\}\s+className="([^"]*)"\s*>\s*Remove permanently/.exec(LINKED);
    expect(remove).not.toBeNull();
    const classes = (remove as RegExpExecArray)[1].split(/\s+/);
    expect(classes).toContain("min-h-[44px]");
    expect(classes).toContain("text-ui-muted");
    expect(classes.filter((c) => /^border|^rounded|^bg-/.test(c))).toEqual([]);
  });
});
