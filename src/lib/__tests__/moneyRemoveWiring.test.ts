import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: how the money screen removes a bank. The steps themselves
 * are executed in removeFlow.test.ts; the page is a client page with no DOM
 * environment here, so these checks read source text with comments removed.
 *
 * Mutations that turn this file red:
 *   - a control that sends the removal request directly, without the
 *     confirm step                                                -> T2
 *   - the lock dropped from one of the bank controls             -> T4
 *   - the share prompt not read again after a removal or a
 *     re-link                                                    -> T14
 *   - a failed removal that does not read the list and the
 *     figures again                                              -> "after a failed removal"
 */

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(rel: string): string {
  return code(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n"));
}

const PAGE = read("../../app/money/page.tsx");
const MANAGER = read("../../app/money/ConnectionManager.tsx");
const MONEY: Array<[string, string]> = [
  ["page", PAGE],
  ["ConnectionManager", MANAGER],
  ["moneyView", read("../../app/money/moneyView.ts")],
  ["removeFlow", read("../../app/money/removeFlow.ts")],
  ["AccountsTab", read("../../app/money/AccountsTab.tsx")],
  ["CashFlowTab", read("../../app/money/CashFlowTab.tsx")],
  ["SpendTab", read("../../app/money/SpendTab.tsx")],
  ["DebtTab", read("../../app/money/DebtTab.tsx")],
  ["TabState", read("../../app/money/TabState.tsx")],
];

function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`could not bound \`${from}\` .. \`${to}\`; re-point these anchors.`);
  return source.slice(start, end);
}

const REMOVE = between(PAGE, "const handleRemoveConnection = useCallback(", "const handleAskRemove = useCallback(");

describe("removing a bank on the money screen", () => {
  // T2 — mutation: a row's button calls disconnect (or the confirm handler
  // with a bank of its own), so a request goes out without the confirm step.
  it("T2: the request goes out from one place, for the bank the confirm step names", () => {
    const calls = MONEY.flatMap(([file, source]) => (source.match(/\.disconnect\(/g) ?? []).map(() => file));
    expect(calls).toEqual(["page"]);
    expect(REMOVE).toMatch(
      /^const handleRemoveConnection = useCallback\(async \(\) => \{\s*const step = removeFlowConfirm\(removeFlowRef\.current\);\s*if \(step\.request === null\) return;/
    );
    expect(REMOVE).toContain("plaidConnections.disconnect(step.request)");
    expect(REMOVE.indexOf("if (step.request === null) return;")).toBeLessThan(REMOVE.indexOf(".disconnect("));
    // The list hands the confirm press over with no bank of its own.
    expect(MANAGER).not.toContain("disconnect");
    expect(MANAGER).toContain("onConfirmRemove: () => void;");
    expect(MANAGER).toMatch(/<button\s+type="button"\s+onClick=\{onConfirmRemove\}/);
    expect(MANAGER).not.toMatch(/onConfirmRemove\(/);
    expect(PAGE).toContain("onConfirmRemove={handleRemoveConnection}");
    // Asking and cancelling go through the steps too.
    expect(PAGE).toContain("setRemoveFlow(removeFlowAsk(removeFlowRef.current, itemId))");
    expect(PAGE).toContain("setRemoveFlow(removeFlowCancel(removeFlowRef.current))");
  });

  // T4 — mutation: the lock term removed from one control's disabled.
  it("T4: while a removal runs, removing, confirming, cancelling, re-linking and adding a bank are locked", () => {
    expect(PAGE).toContain("const removing = removeLocked(removeFlow);");
    expect(PAGE).toContain("locked={removing}");
    const rows = between(MANAGER, "{rows.map((row) => (", "</ul>");
    expect(rows.match(/disabled=\{locked\}/g) ?? []).toHaveLength(3);
    expect(rows).toMatch(/onClick=\{onConfirmRemove\}\s+disabled=\{locked\}/);
    expect(rows).toMatch(/onClick=\{onCancelRemove\}\s+disabled=\{locked\}/);
    expect(rows).toMatch(/onClick=\{\(\) => onAskRemove\(row\.itemId\)\}\s+disabled=\{locked\}/);
    expect(MANAGER).toMatch(/<AddBankButton[\s\S]*?disabled=\{exchange\.phase === "exchanging" \|\| locked\}/);
    expect(PAGE).toMatch(/onClick=\{\(\) => handleRelink\(action\.itemId\)\}\s+disabled=\{isPreparingRelink \|\| removing\}/);
    expect(PAGE).toMatch(/onExit=\{handleRelinkExit\}\s+disabled=\{removing\}/);
    // The re-link handler itself starts nothing while a removal runs.
    const relink = between(PAGE, "const handleRelink = useCallback(", "const handleRelinkSuccess");
    expect(relink).toMatch(/async \(itemId: string\) => \{\s*if \(removeLocked\(removeFlowRef\.current\)\) return;/);
    // The lock is released only when the request has ended.
    expect(REMOVE).toMatch(/\} finally \{\s*setRemoveFlow\(removeFlowDone\(\)\);\s*\}/);
  });

  // T14 — mutation: the key bump dropped after a new bank, a re-link, a
  // removal, or a removal that failed but turned out to have gone through.
  it("T14: the share prompt reads again after a new bank, a re-link, and any removal that took the bank away", () => {
    const regions = [
      between(PAGE, "const handleExchangeConnected = useCallback(", "const bankExchange = usePlaidExchange({"),
      between(PAGE, "const handleRelinkSuccess = useCallback(", "const handleRelinkExit"),
    ];
    for (const region of regions) expect(region).toContain("setSharePromptKey((k) => k + 1);");
    // In a removal, one bump covers both ways the bank can be gone: the
    // route answered done, or the list read again no longer holds it.
    expect(REMOVE).toContain("let removed = result.ok;");
    expect(REMOVE).toContain("removed = notice === bankRemovedLine(removedName);");
    expect(REMOVE).toMatch(/if \(removed\) setSharePromptKey\(\(k\) => k \+ 1\);\s*await fetchData\(\);\s*\} finally \{/);
    expect(REMOVE.indexOf("removed = notice === bankRemovedLine(removedName);")).toBeLessThan(
      REMOVE.indexOf("if (removed) setSharePromptKey")
    );
    expect(PAGE.match(/setSharePromptKey\(\(k\) => k \+ 1\);/g) ?? []).toHaveLength(3);
  });

  // Mutation: the failure branch no longer reads the list and the figures
  // again, or keeps the failure sentence without checking the list read
  // again (or checks the list the screen last drew).
  it("after a failed removal, the line is decided by the list read again, then the figures are read", () => {
    const failed = REMOVE.slice(REMOVE.indexOf("if (!result.ok) {"), REMOVE.indexOf("} finally {"));
    expect(failed).toMatch(
      /const relisted = await refetchConnections\(\);\s*const notice = removeFailureNotice\(step\.request, result\.message, relisted, \{\s*institutionName: removedName,\s*timedOut: result\.timedOut,\s*\}\);\s*setRemoveNotice\(notice\);/
    );
    expect(failed).toContain("await fetchData();");
    expect(failed).not.toContain("setRemoveNotice(result.message)");
    expect(failed).not.toMatch(/plaidConnections\.connections/);
    expect(PAGE.match(/setRemoveNotice\(/g) ?? []).toHaveLength(3);
  });

  // Mutation: the list read stops returning what it read (the caller would
  // decide from nothing, or from a list not yet drawn).
  it("the connection list read returns what it read, and null when it could not read one", () => {
    const hook = read("../../hooks/usePlaidConnections.ts");
    const fetchConnections = between(hook, "const fetchConnections = useCallback(", "const disconnect =");
    expect(fetchConnections).toContain("async (): Promise<PlaidConnection[] | null> =>");
    expect(fetchConnections).toContain("const found = answeredList ? list : null;");
    expect(fetchConnections).toMatch(/if \(!requestGate\.isCurrent\(token\)\) return found;\s*setConnections\(list\);\s*return found;/);
    // A failed read answers null, whether or not a later read has started.
    const caught = fetchConnections.slice(fetchConnections.indexOf("} catch (err) {"));
    expect(caught).toContain("if (!requestGate.isCurrent(token)) return null;");
    expect(caught).toMatch(/setError\([\s\S]*?\);\s*return null;\s*\} finally \{/);
    expect(PAGE).toContain("const refetchConnections = plaidConnections.refetch;");
  });

  // F6 — mutation: the line drawn inside a tab (or in the list under the
  // accounts tab), drawn only with no bank left, drawn twice, or kept after a
  // new bank is connected.
  it("the line about a removal is drawn once, outside the tabs, whether or not a bank is left", () => {
    expect(PAGE).toMatch(/\{removeNotice !== null && \(\s*<p[^>]*>\s*\{removeNotice\}\s*<\/p>/);
    expect(PAGE.match(/\{removeNotice\}/g) ?? []).toHaveLength(1);
    expect(PAGE).not.toMatch(/connections\.length === 0 && removeNotice/);
    const drawn = PAGE.indexOf("{removeNotice}");
    expect(drawn).toBeLessThan(PAGE.indexOf('role="tablist"'));
    expect(drawn).toBeLessThan(PAGE.indexOf('{activeTab === "accounts" && ('));
    expect(PAGE).not.toContain("removeNotice={removeNotice}");
    expect(MANAGER).not.toContain("removeNotice");
    const exchange = between(PAGE, "const handleExchangeConnected = useCallback(", "const bankExchange = usePlaidExchange({");
    expect(exchange).toContain("setRemoveNotice(null);");
  });

  // F7 — mutation: the name read after the request (the row is gone by then),
  // or from somewhere other than the confirmed bank.
  it("the removed bank's name is read from the confirmed row before the request goes out", () => {
    expect(REMOVE).toContain("const removedName = removedBankName(plaidConnections.connections, step.request);");
    expect(REMOVE.indexOf("removedBankName(")).toBeLessThan(REMOVE.indexOf(".disconnect("));
    expect(REMOVE.indexOf("if (step.request === null) return;")).toBeLessThan(REMOVE.indexOf("removedBankName("));
  });

  // F1 — mutation: timedOut set true on an answered failure, or left out of
  // the catch, or taken from anything but the request's own aborted signal.
  it("the removal result says it timed out only when the screen's limit cut the request off", () => {
    const hook = read("../../hooks/usePlaidConnections.ts");
    expect(hook).toMatch(/export interface DisconnectResult \{\s*ok: boolean;\s*message: string \| null;\s*timedOut: boolean;\s*\}/);
    const disconnect = between(hook, "const disconnect = useCallback(", "const relink = useCallback(");
    expect(disconnect).toContain("sent.signal = signal;");
    const caught = disconnect.slice(disconnect.indexOf("} catch (err) {"));
    expect(caught).toContain("timedOut: sent.signal !== null && sent.signal.aborted,");
    const beforeCatch = disconnect.slice(0, disconnect.indexOf("} catch (err) {"));
    expect(beforeCatch.match(/timedOut: false/g) ?? []).toHaveLength(3);
    expect(beforeCatch).not.toContain("timedOut: true");
    expect(beforeCatch).not.toContain(".aborted");
  });
});
