import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe: what the dashboard shows when a bank read fails.
 *
 * Two rules, both about what the dashboard draws from bank data:
 *
 *  - Text the server did not send never reaches the screen. A fetch that
 *    rejects and a 2xx body that does not parse end as a fixed sentence, not
 *    the browser's or the parser's wording. A server's `error` text is still
 *    shown as it was, and the 404 "no active bank connection" reading still
 *    sees it.
 *  - A 2xx body of the wrong shape is a failed read ("unavailable", a dash),
 *    never an empty one (a real-looking $0.00). The connection list's elements
 *    are always objects; the summary body is checked by
 *    parseFinanceSummaryResponse, whose rules bankSummaryView.test.ts executes.
 *
 * And what the amounts are made of: every amount comes from the finance
 * summary route, and the screen keeps no arithmetic of its own over bank data.
 *
 * WHY A SOURCE PROBE
 * dashboard/page.tsx is a client page with no DOM environment here, and a
 * page file may not export its helpers, so nothing in it can be executed by
 * this suite. What is checked is its text, sliced by the same anchors
 * bankDataBrowserStorage.test.ts uses. What the screen shows is a live check.
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

/** Comments removed, so assertions are about code and not about prose. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const RAW = read("../../app/dashboard/page.tsx");
const PAGE = code(RAW);

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(
      `dashboard/page.tsx: could not bound the region between \`${from}\` and ` +
        `\`${to}\`; re-point these anchors.`
    );
  }
  return source.slice(start, end);
}

const FETCH_OR_FAIL = slice(PAGE, "async function fetchOrFail(", "async function readJsonOrFail(");
const READ_JSON_OR_FAIL = slice(PAGE, "async function readJsonOrFail(", "function isPlainRecord(");
const IS_PLAIN_RECORD = slice(PAGE, "function isPlainRecord(", "export default function");
const MOUNT_EFFECT = slice(PAGE, "useEffect(() => {", "const fetchLiveMoneyData =");
const FETCH_LIVE = slice(PAGE, "const fetchLiveMoneyData =", "useEffect(() => {");

function constantValue(name: string): string {
  const match = new RegExp(`const ${name} =\\s*"([^"]*)"`).exec(RAW);
  if (!match) {
    throw new Error(`dashboard/page.tsx: could not read the ${name} literal.`);
  }
  return match[1];
}

describe("dashboard bank reads: no browser or parser wording on screen", () => {
  it("every fetch goes through fetchOrFail", () => {
    // Red if: any request calls fetch( directly again.
    const calls = PAGE.match(/\bfetch\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(FETCH_OR_FAIL).toMatch(/\bfetch\(/);
  });

  it("every body read outside an error path goes through readJsonOrFail", () => {
    // Red if: a 2xx body is parsed with a bare `.json()` again. The non-2xx
    // reads keep `.json().catch(...)` and their own fallback text.
    const bare = PAGE.match(/\.json\(\)(?!\.catch\()/g) ?? [];
    expect(bare).toHaveLength(1);
    expect(READ_JSON_OR_FAIL).toMatch(/\.json\(\)/);
    expect(FETCH_LIVE).toContain("readJsonOrFail(summaryRes, BANK_DATA_LOAD_FAILED)");
    expect(MOUNT_EFFECT).toContain("readJsonOrFail(res, CONNECTIONS_LOAD_FAILED)");
  });

  it("the helpers throw only the message they were given", () => {
    // Red if: a helper rethrows the caught error or builds its text from it.
    for (const helper of [FETCH_OR_FAIL, READ_JSON_OR_FAIL]) {
      expect(helper).toMatch(/catch\s*\{\s*throw new Error\(message\);\s*\}/);
      expect(helper).not.toMatch(/catch\s*\(/);
      expect(helper).not.toContain(".message");
    }
  });

  it("each request names its fixed sentence", () => {
    // Red if: a request is moved to the other block's sentence or to none.
    expect(MOUNT_EFFECT).toMatch(
      /fetchOrFail\(\s*"\/api\/plaid\/connections"[\s\S]*?CONNECTIONS_LOAD_FAILED\s*\)/
    );
    expect(FETCH_LIVE).toMatch(
      /fetchOrFail\(\s*"\/api\/finance\/summary"[\s\S]*?BANK_DATA_LOAD_FAILED\s*\)/
    );
  });

  it("the no-active reading is untouched and the fixed sentences do not trip it", () => {
    // Red if: the regex is removed, or a fixed sentence is worded so that a
    // failed read would be shown as "no connection".
    expect(FETCH_LIVE).toContain("/no active bank connection/i.test(message)");
    const noActive = /no active bank connection/i;
    expect(noActive.test(constantValue("BANK_DATA_LOAD_FAILED"))).toBe(false);
    expect(noActive.test(constantValue("CONNECTIONS_LOAD_FAILED"))).toBe(false);
  });
});

describe("dashboard bank reads: a wrong-shaped 2xx is a failed read", () => {
  it("a non-array connection list is a failed read, not an empty one", () => {
    // Red if: the `: []` fallback comes back.
    expect(MOUNT_EFFECT).toMatch(
      /if \(!Array\.isArray\(payload\.connections\)\) \{\s*throw new Error\(CONNECTIONS_LOAD_FAILED\);/
    );
    expect(MOUNT_EFFECT).not.toMatch(/:\s*\[\]/);
  });

  it("a connection element that is not a plain object is a failed read", () => {
    // Red if: the element check is removed or moved after the status read.
    // The predicate cannot be executed here, so each of its three conditions
    // is checked for by text; red if any one is dropped.
    const check =
      /if \(!payload\.connections\.every\(isPlainRecord\)\) \{\s*throw new Error\(CONNECTIONS_LOAD_FAILED\);/;
    expect(MOUNT_EFFECT).toMatch(check);
    const checkAt = MOUNT_EFFECT.search(check);
    const statusAt = MOUNT_EFFECT.indexOf("list.some(");
    expect(statusAt).toBeGreaterThan(-1);
    expect(checkAt).toBeLessThan(statusAt);

    expect(IS_PLAIN_RECORD).toContain("value !== null");
    expect(IS_PLAIN_RECORD).toContain('typeof value === "object"');
    expect(IS_PLAIN_RECORD).toContain("!Array.isArray(value)");
  });

  it("a summary body of the wrong shape is a failed read", () => {
    // Red if: the shape check is dropped, its null is read as empty, or the
    // check moves after the state is set.
    const setAt = FETCH_LIVE.indexOf("setBank(parsed)");
    expect(setAt).toBeGreaterThan(-1);
    // The body is held once, so the next step can be read from the same one.
    expect(FETCH_LIVE).toMatch(
      /const body = await readJsonOrFail\(summaryRes, BANK_DATA_LOAD_FAILED\);\s*const parsed = parseFinanceSummaryResponse\(body\);/
    );
    const check = /if \(parsed === null\) \{\s*throw new Error\(BANK_DATA_LOAD_FAILED\);/;
    expect(FETCH_LIVE).toMatch(check);
    expect(FETCH_LIVE.search(check)).toBeLessThan(setAt);
    expect(FETCH_LIVE).not.toMatch(/:\s*\[\]/);
  });
});

describe("dashboard money figures come only from the summary route", () => {
  it("drops the previous answer before the request, so it is never drawn after a failure", () => {
    // Red if: the reset is removed or moved after the first await.
    const resetAt = FETCH_LIVE.search(
      /setHasMoneyData\(false\);\s*setMoneyError\(null\);\s*setBank\(null\);/
    );
    const firstAwait = FETCH_LIVE.indexOf("await ");
    expect(resetAt).toBeGreaterThan(-1);
    expect(resetAt).toBeLessThan(firstAwait);
  });

  it("reads no other bank route", () => {
    // Red if: the accounts or transactions route is fetched again.
    expect(PAGE).not.toContain("/api/plaid/accounts");
    expect(PAGE).not.toContain("/api/plaid/transactions");
    const fetched = PAGE.match(/fetchOrFail\(\s*"([^"]+)"/g) ?? [];
    expect(fetched.map((m) => m.replace(/fetchOrFail\(\s*"/, "").replace(/"$/, ""))).toEqual([
      "/api/plaid/connections",
      "/api/finance/summary",
    ]);
  });

  it("sends the browser's time zone with the summary request", () => {
    // Red if: the summary request stops naming the browser's time zone. That
    // the update line counts in the same zone is checked in
    // dashboardView.test.ts.
    expect(FETCH_LIVE).toContain("const timeZone = browserTimeZone();");
    expect(FETCH_LIVE).toContain("body: JSON.stringify({ timeZone }),");
  });

  it("does not ask for the transaction list it does not draw", () => {
    // Red if: the dashboard asks for the list, so every visit carries the
    // user's transactions to a screen that never shows them.
    expect(PAGE).not.toContain("includeTransactions");
    expect(PAGE).not.toMatch(/\bbank\.transactions\b/);
  });

  it("keeps no arithmetic of its own over bank data", () => {
    // Red if: a client-side total, net worth or budget comes back. What the
    // user owns and owes is drawn only from what dashboardView returns, which
    // takes it from the plan screen's functions (dashboardView.test.ts).
    expect(PAGE).not.toMatch(/\.reduce\(/);
    expect(PAGE).not.toContain("Net Worth");
    expect(PAGE).not.toMatch(/\bplanNetWorth\b|\bnetWorthView\b/);
    expect(PAGE.match(/\bnetWorth\b/g)?.length ?? 0).toBe(
      PAGE.match(/\bmoney\.netWorth\b/g)?.length ?? 0
    );
    expect(PAGE).not.toContain("noor_budget");
    expect(PAGE).not.toContain("STORAGE_KEY_BUDGET");
    expect(PAGE).not.toContain("inferredSubscriptions");
  });

  it("decides what to show through bankSummaryView and dashboardView", () => {
    // Red if: the display state or the safe-to-spend figure is decided in
    // the page instead of by the tested helpers, or the page reads a figure
    // of the summary itself.
    expect(PAGE).toContain("decideBankView({");
    expect(PAGE).toMatch(
      /const money = dashboardMoney\(\{\s*view,\s*response: bank,\s*planAccounts,\s*nextAction,\s*timeZone: sentTimeZone,\s*now: new Date\(\),\s*\}\);/
    );
    expect(PAGE).not.toMatch(/\bbank\.summary\b|\bsummary\.\w/);
    expect(PAGE).not.toContain("amountCents");
    expect(PAGE).not.toContain("safeToSpend");
    // A shortfall is never read from the uncovered-obligations field, which
    // can be 0 while the figure is negative.
    expect(PAGE).not.toContain("uncoveredObligationsCents");
  });
});

/*
 * Dollar amounts on the screen. The page formats no amount: every sentence
 * that can carry one comes from dashboardMoney, which gives none while
 * loading, after a failed load or with no bank connected
 * (dashboardView.test.ts executes that, for the Coming up and Net worth
 * blocks of every state too). The status and the update line are drawn only
 * inside the ready branch; the Coming up and Net worth blocks, which every
 * state's answer carries, are drawn after the branches, outside all of them.
 * The answer it works from is emptied when a load starts and set only from a
 * checked body.
 *
 * Mutations that turn this block red:
 *   - an amount formatted, or a dollar sign written, in the page
 *   - the status or the update line drawn outside the ready branch
 *   - the Coming up or Net worth block drawn inside a kind branch
 *   - the answer not emptied when a load starts
 */
describe("dashboard: no amount drawn while loading or after a failure", () => {
  const JSX = slice(PAGE, "<PageLayout>", "</PageLayout>");

  it("the page formats no amount and writes no dollar sign", () => {
    expect(PAGE).not.toMatch(/\bformat\w*\(/);
    expect(PAGE).not.toMatch(/toFixed\(|toLocaleString\(|Intl\.NumberFormat/);
    expect(JSX.replace(/\$\{/g, "")).not.toContain("$");
  });

  it("the status and update line only inside the ready branch; the blocks under them in every state", () => {
    // The kind branches come first; the Coming up and Net worth frames follow
    // them, outside every branch, and each state's answer carries both.
    const framesAt = JSX.indexOf("{COMING_UP_TITLE}");
    expect(framesAt).toBeGreaterThan(-1);
    const branches = JSX.slice(0, framesAt);
    const frames = slice(JSX, "{COMING_UP_TITLE}", "<HouseholdCard />");
    // Every block opens on one kind and closes before the next opens.
    const blocks = branches.split(/\{money\.kind === "/).slice(1);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const kind = block.slice(0, block.indexOf('"'));
      for (const part of ["status", "updated"]) {
        if (block.includes(`money.${part}`)) expect(kind, part).toBe("ready");
      }
      for (const part of ["comingUp", "netWorth"]) expect(block, part).not.toContain(`money.${part}`);
      // The Reconnect link is carried by the ready and the unavailable answer.
      if (block.includes("money.reconnect")) expect(["ready", "unavailable"], "reconnect").toContain(kind);
      for (const part of ["line", "link"]) {
        if (new RegExp(`money\\.${part}\\b`).test(block)) expect(kind, part).not.toBe("ready");
      }
    }
    const beforeFirst = branches.slice(0, branches.indexOf('{money.kind === "'));
    expect(beforeFirst).not.toMatch(/\bmoney\./);
    // The frames depend on no kind and draw nothing but their own two blocks.
    expect(frames).not.toContain("money.kind");
    expect(frames.match(/\bmoney\.\w+/g)?.every((m) => m === "money.comingUp" || m === "money.netWorth")).toBe(true);
  });

  it("the answer is emptied when a load starts and set only from a checked body", () => {
    const reset = FETCH_LIVE.slice(0, FETCH_LIVE.indexOf("await "));
    expect(reset).toContain("setBank(null);");
    const elsewhere = PAGE.replace(FETCH_LIVE, "");
    expect(FETCH_LIVE.match(/setBank\((?!null\))/g) ?? []).toEqual(["setBank("]);
    expect(FETCH_LIVE).toContain("setBank(parsed);");
    expect(elsewhere.match(/setBank\((?!null\))/g) ?? []).toEqual([]);
  });
});

/*
 * The status card and the blocks under it.
 *
 * Mutations that turn this block red:
 *   - the status, its action, or whether either is drawn, decided in the page
 *     instead of by dashboardMoney (which takes them from dashboardStatus)
 *   - the blocks drawn in another order
 *   - the action row given a click handler, a button, a request or a storage
 *     write: it is a link that only goes somewhere
 *   - the next step kept from an earlier load when a new one starts
 *   - the next step read from anywhere but the summary body just checked
 *   - the summary dropped somewhere without the next step it came with
 */
describe("dashboard: the status card", () => {
  const JSX = slice(PAGE, "<PageLayout>", "</PageLayout>");
  const CARD = code(read("../../app/dashboard/StatusCard.tsx"));

  it("draws only what dashboardMoney returns", () => {
    expect(PAGE).not.toMatch(/\bdashboardStatus\(|\bnextActionCard\(|\bnextStepLink\(|NEXT_STEP_LINKS/);
    expect(JSX.match(/<StatusCard\b[^>]*\/>/g) ?? []).toEqual([
      "<StatusCard status={money.status} onFloorSaved={fetchLiveMoneyData} />",
    ]);
    // The page reads no field of the next step itself.
    expect(PAGE).not.toMatch(/\bnextAction\s*\??\.\s*\w/);
    expect(PAGE).not.toMatch(/\.pick\b/);
  });

  it("the update line, the status, the charges coming up, the net worth, then the household", () => {
    const order = [
      "{money.updated}",
      "<StatusCard status={money.status} onFloorSaved={fetchLiveMoneyData} />",
      "{money.comingUp.allLabel}",
      "{money.netWorth.amount}",
      "<HouseholdCard />",
    ].map((marker) => {
      const at = JSX.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      return at;
    });
    expect(order.slice().sort((a, b) => a - b)).toEqual(order);
  });

  it("T8: the action row is one link that only goes somewhere", () => {
    const links = CARD.match(/<Link\b[\s\S]*?<\/Link>/g) ?? [];
    expect(links).toHaveLength(1);
    const row = links[0];
    expect(row.match(/href=/g) ?? []).toEqual(["href="]);
    expect(row).toContain("href={action.href}");
    expect(row).toContain("{action.label}");
    expect(row).not.toMatch(/<button\b|<a\b|<form\b|onClick|onSubmit|onMouse|onPointer|onTouch/);
    // The only control besides it opens the breakdown, in this file's state.
    expect(CARD.match(/onClick=/g) ?? []).toEqual(["onClick="]);
    expect(CARD).toContain("onClick={() => setOpen((was) => !was)}");
    expect(CARD).not.toMatch(/\bfetch\b|localStorage|sessionStorage|indexedDB|document\.cookie|router\.|useRouter/);
    expect(CARD).not.toMatch(/\bformat\w*\(/);
  });

  it("no tabular figures or monospace face on the dashboard; amounts carry ui-amount", () => {
    for (const [file, source] of [["page", PAGE], ["StatusCard", CARD]] as const) {
      expect(source, file).not.toMatch(/tabular-nums|font-mono|monospace|font-variant-numeric/);
    }
    expect(JSX).toMatch(/className="[^"]*\bui-amount\b[^"]*">\{row\.amount\}/);
  });

  it("drops the previous next step before the request, and sets it only from the checked body", () => {
    const reset = FETCH_LIVE.slice(0, FETCH_LIVE.indexOf("await "));
    expect(reset).toContain("setNextAction(null);");
    expect(PAGE.match(/setNextAction\((?!null\))[^)]*\)+;/g) ?? []).toEqual([
      "setNextAction(parseSummaryNextAction(body));",
    ]);
    const setAt = FETCH_LIVE.indexOf("setNextAction(parseSummaryNextAction(body));");
    expect(setAt).toBeGreaterThan(FETCH_LIVE.indexOf("setBank(parsed);"));
    expect(setAt).toBeGreaterThan(FETCH_LIVE.search(/if \(parsed === null\) \{/));
    expect(PAGE).toContain("useState<ScreenNextAction | null>(null)");
  });

  // Red if: a place that drops the summary keeps the next step that came
  // with it.
  it("drops the next step wherever the summary is dropped", () => {
    const dropped = PAGE.match(/setBank\(null\);/g) ?? [];
    const together = PAGE.match(/setBank\(null\);\s*setNextAction\(null\);/g) ?? [];
    expect(dropped.length).toBeGreaterThan(0);
    expect(together.length).toBe(dropped.length);
    // And never the other way round: the next step is dropped nowhere else.
    expect((PAGE.match(/setNextAction\(null\);/g) ?? []).length).toBe(dropped.length);
    // Each region that drops the summary is covered: the connection check,
    // the summary load's early return and reset, and its no-connection answer.
    expect(MOUNT_EFFECT).toMatch(/setBank\(null\);\s*setNextAction\(null\);/);
    expect(FETCH_LIVE.match(/setBank\(null\);\s*setNextAction\(null\);/g) ?? []).toHaveLength(
      (FETCH_LIVE.match(/setBank\(null\);/g) ?? []).length
    );
  });
});

/*
 * Mutations that turn this block red:
 *   - the summary state typed with the route's full body type again
 *   - the account list read from anywhere but the summary body just checked,
 *     or kept from an earlier load when a new one starts
 */
describe("dashboard: checked fields", () => {
  it("holds the summary in the checked type only", () => {
    expect(PAGE).toContain("useState<ScreenSummaryResponse | null>(null)");
    expect(PAGE).not.toMatch(/\bFinanceSummaryResponse\b/);
    expect(PAGE).not.toMatch(/\bFinancialSummary\b/);
    expect(PAGE).not.toMatch(/\bas any\b|as unknown as/);
  });

  it("reads the account list from the checked body, after the figures, and drops it with them", () => {
    expect(PAGE).toContain("useState<PlanAccount[] | null>(null)");
    expect(PAGE.match(/setPlanAccounts\((?!null\))[^;]*;/g) ?? []).toEqual([
      "setPlanAccounts(parsePlanAccounts(body));",
    ]);
    expect(FETCH_LIVE.indexOf("setPlanAccounts(parsePlanAccounts(body));")).toBeGreaterThan(
      FETCH_LIVE.indexOf("setBank(parsed);")
    );
    const reset = FETCH_LIVE.slice(0, FETCH_LIVE.indexOf("await "));
    expect(reset).toContain("setPlanAccounts(null);");
  });
});
