import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { planScreen, type PlanAccount } from "../planView";
import {
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  NEXT_ACTION_KINDS,
  NEXT_STEP_LINKS,
  SAFE_TO_SPEND_BANKS_NOT_READ,
  connectionsUpdatedLine,
  decideBankView,
  nextActionCard,
  nextStepLink,
  safeToSpendView,
  type BankView,
  type ScreenNextAction,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "../bankSummaryView";
import {
  DASHBOARD_CONNECT_LINK,
  DASHBOARD_LOADING,
  DASHBOARD_NO_CONNECTION,
  DASHBOARD_NOT_READ,
  dashboardMoney,
  todayHeading,
  type DashboardInput,
  type DashboardMoney,
} from "../../app/dashboard/dashboardView";

/**
 * What the dashboard draws (dashboardView.ts), executed. Every test is named
 * after the property it holds; the mutation that turns it red is written next
 * to it. The page's own wiring is held by source probes in
 * dashboardBankReadErrors.test.ts and below.
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

/** Comments removed, so assertions are about code and not about prose. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const PAGE = code(read("../../app/dashboard/page.tsx"));
const VIEW = code(read("../../app/dashboard/dashboardView.ts"));

// ---- fixtures -------------------------------------------------------------------

type Connection = ScreenSummaryResponse["connections"][number];
const ok = (n: number, update: string | null = "2026-11-27T05:00:00Z"): Connection => ({
  itemId: `item-${n}`,
  institutionName: `Bank ${n}`,
  status: "ok",
  lastSuccessfulUpdate: update,
});
const failed = (n: number): Connection => ({ ...ok(n), status: "failed" });

function planAccount(over: Partial<PlanAccount> & { accountId: string }): PlanAccount {
  return {
    type: "depository",
    name: over.accountId,
    currentCents: 0,
    currency: "USD",
    institutionName: "Bank 1",
    subtype: "checking",
    mask: null,
    ...over,
  };
}

const ACCOUNTS: PlanAccount[] = [
  planAccount({ accountId: "chk", name: "Checking", currentCents: 120000, mask: "1111" }),
  planAccount({ accountId: "brk", name: "Brokerage", type: "brokerage", subtype: "brokerage", currentCents: 50000 }),
  planAccount({ accountId: "visa", name: "Visa", type: "credit", subtype: "credit card", currentCents: 25000 }),
];

function summary(over: Partial<ScreenSummary> = {}): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { incomeCents: 999900, spendingNetCents: 888800, period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: 75000,
      horizon: { to: "2026-11-30", rule: "end_of_calendar_month" },
      totals: { spendableCashCents: 100000, cushionFloorCents: 30000 },
    },
    recurring: { totalMonthlyCents: 1599, items: [] },
    creditUtilization: { accounts: [{ accountId: "visa", balanceCents: 25000, ratioBasisPoints: 5000 }] },
    cashBalanceCents: null,
    ...over,
  };
}

function response(over: Partial<ScreenSummaryResponse> = {}): ScreenSummaryResponse {
  return {
    connections: [ok(1)],
    accounts: ACCOUNTS.map((a) => ({
      accountId: a.accountId,
      type: a.type,
      name: a.name,
      institutionName: a.institutionName,
      mask: a.mask,
      currentCents: a.currentCents,
      availableCents: null,
      limitCents: null,
    })),
    summary: summary(),
    ...over,
  };
}

const picked = (kind: (typeof NEXT_ACTION_KINDS)[number], amountCents: number | null = 12345): ScreenNextAction => ({
  reason: kind === "fix_connection" ? "data_incomplete" : "best",
  pick: { kind, amountCents },
});

function readyInput(over: Partial<DashboardInput> = {}): DashboardInput {
  const r = over.response ?? response();
  return {
    view: decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: r }),
    response: r,
    planAccounts: ACCOUNTS,
    nextAction: picked("pay_card"),
    timeZone: "UTC",
    error: null,
    ...over,
  };
}

function ready(input: DashboardInput): Extract<DashboardMoney, { kind: "ready" }> {
  const money = dashboardMoney(input);
  if (money.kind !== "ready") throw new Error(`expected ready, got ${money.kind}`);
  return money;
}

const DOLLARS = /\$\d/;

// ---- no amount unless the figures are ready -------------------------------------

/*
 * Mutation that turns this block red: dashboardMoney reading the response it
 * was given before it looks at view.figures, so a stale answer from an
 * earlier load (or one kept while a new load runs) is drawn.
 */
describe("no amount while loading, after a failed load, or with no bank connected", () => {
  // An answer full of amounts, as an earlier load could have left it.
  const stale = response();
  const cases: Array<[string, BankView, string | null, DashboardMoney["kind"]]> = [
    ["loading", decideBankView({ hasActiveConnection: true, fetchState: "loading", response: stale }), null, "loading"],
    [
      "failed",
      decideBankView({ hasActiveConnection: true, fetchState: "failed", response: stale }),
      "We couldn't load your bank data right now. Please try again in a moment.",
      "unavailable",
    ],
    ["no connection", decideBankView({ hasActiveConnection: false, fetchState: "idle", response: stale }), null, "none"],
    [
      "no bank read",
      decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: response({ summary: null }) }),
      null,
      "unavailable",
    ],
  ];

  it.each(cases)("%s: draws a sentence and no dollar amount", (_label, view, error, kind) => {
    const money = dashboardMoney({
      view,
      response: stale,
      planAccounts: ACCOUNTS,
      nextAction: picked("pay_card"),
      timeZone: "UTC",
      error,
    });
    expect(money.kind).toBe(kind);
    expect(JSON.stringify(money)).not.toMatch(DOLLARS);
  });

  it("each state says what it is, and no connection points at Money", () => {
    const at = (view: BankView, error: string | null = null) =>
      dashboardMoney({ view, response: null, planAccounts: null, nextAction: null, timeZone: null, error });
    expect(at(cases[0][1])).toEqual({ kind: "loading", line: DASHBOARD_LOADING });
    expect(at(cases[2][1])).toEqual({ kind: "none", line: DASHBOARD_NO_CONNECTION, link: DASHBOARD_CONNECT_LINK });
    expect(DASHBOARD_CONNECT_LINK.href).toBe("/money");
    expect(at(cases[1][1])).toEqual({ kind: "unavailable", line: DASHBOARD_NOT_READ });
    expect(at(cases[1][1], "Server said no")).toEqual({ kind: "unavailable", line: "Server said no" });
  });
});

// ---- the safe-to-spend sentence -------------------------------------------------

describe("the safe-to-spend sentence", () => {
  it("states the engine's amount and names the cushion under it", () => {
    expect(ready(readyInput()).spend).toEqual({
      kind: "figure",
      statement: "You can spend $750.00 through Nov 30.",
      note: "Upcoming bills, card payments, your usual spending and other expected costs are already set aside, and a $300.00 cushion stays in your account.",
    });
  });

  // Mutation: `s.amountCents ?? 0` in safeToSpendView, so a computed figure
  // with no amount reads "You can spend $0.00".
  it("an amount the engine did not send draws no figure sentence", () => {
    const s = summary();
    const noAmount = summary({ safeToSpend: { ...s.safeToSpend, amountCents: null } });
    const money = ready(readyInput({ response: response({ summary: noAmount }) }));
    expect(money.spend).toEqual({ kind: "held_back", text: HIDDEN_SAFE_TO_SPEND_ANSWER.other });
    expect(JSON.stringify(money.spend)).not.toMatch(DOLLARS);
    expect(JSON.stringify(money)).not.toContain("You can spend");
  });

  it("a held-back figure says why, with no amount", () => {
    const stale = summary({
      coverage: { safeToSpendShowable: false },
      safeToSpend: { status: "unavailable", reason: "stale_balance", amountCents: null, horizon: null, totals: null },
    });
    expect(ready(readyInput({ response: response({ summary: stale }) })).spend).toEqual({
      kind: "held_back",
      text: HIDDEN_SAFE_TO_SPEND_ANSWER.balance_unknown,
    });
    const notRead = response({
      connections: [ok(1), failed(2)],
      summary: summary({ coverage: { safeToSpendShowable: false } }),
    });
    expect(ready(readyInput({ response: notRead })).spend).toEqual({
      kind: "held_back",
      text: SAFE_TO_SPEND_BANKS_NOT_READ,
    });
  });

  it("draws nothing unless the figures are ready", () => {
    const view: BankView = { figures: "loading", showSafeToSpend: false, actions: [], missingFrom: [] };
    expect(safeToSpendView(view, summary())).toEqual({ kind: "hidden" });
  });

  // Mutation: a sentence that promises safety ("safely", "safe") written back.
  it("no sentence the block can draw promises safety", () => {
    const texts = [
      ready(readyInput()).spend,
      ready(readyInput({ response: response({ summary: summary({ safeToSpend: { ...summary().safeToSpend, amountCents: -5000 } }) }) })).spend,
      { text: SAFE_TO_SPEND_BANKS_NOT_READ },
      ...Object.values(HIDDEN_SAFE_TO_SPEND_ANSWER).map((text) => ({ text })),
    ];
    for (const t of texts) expect(JSON.stringify(t)).not.toMatch(/\bsafe(?:ly)?\b|guarantee|\bnever\b/i);
  });
});

// ---- the next step --------------------------------------------------------------

/*
 * Mutations that turn this block red:
 *   - a link given to the step with nothing to do (safe_spend)
 *   - a link drawn under a step nextActionCard did not draw
 *   - a link that leaves the app or carries anything but a path
 */
describe("the next step's one link", () => {
  it("each kind has its link, the step with nothing to do has none, and fix_connection asks to reconnect", () => {
    expect(Object.keys(NEXT_STEP_LINKS).sort()).toEqual(NEXT_ACTION_KINDS.slice().sort());
    expect(NEXT_STEP_LINKS.safe_spend).toBeNull();
    expect(NEXT_STEP_LINKS.fix_connection).toEqual({ href: "/money", label: "Reconnect" });
    for (const kind of NEXT_ACTION_KINDS) {
      const link = NEXT_STEP_LINKS[kind];
      if (link === null) continue;
      expect(link.href, kind).toBe("/money");
      expect(link.label.trim(), kind).not.toBe("");
    }
  });

  it("is drawn only under a line nextActionCard drew", () => {
    expect(nextStepLink({ kind: "hidden" }, picked("pay_card"))).toBeNull();
    expect(nextStepLink({ kind: "line", text: "x" }, null)).toBeNull();
    expect(nextStepLink({ kind: "line", text: "x" }, { reason: "nothing_to_do", pick: null })).toBeNull();
    expect(nextStepLink({ kind: "line", text: "x" }, picked("pay_card"))).toEqual(NEXT_STEP_LINKS.pay_card);
  });

  it("the dashboard draws the card's sentence and the kind's link, and nothing for the step with nothing to do", () => {
    const input = readyInput();
    const card = nextActionCard(input.view, input.response!.summary, input.nextAction);
    expect(card.kind).toBe("line");
    expect(ready(input).nextStep).toEqual({
      text: card.kind === "line" ? card.text : "",
      link: NEXT_STEP_LINKS.pay_card,
    });
    expect(ready(readyInput({ nextAction: picked("safe_spend") })).nextStep).toEqual({
      text: "Nothing needs moving right now. Your spending number is below.",
      link: null,
    });
    expect(ready(readyInput({ nextAction: null })).nextStep).toBeNull();
  });
});

// ---- the update line ------------------------------------------------------------

/*
 * Mutations that turn this block red:
 *   - dashboardMoney counting the day in any zone but the one it is given
 *   - the page passing a zone read again at draw time, or anything but the
 *     zone it stored from the request, to dashboardMoney
 */
describe("the update line is counted in the zone the request carried", () => {
  it("the same instant reads as the day in the zone given, as Money and Plan read it", () => {
    // 05:00 UTC on Nov 27 is still Nov 26 in Los Angeles.
    for (const [zone, day] of [
      ["America/Los_Angeles", "Updated Nov 26"],
      ["Asia/Seoul", "Updated Nov 27"],
    ] as const) {
      const r = response();
      const money = ready(readyInput({ response: r, timeZone: zone }));
      expect(money.updated).toBe(day);
      expect(money.updated).toBe(connectionsUpdatedLine(r.connections, zone));
      expect(money.updated).toBe(
        planScreen({ kind: "loaded", response: r, accounts: ACCOUNTS, insights: null }, zone).asOf
      );
    }
  });

  it("the page stores the zone it sent and passes that one", () => {
    expect(PAGE.match(/\bbrowserTimeZone\(/g) ?? []).toHaveLength(1);
    expect(PAGE).toContain("const timeZone = browserTimeZone();");
    expect(PAGE).toContain("body: JSON.stringify({ timeZone }),");
    expect(PAGE.match(/setSentTimeZone\([^)]*\)/g) ?? []).toEqual(["setSentTimeZone(timeZone)"]);
    expect(PAGE).toContain("timeZone: sentTimeZone,");
    expect(PAGE.indexOf("setSentTimeZone(timeZone)")).toBeGreaterThan(PAGE.indexOf("setBank(parsed);"));
  });
});

// ---- what the user owns and owes ------------------------------------------------

/*
 * Mutations that turn this block red:
 *   - dashboardView adding up accounts itself instead of calling planNetWorth
 *   - a net-worth sentence built anywhere but netWorthView
 */
describe("what the user owns and owes is the plan screen's figure", () => {
  const plan = (r: ScreenSummaryResponse, accounts: PlanAccount[] | null) =>
    planScreen({ kind: "loaded", response: r, accounts, insights: null }, "UTC").netWorth;

  it("equals what the plan screen draws for the same answer", () => {
    const r = response();
    const money = ready(readyInput({ response: r }));
    expect(money.netWorth).toEqual(plan(r, ACCOUNTS));
    expect(money.netWorth.kind).toBe("total");
  });

  it("an account list that did not fit, and a bank that was not read, read as the plan screen reads them", () => {
    const r = response();
    expect(ready(readyInput({ response: r, planAccounts: null })).netWorth).toEqual(plan(r, null));
    const notRead = response({ connections: [ok(1), failed(2)] });
    expect(ready(readyInput({ response: notRead })).netWorth).toEqual(plan(notRead, ACCOUNTS));
  });

  it("neither the page nor dashboardView adds anything up", () => {
    expect(VIEW.match(/\bplanNetWorth\(/g) ?? []).toHaveLength(1);
    expect(VIEW.match(/\bnetWorthView\(/g) ?? []).toHaveLength(1);
    for (const [file, source] of [["page", PAGE], ["dashboardView", VIEW]] as const) {
      expect(source, file).not.toMatch(/\.reduce\(|\+=|Cents\s*[-+*/]|[-+*/]\s*\w*Cents\b/);
      expect(source, file).not.toMatch(/\bformat\w*\(/);
    }
  });
});

// ---- the date -------------------------------------------------------------------

describe("the date at the top", () => {
  it("is today in the browser's calendar, as a weekday, month and day", () => {
    expect(todayHeading(new Date(2026, 11, 1, 9, 30))).toBe("Tuesday, December 1");
    expect(todayHeading(new Date(2026, 11, 1, 23, 59))).toBe("Tuesday, December 1");
  });
});
