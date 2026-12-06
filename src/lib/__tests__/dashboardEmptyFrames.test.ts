import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { type PlanAccount } from "../planView";
import { spendTab } from "../../app/money/moneyView";
import {
  comingUpEmpty,
  decideBankView,
  missingBanksNote,
  type BankView,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "../bankSummaryView";
import {
  COMING_UP_NO_CONNECTION,
  COMING_UP_NONE,
  DASHBOARD_NO_CONNECTION,
  NET_WORTH_NO_CONNECTION,
  COMING_UP_NOT_SOON,
  COMING_UP_UNKNOWN,
  NET_WORTH_BANKS_NOT_READ,
  NET_WORTH_NONE_COUNTED,
  comingUpMissingNote,
  dashboardMoney,
  type DashboardInput,
  type DashboardMoney,
} from "../../app/dashboard/dashboardView";

/**
 * The dashboard keeps every block's frame and title when it has no data, and
 * an empty block says what is missing (DESIGN.md, Screen rules).
 *
 * dashboardMoney is executed; the page is a client file with no DOM here, so
 * where it draws the frames is held by source probes.
 *
 * Mutations that turn this file red:
 *   - a state's answer without its Coming up or Net worth block, or a block
 *     left blank in any state but loading, or given a sentence while loading
 *                                                          -> "every state"
 *   - a Coming up or Net worth frame drawn only for some kinds (wrapped in a
 *     `money.kind` condition again), its title dropped or drawn only with
 *     data, or the frame given a background beside its border -> "frames"
 *   - the status card's place drawn without its surface frame in the
 *     loading, failed or no-bank state                     -> "frames"
 *   - "unknown" and "none" of the recurring charges given the same sentence,
 *     or told apart by anything but the recurring total and the list
 *                                                          -> "Coming up"
 *   - a Net worth figure with nothing to draw dropped from the screen, its
 *     Not counted lines dropped, or no account to count and banks not read
 *     given the same sentence                              -> "Net worth"
 *   - the two block titles given different classes, or a title muted
 *                                                          -> "layout"
 *   - the Coming up sentence and the Net worth lines given different
 *     classes, or either not muted                         -> "layout"
 *   - a link that ends a frame losing its 44px height or its negative
 *     bottom margin, or the Reconnect link beside the failed-load sentence
 *     losing its height or its margin above and below      -> "layout"
 *   - the update line taken out of the status card's wrapper, or a gap
 *     put between them, or the row's 44px height dropped   -> "layout"
 *   - comingUpEmpty answering "none" (or anything but not_soon) for charges
 *     that are only past due, only without a date, or only pending or paid,
 *     or the not_soon sentence naming a period or a time the screen does not
 *     show                                                 -> "not listed"
 *   - the Coming up block drawing no note, or its own text, when a bank was
 *     not read: under rows, under the none, unknown or not_soon sentence; a
 *     note drawn in a state other than ready, or when every bank was read;
 *     the note drawn after the frame-end link, or in only one branch; a
 *     rule that differs from Money's spend tab           -> "missing banks"
 *   - a no-bank block sentence that asks to connect a bank again (starts
 *     with "Connect a bank" like the status card), the two blocks given
 *     different sentences, or the status card's sentence or link changed
 *                                                          -> "no bank"
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

/** Comments removed, so assertions are about code and not about prose. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const PAGE = code(read("../../app/dashboard/page.tsx"));

// ---- fixtures -------------------------------------------------------------------

type Connection = ScreenSummaryResponse["connections"][number];
const ok = (n: number): Connection => ({
  itemId: `item-${n}`,
  institutionName: `Bank ${n}`,
  status: "ok",
  lastSuccessfulUpdate: "2026-11-17T05:00:00Z",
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
  planAccount({ accountId: "chk", name: "Checking", currentCents: 120000 }),
  planAccount({ accountId: "visa", name: "Visa", type: "credit", subtype: "credit card", currentCents: 25000 }),
];
const EURO = planAccount({ accountId: "eur", name: "Euro Savings", currency: "EUR", currentCents: 5000 });

type Item = ScreenSummary["recurring"]["items"][number];
const charge = (id: string, nextDate: string | null): Item => ({
  streamId: id,
  label: id,
  monthlyCents: 1599,
  nextDate,
  nextDateAssumedToday: false,
  pastDue: false,
  paymentSincePredicted: null,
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
  return { connections: [ok(1)], accounts: [], summary: summary(), ...over };
}

const NOW = new Date("2026-11-18T15:00:00Z");

function input(over: Partial<DashboardInput> = {}): DashboardInput {
  const r = over.response ?? response();
  return {
    view: decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: r }),
    response: r,
    planAccounts: ACCOUNTS,
    nextAction: null,
    timeZone: "UTC",
    now: NOW,
    ...over,
  };
}

function ready(i: DashboardInput): Extract<DashboardMoney, { kind: "ready" }> {
  const money = dashboardMoney(i);
  if (money.kind !== "ready") throw new Error(`expected ready, got ${money.kind}`);
  return money;
}

// ---- every state ----------------------------------------------------------------

describe("every state: the Coming up and Net worth blocks are answered", () => {
  const stale = response();
  const states: Array<[string, BankView, DashboardMoney["kind"]]> = [
    ["no bank connected", decideBankView({ hasActiveConnection: false, fetchState: "idle", response: stale }), "none"],
    ["loading", decideBankView({ hasActiveConnection: true, fetchState: "loading", response: stale }), "loading"],
    ["failed load", decideBankView({ hasActiveConnection: true, fetchState: "failed", response: stale }), "unavailable"],
    [
      "no bank read",
      decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: response({ summary: null }) }),
      "unavailable",
    ],
    ["ready", decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: stale }), "ready"],
  ];

  it.each(states)("%s: both blocks are present; blank only while loading, else something to draw", (_l, view, kind) => {
    const money = dashboardMoney({ ...input(), view, response: stale });
    expect(money.kind).toBe(kind);
    expect(money.comingUp).toBeDefined();
    expect(money.netWorth).toBeDefined();
    if (kind === "loading") {
      expect(money.comingUp).toEqual({ kind: "blank" });
      expect(money.netWorth).toEqual({ kind: "blank" });
      return;
    }
    expect(money.comingUp.kind).not.toBe("blank");
    expect(money.netWorth.kind).not.toBe("blank");
    if (money.comingUp.kind === "line") expect(money.comingUp.line.trim()).not.toBe("");
    if (money.netWorth.kind === "lines") {
      expect(money.netWorth.lines.length).toBeGreaterThan(0);
      for (const line of money.netWorth.lines) expect(line.trim()).not.toBe("");
    }
  });

  it("no bank connected and a failed load say different things in each block", () => {
    const none = dashboardMoney({ ...input(), view: states[0][1], response: null });
    const failedLoad = dashboardMoney({ ...input(), view: states[2][1], response: null });
    expect(none.comingUp).not.toEqual(failedLoad.comingUp);
    expect(none.netWorth).not.toEqual(failedLoad.netWorth);
  });
});

// ---- the page's frames ----------------------------------------------------------

describe("frames: drawn in every state, with their titles", () => {
  const JSX = PAGE.slice(PAGE.indexOf("<PageLayout>"), PAGE.indexOf("</PageLayout>"));
  const constant = (name: string) => {
    const m = new RegExp(`const ${name} = "([^"]*)";`).exec(PAGE);
    if (!m) throw new Error(`dashboard/page.tsx: could not read ${name}`);
    return m[1].split(/\s+/);
  };

  it("the block frame is one line border and no background; the status frame the surface and no border", () => {
    const block = constant("BLOCK_FRAME");
    expect(block).toEqual(expect.arrayContaining(["rounded-ui-lg", "border", "border-ui-line"]));
    expect(block.filter((c) => c.startsWith("bg-"))).toEqual([]);
    const status = constant("STATUS_FRAME");
    expect(status).toEqual(expect.arrayContaining(["rounded-ui-lg", "bg-ui-surface"]));
    expect(status.filter((c) => c.startsWith("border"))).toEqual([]);
  });

  it("each frame opens with its title, outside every kind branch, and the household card follows", () => {
    const comingAt = JSX.search(/<div className=\{BLOCK_FRAME\}>\s*<h2 className="[^"]*">\{COMING_UP_TITLE\}<\/h2>/);
    const worthAt = JSX.search(/<div className=\{BLOCK_FRAME\}>\s*<h2 className="[^"]*">\{NET_WORTH_TITLE\}<\/h2>/);
    const cardAt = JSX.indexOf("<HouseholdCard />");
    expect(comingAt).toBeGreaterThan(-1);
    expect(worthAt).toBeGreaterThan(comingAt);
    expect(cardAt).toBeGreaterThan(worthAt);
    // Nothing from the start of the frames to the card depends on the kind.
    expect(JSX.slice(comingAt, cardAt)).not.toContain("money.kind");
    // Each title is written once, so it is not also drawn inside a branch.
    expect(JSX.match(/\{COMING_UP_TITLE\}/g) ?? []).toHaveLength(1);
    expect(JSX.match(/\{NET_WORTH_TITLE\}/g) ?? []).toHaveLength(1);
  });

  it("the loading, failed and no-bank sentences sit in the status frame", () => {
    for (const kind of ["loading", "unavailable", "none"]) {
      expect(JSX, kind).toMatch(
        new RegExp(`\\{money\\.kind === "${kind}" && \\(\\s*<div className=\\{(?:STATUS_FRAME|\`\\$\\{STATUS_FRAME\\}[^\`]*\`)\\}>`)
      );
    }
  });

  it("the household card sits in the same line-bordered frame, with no background", () => {
    const CARD = code(read("../../app/dashboard/HouseholdCard.tsx"));
    const root = /return \(\s*<div className="([^"]*)">/.exec(CARD);
    expect(root).not.toBeNull();
    const classes = (root as RegExpExecArray)[1].split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["rounded-ui-lg", "border", "border-ui-line"]));
    expect(classes.filter((c) => c.startsWith("bg-"))).toEqual([]);
  });
});

// ---- Coming up --------------------------------------------------------------------

describe("Coming up: none and not known yet are told apart", () => {
  const at = (recurring: ScreenSummary["recurring"]) =>
    ready(input({ response: response({ summary: summary({ recurring }) }) })).comingUp;

  it("unknown, none and none in the period each have their own sentence", () => {
    const unknown = at({ totalMonthlyCents: null, items: [] });
    const none = at({ totalMonthlyCents: 0, items: [] });
    const later = at({ totalMonthlyCents: 1599, items: [charge("Gym", "2026-12-15")] });
    expect(unknown).toEqual({ kind: "line", line: COMING_UP_UNKNOWN, link: null });
    expect(none).toEqual({ kind: "line", line: COMING_UP_NONE, link: null });
    expect(later).toEqual({ kind: "line", line: COMING_UP_NOT_SOON, link: { href: "/money", label: "All 1 in Money" } });
    expect(new Set([COMING_UP_UNKNOWN, COMING_UP_NONE, COMING_UP_NOT_SOON]).size).toBe(3);
  });

  it("an unknown total is unknown even with charges listed, as on the money screen's spend tab", () => {
    expect(comingUpEmpty(summary({ recurring: { totalMonthlyCents: null, items: [charge("Gym", null)] } }))).toEqual({
      kind: "unknown",
    });
    expect(comingUpEmpty(summary({ recurring: { totalMonthlyCents: 0, items: [] } }))).toEqual({ kind: "none" });
  });

  it("charges in the period are still listed as rows", () => {
    expect(at({ totalMonthlyCents: 1599, items: [charge("Netflix", "2026-11-20")] }).kind).toBe("rows");
  });
});

describe("not listed: the not_soon sentence holds whatever kept the charges out", () => {
  const notSoon = { kind: "line", line: COMING_UP_NOT_SOON, link: { href: "/money", label: "All 1 in Money" } };
  const only = (item: Item) => {
    const s = summary({ recurring: { totalMonthlyCents: 1599, items: [item] } });
    return { empty: comingUpEmpty(s), block: ready(input({ response: response({ summary: s }) })).comingUp };
  };

  it.each<[string, Item]>([
    ["only past due", { ...charge("Rent", "2026-11-10"), pastDue: true }],
    ["only past due, date not yet reached", { ...charge("Rent", "2026-11-20"), pastDue: true }],
    ["only no date", charge("Gym", null)],
    ["only a date filled in with today", { ...charge("Gym", "2026-11-18"), nextDateAssumedToday: true }],
    ["only a payment pending", { ...charge("Phone", "2026-11-20"), paymentSincePredicted: "pending" }],
    ["only a payment taken as made", { ...charge("Phone", "2026-11-20"), paymentSincePredicted: "counted" }],
    ["only after the period", charge("Gym", "2026-12-15")],
  ])("%s: not_soon, with the not_soon sentence and the link to Money", (_l, item) => {
    const { empty, block } = only(item);
    expect(empty).toEqual({ kind: "not_soon", allLabel: "All 1 in Money" });
    expect(block).toEqual(notSoon);
  });

  it("the sentence names no period and no time the screen may not show", () => {
    expect(COMING_UP_NOT_SOON).toBe("None of your recurring charges has a date coming up soon.");
    expect(COMING_UP_NOT_SOON).not.toMatch(/\bperiod\b|\bthis\b|\bbefore\b|\bexpected\b/i);
  });
});

describe("missing banks: Coming up names the banks not read, as Money does", () => {
  const withBank2Unread = (recurring: ScreenSummary["recurring"]) => {
    const r = response({ connections: [ok(1), failed(2)], summary: summary({ recurring }) });
    const i = input({ response: r });
    return { money: dashboardMoney(i), view: i.view, r };
  };
  const cases: Array<[string, ScreenSummary["recurring"], string]> = [
    ["rows", { totalMonthlyCents: 1599, items: [charge("Netflix", "2026-11-20")] }, "rows"],
    ["none", { totalMonthlyCents: 0, items: [] }, "line"],
    ["unknown", { totalMonthlyCents: null, items: [] }, "line"],
    ["not_soon", { totalMonthlyCents: 1599, items: [charge("Gym", "2026-12-15")] }, "line"],
  ];

  it.each(cases)("%s: Money's own note, from missingBanksNote", (_l, recurring, kind) => {
    const { money, view } = withBank2Unread(recurring);
    expect(money.kind).toBe("ready");
    expect(money.comingUp.kind).toBe(kind);
    expect(comingUpMissingNote(money, view)).toBe(missingBanksNote(view.missingFrom));
    expect(comingUpMissingNote(money, view)).toBe("Doesn't include Bank 2");
  });

  it.each(cases)("%s: the same rule as Money's spend tab, which keeps its note with rows or without", (_l, recurring) => {
    const { money, view, r } = withBank2Unread(recurring);
    const tab = spendTab(view, r, []);
    expect(tab.kind).toBe("ready");
    if (tab.kind === "ready") expect(comingUpMissingNote(money, view)).toBe(tab.value.missingNote);
  });

  it("no note when every bank was read, or in any state but ready", () => {
    const all = input();
    expect(comingUpMissingNote(dashboardMoney(all), all.view)).toBeNull();
    const stale = response({ connections: [ok(1), failed(2)] });
    for (const view of [
      decideBankView({ hasActiveConnection: false, fetchState: "idle", response: stale }),
      decideBankView({ hasActiveConnection: true, fetchState: "loading", response: stale }),
      decideBankView({ hasActiveConnection: true, fetchState: "failed", response: stale }),
      decideBankView({ hasActiveConnection: true, fetchState: "loaded", response: response({ summary: null }) }),
    ]) {
      const money = dashboardMoney({ ...input(), view, response: stale });
      expect(money.kind).not.toBe("ready");
      // A view that names a bank would still give no note outside ready.
      expect(comingUpMissingNote(money, { ...view, missingFrom: ["Bank 2"] })).toBeNull();
    }
  });

  it("the page draws the note in both branches, after the rows or the sentence and before the link", () => {
    const JSX = PAGE.slice(PAGE.indexOf("<PageLayout>"), PAGE.indexOf("</PageLayout>"));
    expect(PAGE).toContain("const comingUpNote = comingUpMissingNote(money, view);");
    const frame = JSX.slice(JSX.indexOf("{COMING_UP_TITLE}"), JSX.indexOf("{NET_WORTH_TITLE}"));
    const note = /\{comingUpNote !== null && \(\s*<p className="[^"]*">\{comingUpNote\}<\/p>\s*\)\}/g;
    expect(frame.match(note) ?? []).toHaveLength(2);
    const rows = frame.slice(frame.indexOf('money.comingUp.kind === "rows"'), frame.indexOf('money.comingUp.kind === "line"'));
    expect(rows.indexOf("</ul>")).toBeLessThan(rows.indexOf("{comingUpNote}"));
    expect(rows.indexOf("{comingUpNote}")).toBeLessThan(rows.indexOf("{money.comingUp.allLabel}"));
    const line = frame.slice(frame.indexOf('money.comingUp.kind === "line"'));
    expect(line.indexOf("{money.comingUp.line}")).toBeLessThan(line.indexOf("{comingUpNote}"));
    expect(line.indexOf("{comingUpNote}")).toBeLessThan(line.indexOf("{money.comingUp.link.label}"));
    // The note's words are Money's: neither file writes them itself.
    expect(PAGE).not.toContain("Doesn't include");
    expect(code(read("../../app/dashboard/dashboardView.ts"))).not.toContain("Doesn't include");
  });
});

describe("no bank: only the status card asks for a bank", () => {
  const none = dashboardMoney({
    ...input(),
    view: decideBankView({ hasActiveConnection: false, fetchState: "idle", response: null }),
    response: null,
  });

  it("the status card keeps its sentence and its link to Money", () => {
    expect(none.kind).toBe("none");
    if (none.kind !== "none") return;
    expect(none.line).toBe(DASHBOARD_NO_CONNECTION);
    expect(DASHBOARD_NO_CONNECTION).toBe("Connect a bank to see what you can spend and what you own and owe.");
    expect(none.link).toEqual({ href: "/money", label: "Go to Money" });
  });

  it("both blocks say the same short sentence, which does not ask again", () => {
    expect(none.comingUp).toEqual({ kind: "line", line: COMING_UP_NO_CONNECTION, link: null });
    expect(none.netWorth).toEqual({ kind: "lines", lines: [NET_WORTH_NO_CONNECTION], notCounted: [] });
    expect(COMING_UP_NO_CONNECTION).toBe("Shows up once a bank is connected.");
    expect(NET_WORTH_NO_CONNECTION).toBe(COMING_UP_NO_CONNECTION);
    for (const line of [COMING_UP_NO_CONNECTION, NET_WORTH_NO_CONNECTION]) {
      expect(line).not.toMatch(/^Connect a bank/);
      expect(line.length).toBeLessThan(DASHBOARD_NO_CONNECTION.length);
    }
  });
});

// ---- Net worth --------------------------------------------------------------------

describe("Net worth: a figure with nothing to draw says why and keeps its Not counted lines", () => {
  it("no account to count: the sentence, then each account left out", () => {
    const money = ready(input({ planAccounts: [EURO] }));
    expect(money.netWorth).toEqual({
      kind: "lines",
      lines: [NET_WORTH_NONE_COUNTED],
      notCounted: ["Not counted: Euro Savings (not in US dollars)"],
    });
  });

  it("only banks not read keep the total back: its own sentence, and the Not counted lines stay", () => {
    const r = response({ connections: [ok(1), failed(2)] });
    const money = ready(input({ response: r, planAccounts: [...ACCOUNTS, EURO] }));
    expect(money.netWorth).toEqual({
      kind: "lines",
      lines: [NET_WORTH_BANKS_NOT_READ],
      notCounted: ["Not counted: Euro Savings (not in US dollars)"],
    });
    expect(NET_WORTH_BANKS_NOT_READ).not.toBe(NET_WORTH_NONE_COUNTED);
  });

  it("the page draws the Not counted lines for every kind with a figure, not only beside an amount", () => {
    const frame = PAGE.slice(PAGE.indexOf("{NET_WORTH_TITLE}"), PAGE.indexOf("<HouseholdCard />"));
    expect(frame).toMatch(/\{money\.netWorth\.kind !== "blank" &&\s*money\.netWorth\.notCounted\.map\(/);
    expect(frame).not.toContain('"hidden"');
  });
});

// ---- layout ---------------------------------------------------------------------

describe("layout: titles, empty sentences, frame-end links and the update line", () => {
  const JSX = PAGE.slice(PAGE.indexOf("<PageLayout>"), PAGE.indexOf("</PageLayout>"));
  const classesOf = (pattern: RegExp, what: string): string[][] => {
    const found = Array.from(JSX.match(new RegExp(pattern.source, "g")) ?? []).map((m) => {
      const c = new RegExp(pattern.source).exec(m);
      if (!c) throw new Error(what);
      return c[1].split(/\s+/).sort();
    });
    expect(found.length, what).toBeGreaterThan(0);
    return found;
  };
  const constant = (name: string) => {
    const m = new RegExp(`const ${name} = "([^"]*)";`).exec(PAGE);
    if (!m) throw new Error(`dashboard/page.tsx: could not read ${name}`);
    return m[1].split(/\s+/);
  };

  it("both block titles carry the same classes, in ink", () => {
    const [coming] = classesOf(/<h2 className="([^"]*)">\{COMING_UP_TITLE\}<\/h2>/, "Coming up title");
    const [worth] = classesOf(/<h2 className="([^"]*)">\{NET_WORTH_TITLE\}<\/h2>/, "Net worth title");
    expect(worth).toEqual(coming);
    expect(coming).toContain("text-ui-ink");
    expect(coming).not.toContain("text-ui-muted");
  });

  it("the sentences saying what is missing carry the same classes, muted", () => {
    const [coming] = classesOf(/<p className="([^"]*)">\{money\.comingUp\.line\}<\/p>/, "Coming up line");
    const [worth] = classesOf(/<p key=\{`\$\{i\}-\$\{line\}`\} className="([^"]*)">\s*\{line\}\s*<\/p>\s*\)\)\}\s*\{money\.netWorth\.kind !== "blank"/, "Net worth lines");
    expect(worth).toEqual(coming);
    expect(coming).toContain("text-ui-muted");
    expect(coming).not.toContain("text-ui-ink");
  });

  it("links that end a frame keep 44px and take the room back under them; the inline Reconnect above and below", () => {
    const end = constant("FRAME_END_LINK");
    expect(end).toEqual(expect.arrayContaining(["min-h-[44px]", "-mb-3", "inline-flex", "items-center"]));
    const inline = constant("INLINE_LINK");
    expect(inline).toEqual(expect.arrayContaining(["min-h-[44px]", "-my-3", "inline-flex", "items-center"]));

    const linkClass = (label: string) => {
      const m = new RegExp(`className=\\{\`([^\`]*)\`\\}\\s*>\\s*\\{${label.replace(/\./g, "\\.")}\\}\\s*</Link>`).exec(JSX);
      if (!m) throw new Error(`no template class before ${label}`);
      return m[1];
    };
    expect(linkClass("money.comingUp.allLabel")).toMatch(/^\$\{FRAME_END_LINK\} /);
    expect(linkClass("money.comingUp.link.label")).toMatch(/^\$\{FRAME_END_LINK\} /);
    expect(linkClass("money.link.label")).toMatch(/\$\{FRAME_END_LINK\} /);
    const unavailable = JSX.slice(JSX.indexOf('{money.kind === "unavailable" && ('), JSX.indexOf('{money.kind === "none" && ('));
    expect(unavailable).toMatch(/className=\{`\$\{INLINE_LINK\} [^`]*`\}\s*>\s*\{money\.reconnect\.label\}/);
  });

  it("the update line shares one gapless wrapper with the status card and keeps its 44px row", () => {
    const m = /\{money\.kind === "ready" && \(\s*<div className="([^"]*)">([\s\S]*?)<StatusCard status=\{money\.status\} onFloorSaved=\{fetchLiveMoneyData\} \/>\s*<\/div>\s*\)\}/.exec(JSX);
    expect(m).not.toBeNull();
    const [, wrapper, inside] = m as RegExpExecArray;
    expect(wrapper.split(/\s+/)).toEqual(["flex", "flex-col"]);
    expect(inside).toContain("{money.updated}");
    expect(inside).toContain("{money.reconnect.label}");
    const row = /<div className="([^"]*)">\s*\{money\.updated !== null/.exec(inside);
    expect(row).not.toBeNull();
    expect((row as RegExpExecArray)[1].split(/\s+/)).toContain("min-h-[44px]");
    // The update line appears once: nothing outside the wrapper draws it.
    expect(JSX.match(/\{money\.updated\}/g) ?? []).toHaveLength(1);
    // The section's gap between blocks is unchanged.
    expect(JSX).toMatch(/<section className="flex flex-col gap-10 font-ui">/);
  });
});
