import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { planNetWorth, planScreen, type PlanAccount } from "../planView";
import {
  DASHBOARD_RECONNECT,
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  NEXT_ACTION_KINDS,
  SAFE_TO_SPEND_BANKS_NOT_READ,
  connectionsUpdatedLine,
  decideBankView,
  keepBreakdown,
  type BankView,
  type ScreenNextAction,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "../bankSummaryView";
import { MONEY_LOAD_FAILED } from "../../app/money/moneyView";
import {
  COMING_UP_NO_CONNECTION,
  COMING_UP_NONE,
  COMING_UP_NOT_READ,
  DASHBOARD_CONNECT_LINK,
  DASHBOARD_LOADING,
  DASHBOARD_NO_CONNECTION,
  DASHBOARD_NOT_READ,
  NET_WORTH_NO_CONNECTION,
  NET_WORTH_NOT_READ,
  dashboardMoney,
  type DashboardInput,
  type DashboardMoney,
} from "../../app/dashboard/dashboardView";

/** The Coming up and Net worth blocks each state carries besides its sentence. */
const LOADING_BLOCKS = { comingUp: { kind: "blank" }, netWorth: { kind: "blank" } };
const NO_CONNECTION_BLOCKS = {
  comingUp: { kind: "line", line: COMING_UP_NO_CONNECTION, link: null },
  netWorth: { kind: "lines", lines: [NET_WORTH_NO_CONNECTION], notCounted: [] },
};
const NOT_READ_BLOCKS = {
  comingUp: { kind: "line", line: COMING_UP_NOT_READ, link: null },
  netWorth: { kind: "lines", lines: [NET_WORTH_NOT_READ], notCounted: [] },
};

/**
 * What the dashboard draws (dashboardView.ts), executed. Every test is named
 * after the property it holds; the mutation that turns it red is written next
 * to it. What the status card says in each state is executed in
 * bankSummaryNextActionCard.test.ts; the page's own wiring is held by source
 * probes in dashboardBankReadErrors.test.ts and below.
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
const loginRequired = (n: number): Connection => ({ ...ok(n), status: "login_required" });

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

type Item = ScreenSummary["recurring"]["items"][number];
const charge = (id: string, nextDate: string | null, over: Partial<Item> = {}): Item => ({
  streamId: id,
  label: id,
  monthlyCents: 1599,
  nextDate,
  nextDateAssumedToday: false,
  pastDue: false,
  paymentSincePredicted: null,
  ...over,
});

function summary(over: Partial<ScreenSummary> = {}): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: 75000,
      // The parts add up to 45002, two cents over: each is rounded on its own.
      keepCents: 45000,
      horizon: { to: "2026-11-30", rule: "end_of_calendar_month" },
      totals: {
        spendableCashCents: 120000,
        upcomingRecurringCents: 1599,
        reservedCreditCents: 0,
        bufferCents: 0,
        essentialCents: 8701,
        discretionaryCents: 4702,
        lastYearReserveCents: 0,
        plannedExpensesCents: 0,
        pendingMovesCents: 0,
        cushionFloorCents: 30000,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
    },
    recurring: { totalMonthlyCents: 1599, items: [charge("Netflix", "2026-11-20")] },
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

/** Nov 18, 2026, 15:00 UTC: still Nov 18 in Los Angeles and already Nov 19 in Seoul at 00:00. */
const NOW = new Date("2026-11-18T15:00:00Z");

function readyInput(over: Partial<DashboardInput> = {}): DashboardInput {
  const r = over.response ?? response();
  return {
    view: decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: r }),
    response: r,
    planAccounts: ACCOUNTS,
    nextAction: picked("pay_card"),
    timeZone: "UTC",
    now: NOW,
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
 * T1. Mutations that turn this block red:
 *   - dashboardMoney reading the response it was given before it looks at
 *     view.figures, so a stale answer from an earlier load is drawn
 *   - an amount added to the loading, failed or no-connection sentence
 *   - a failed load drawn with text it was given instead of the fixed sentence
 */
describe("T1: no amount while loading, after a failed load, or with no bank connected", () => {
  // An answer full of amounts, as an earlier load could have left it.
  const stale = response();
  const cases: Array<[string, BankView, DashboardMoney["kind"]]> = [
    ["loading", decideBankView({ hasActiveConnection: true, fetchState: "loading", response: stale }), "loading"],
    ["failed", decideBankView({ hasActiveConnection: true, fetchState: "failed", response: stale }), "unavailable"],
    ["no connection", decideBankView({ hasActiveConnection: false, fetchState: "idle", response: stale }), "none"],
    [
      "no bank read",
      decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: response({ summary: null }) }),
      "unavailable",
    ],
  ];

  it.each(cases)("%s: draws a sentence and no dollar amount", (_label, view, kind) => {
    const money = dashboardMoney({ ...readyInput(), view, response: stale });
    expect(money.kind).toBe(kind);
    expect(JSON.stringify(money)).not.toMatch(DOLLARS);
  });

  it("each state says what it is; a failed load is Money's fixed sentence; no connection points at Money", () => {
    const at = (view: BankView) =>
      dashboardMoney({ view, response: null, planAccounts: null, nextAction: null, timeZone: null, now: NOW });
    expect(at(cases[0][1])).toEqual({ kind: "loading", line: DASHBOARD_LOADING, ...LOADING_BLOCKS });
    expect(at(cases[2][1])).toEqual({
      kind: "none",
      line: DASHBOARD_NO_CONNECTION,
      link: DASHBOARD_CONNECT_LINK,
      ...NO_CONNECTION_BLOCKS,
    });
    expect(DASHBOARD_CONNECT_LINK.href).toBe("/money");
    expect(at(cases[1][1])).toEqual({ kind: "unavailable", line: DASHBOARD_NOT_READ, reconnect: null, ...NOT_READ_BLOCKS });
    expect(DASHBOARD_NOT_READ).toBe(MONEY_LOAD_FAILED);
  });

  it("the page hands dashboardMoney no error text, so none can reach the screen", () => {
    expect(VIEW).not.toMatch(/\berror\b/);
    expect(PAGE).not.toMatch(/\{moneyError\}/);
  });
});

// ---- the status card ------------------------------------------------------------

describe("the status card is dashboardStatus's", () => {
  it("free, short and held back, as dashboardStatus decides them", () => {
    expect(ready(readyInput()).status).toEqual({
      kind: "free",
      line: "$750.00 free to spend through Nov 30",
      breakdown: keepBreakdown(summary(), picked("pay_card")),
    });
    expect(ready(readyInput()).status).toMatchObject({
      breakdown: {
        spendable: { amount: "$1,200.00" },
        approvedMoves: null,
        keptBack: { amount: "$450.00" },
        result: { amount: "$750.00" },
      },
    });
    expect(ready(readyInput({ nextAction: picked("move_to_checking") })).status).toEqual({
      kind: "short",
      line: "$123.45 short by Nov 30",
      action: { href: "/money", label: "Move $123.45 from savings" },
      breakdown: null,
    });
    const notRead = response({ connections: [ok(1), failed(2)], summary: summary({ coverage: { safeToSpendShowable: false } }) });
    expect(ready(readyInput({ response: notRead })).status).toEqual({ kind: "held_back", line: SAFE_TO_SPEND_BANKS_NOT_READ });
  });

  // Mutation: `s.amountCents ?? 0`, so a computed figure with no amount reads "$0.00".
  it("an amount the engine did not send draws no amount", () => {
    const s = summary();
    const noAmount = summary({ safeToSpend: { ...s.safeToSpend, amountCents: null } });
    const money = ready(readyInput({ response: response({ summary: noAmount }) }));
    expect(money.status).toEqual({ kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER.other });
  });
});

// ---- Reconnect --------------------------------------------------------------------

/*
 * Approval condition 6 / T4. Mutations that turn this block red:
 *   - Reconnect drawn with no bank that needs signing in again
 *   - Reconnect left out while one does, because the status is free
 */
describe("Reconnect sits once, on the update line, while a bank needs signing in again", () => {
  it("no bank needs signing in: no Reconnect, in any state", () => {
    expect(ready(readyInput()).reconnect).toBeNull();
    const notRead = response({ connections: [ok(1), failed(2)], summary: summary({ coverage: { safeToSpendShowable: false } }) });
    const money = ready(readyInput({ response: notRead }));
    expect(money.status.kind).toBe("held_back");
    expect(money.reconnect).toBeNull();
  });

  it("a bank needs signing in: Reconnect, whatever the status, and the status itself carries none", () => {
    const relinkFree = response({ connections: [ok(1), loginRequired(2)] });
    const free = ready(readyInput({ response: relinkFree }));
    expect(free.status.kind).toBe("free");
    expect(free.reconnect).toEqual(DASHBOARD_RECONNECT);
    expect(DASHBOARD_RECONNECT).toEqual({ href: "/money", label: "Reconnect" });

    const relinkHeld = response({
      connections: [ok(1), loginRequired(2)],
      summary: summary({ coverage: { safeToSpendShowable: false } }),
    });
    const held = ready(readyInput({ response: relinkHeld }));
    expect(held.status.kind).toBe("held_back");
    expect(held.reconnect).toEqual(DASHBOARD_RECONNECT);
    expect(JSON.stringify(held.status)).not.toContain("Reconnect");
  });

  // Mutation: the unavailable answer's reconnect set to null.
  it("no bank could be read: Reconnect beside the sentence while a bank needs signing in again, else none", () => {
    const at = (r: ScreenSummaryResponse) =>
      dashboardMoney(
        readyInput({
          response: r,
          view: decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: r }),
        })
      );
    const relink = at(response({ connections: [loginRequired(1), failed(2)], summary: null }));
    expect(relink).toEqual({
      kind: "unavailable",
      line: DASHBOARD_NOT_READ,
      reconnect: DASHBOARD_RECONNECT,
      ...NOT_READ_BLOCKS,
    });
    const noRelink = at(response({ connections: [failed(1)], summary: null }));
    expect(noRelink).toEqual({ kind: "unavailable", line: DASHBOARD_NOT_READ, reconnect: null, ...NOT_READ_BLOCKS });
    // A failed load knows of no bank, so it carries none.
    const failedLoad = dashboardMoney({
      ...readyInput(),
      view: decideBankView({ hasActiveConnection: true, fetchState: "failed", response: response() }),
    });
    expect(failedLoad).toEqual({ kind: "unavailable", line: DASHBOARD_NOT_READ, reconnect: null, ...NOT_READ_BLOCKS });
  });

  it("the page draws the unavailable answer's Reconnect link inside its own branch", () => {
    const block = PAGE.slice(PAGE.indexOf('{money.kind === "unavailable" && ('), PAGE.indexOf('{money.kind === "none" && ('));
    expect(block).toContain("{money.reconnect !== null && (");
    expect(block).toContain("href={money.reconnect.href}");
    expect(block).toContain("{money.reconnect.label}");
  });
});

// ---- the page heading -----------------------------------------------------------

// Mutation: the heading removed, or a second one added to the page's body.
describe("the dashboard body has one heading for screen readers", () => {
  it("one h1, Dashboard, drawn for screen readers only", () => {
    const body = PAGE.slice(PAGE.indexOf("<PageLayout>"), PAGE.indexOf("</PageLayout>"));
    expect(body.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(body).toContain('<h1 className="sr-only">Dashboard</h1>');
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

// ---- Coming up ------------------------------------------------------------------

describe("the charges coming up are counted from today in the zone the request carried", () => {
  it("a charge dated today in that zone is listed; the day before is not", () => {
    // NOW is Nov 18 in Los Angeles and Nov 19 in Seoul.
    const items = [charge("A", "2026-11-18"), charge("B", "2026-11-19")];
    const r = response({ summary: summary({ recurring: { totalMonthlyCents: 3198, items } }) });
    const names = (zone: string) =>
      (ready(readyInput({ response: r, timeZone: zone })).comingUp?.rows ?? []).map((row) => row.name);
    expect(names("America/Los_Angeles")).toEqual(["A", "B"]);
    expect(names("Asia/Seoul")).toEqual(["B"]);
  });

  it("links to the money screen, and says so in a sentence when there are none", () => {
    const money = ready(readyInput());
    expect(money.comingUp.kind === "rows" && money.comingUp.href).toBe("/money");
    expect(money.comingUp.kind === "rows" && money.comingUp.allLabel).toBe("All 1 in Money");
    const none = response({ summary: summary({ recurring: { totalMonthlyCents: 0, items: [] } }) });
    expect(ready(readyInput({ response: none })).comingUp).toEqual({ kind: "line", line: COMING_UP_NONE, link: null });
  });
});

// ---- what the user owns and owes ------------------------------------------------

/*
 * T7. Mutations that turn this block red:
 *   - the number taken from anything but planNetWorth's netCents (what the
 *     user owns alone, say)
 *   - dashboardView adding up accounts itself instead of calling planNetWorth
 */
describe("T7: what the user owns and owes is the plan screen's figure, as one number", () => {
  it("is the plan screen's net total", () => {
    const r = response();
    const worth = planNetWorth(r.connections, ACCOUNTS, r.summary);
    if (worth.kind !== "total") throw new Error("expected a total");
    const money = ready(readyInput({ response: r }));
    // Owns 1,200 + 500, owes 250.
    expect(money.netWorth).toEqual({ kind: "amount", label: "Net worth", amount: "$1,450.00", notCounted: [] });
    expect(worth.netCents).toBe(145000);
  });

  it("an account list that did not fit draws the plan screen's line, never $0", () => {
    const r = response();
    const money = ready(readyInput({ response: r, planAccounts: null }));
    const plan = planScreen({ kind: "loaded", response: r, accounts: null, insights: null }, "UTC").netWorth;
    expect(plan.kind).toBe("lines");
    expect(money.netWorth).toEqual({ kind: "lines", lines: plan.kind === "lines" ? plan.lines : [], notCounted: [] });
    expect(JSON.stringify(money.netWorth)).not.toMatch(DOLLARS);
  });

  it("neither the page nor dashboardView adds anything up", () => {
    expect(VIEW.match(/\bplanNetWorth\(/g) ?? []).toHaveLength(1);
    expect(VIEW.match(/\bnetWorthFigure\(/g) ?? []).toHaveLength(1);
    for (const [file, source] of [["page", PAGE], ["dashboardView", VIEW]] as const) {
      expect(source, file).not.toMatch(/\.reduce\(|\+=|Cents\s*[-+*/]|[-+*/]\s*\w*Cents\b/);
      expect(source, file).not.toMatch(/\bformat\w*\(/);
    }
  });
});
