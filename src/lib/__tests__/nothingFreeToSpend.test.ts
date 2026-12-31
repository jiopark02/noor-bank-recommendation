import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dashboardStatus,
  formatCents,
  type BankView,
  type DashboardStatus,
  type ScreenNextAction,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "../bankSummaryView";
import { buildOwnAggregatesBlock, renderOwnAggregateLines, type OwnAggregatesState } from "../plaidChatContext";
import { NOTHING_FREE_NOT_BROKEN_DOWN, PARTS_NOT_SENT, nextCycle } from "../../app/plan/planSheet";

/**
 * A safe-to-spend figure below 0 with no shortfall pick, executed through the
 * status card, the plan's cells and the chat block: each says nothing is free
 * to spend, and none gives the size or an amount the size could be worked out
 * from. The status card is rendered to markup, closed and opened.
 *
 * Mutations and the tests each one turns red:
 *   the size, or a line of the breakdown, drawn anywhere on the card  -> N1, N2
 *   "until" and "through" swapped                                     -> N1, N3
 *   the card given the danger colour                                  -> N2
 *   the safety floor's line or its choice dropped                     -> N2, N4
 *   a choice drawn when the summary sent no floor in use              -> N2
 *   the choice given another save callback                            -> N4
 *   the plan's cells listing parts, or saying they were not sent      -> N3
 *   the size put back in the chat line, or its meaning reworded       -> N5
 */

const hooks = vi.hoisted(() => ({ openNext: false, bare: false, save: vi.fn() }));

// `openNext` makes the next useState answer true: the card's own "open" is the
// first state read when it renders. `bare` lets a component be called as a
// plain function, so a press can be made without a browser.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (hooks.bare) return [initial, () => {}];
      if (hooks.openNext) {
        hooks.openNext = false;
        return [true, () => {}];
      }
      return actual.useState(initial);
    },
    useRef: (initial: unknown) => (hooks.bare ? { current: initial } : actual.useRef(initial)),
    useEffect: (...args: Parameters<typeof actual.useEffect>) => {
      if (!hooks.bare) actual.useEffect(...args);
    },
  };
});
vi.mock("@/lib/supabase-browser", () => ({ readSession: vi.fn() }));
vi.mock("@/lib/safetyFloorClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../safetyFloorClient")>()),
  saveSafetyFloor: hooks.save,
}));

import StatusCard from "../../app/dashboard/StatusCard";
import SafetyFloorPicker from "../../app/dashboard/SafetyFloorPicker";

type Rule = "next_income_date" | "end_of_calendar_month";
type Floor = { cents: number; source: "user" | "default"; asOf: string | null };

const PENDING = 10_007;
const SPENDABLE = 250_013;
const USER_FLOOR: Floor = { cents: 400_000, source: "user", asOf: null };
const DEFAULT_FLOOR: Floor = { cents: 75_000, source: "default", asOf: null };

function summary(amountCents: number, rule: Rule, floor: Floor | null): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents,
      keepCents: SPENDABLE - PENDING - amountCents,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule },
      totals: {
        spendableCashCents: SPENDABLE,
        upcomingRecurringCents: 41_111,
        reservedCreditCents: 25_222,
        bufferCents: 10_333,
        essentialCents: 30_444,
        discretionaryCents: 20_555,
        lastYearReserveCents: 3_666,
        plannedExpensesCents: 7_777,
        pendingMovesCents: PENDING,
        cushionFloorCents: floor === null ? 75_000 : floor.cents,
        nextCycleDeficitCents: 8_888,
        detectedTransfersCents: 9_999,
      },
      inputs:
        floor === null
          ? null
          : {
              cushionFloor: floor,
              essential: { cents: 30_444, days: 13, windowDays: 90 },
              discretionary: { cents: 20_555, days: 13, windowDays: 90 },
            },
    },
    recurring: { totalMonthlyCents: 4_321, items: [] },
    creditUtilization: { accounts: [] },
    cashBalanceCents: null,
  };
}

const READY: BankView = { figures: "ready", showSafeToSpend: true, actions: [], missingFrom: [] };

/** Every pick that is not a shortfall in checking with an amount above 0. */
const PICKS: Array<ScreenNextAction | null> = [
  null,
  { reason: "nothing_to_do", pick: null },
  { reason: "best", pick: { kind: "pay_card", amountCents: 6_543 } },
  { reason: "best", pick: { kind: "move_to_emergency", amountCents: 6_543 } },
  { reason: "best", pick: { kind: "cover_bills", amountCents: 0 } },
  { reason: "best", pick: { kind: "move_to_checking", amountCents: null } },
];

const CASES: Array<{ amountCents: number; rule: Rule; word: string; floor: Floor | null }> = [];
for (const amountCents of [-1, -123_456_789]) {
  for (const [rule, word] of [["next_income_date", "until"], ["end_of_calendar_month", "through"]] as const) {
    for (const floor of [USER_FLOOR, DEFAULT_FLOOR, null]) CASES.push({ amountCents, rule, word, floor });
  }
}

const dollarsIn = (text: string): string[] => text.match(/\$[\d,]+(?:\.\d+)?/g) ?? [];

/** The size, and every amount it could be worked out from, as the screens would write them. */
function telling(s: ScreenSummary): string[] {
  const { cushionFloorCents: _floor, ...rest } = s.safeToSpend.totals!;
  return [s.safeToSpend.amountCents!, s.safeToSpend.keepCents!, ...Object.values(rest)].map((c) =>
    formatCents(Math.abs(c))
  );
}

function nothing(s: ScreenSummary, next: ScreenNextAction | null = null): Extract<DashboardStatus, { kind: "nothing" }> {
  const status = dashboardStatus(READY, s, next);
  if (status.kind !== "nothing") throw new Error(`expected nothing free to spend, got ${status.kind}`);
  return status;
}

function markup(status: DashboardStatus, open: boolean): string {
  hooks.openNext = open;
  return renderToStaticMarkup(createElement(StatusCard, { status, onFloorSaved: async () => true }));
}

beforeEach(() => {
  hooks.openNext = false;
  hooks.bare = false;
  hooks.save.mockReset();
});

describe("nothing free to spend", () => {
  it("N1 the status is one sentence with no amount, and the only amount beside it is the floor", () => {
    for (const { amountCents, rule, word, floor } of CASES) {
      const s = summary(amountCents, rule, floor);
      for (const next of PICKS) {
        expect(dashboardStatus(READY, s, next)).toEqual({
          kind: "nothing",
          line: `Nothing free to spend ${word} Nov 30`,
          floor:
            floor === null
              ? null
              : {
                  line: {
                    label: "Safety floor",
                    cents: floor.cents,
                    amount: formatCents(floor.cents),
                    floor: { cents: floor.cents, source: floor.source },
                  },
                  // Handed to the choice of floor to compare with; N2 holds that it is not drawn.
                  spendableCents: SPENDABLE,
                },
        });
      }
    }
  });

  it("N2 the card, closed and open, draws no telling amount, and the choice of floor when there is one", () => {
    for (const { amountCents, rule, word, floor } of CASES) {
      const s = summary(amountCents, rule, floor);
      const closed = markup(nothing(s), false);
      const open = markup(nothing(s), true);
      expect(closed).toContain(`Nothing free to spend ${word} Nov 30`);
      expect(dollarsIn(closed)).toEqual([]);
      // The floor's own amount, then the fixed labels of the choice; nothing else.
      expect(dollarsIn(open)).toEqual(
        floor === null ? [] : [formatCents(floor.cents), "$500", "$750", "$1,000"]
      );
      for (const amount of telling(s)) expect(open).not.toContain(amount);
      expect(open).not.toContain(String(SPENDABLE));
      expect(open).not.toMatch(/Spendable cash|Kept back|Moves you|Short by|Free to spend|rounded on its own/);
      expect(open.includes('aria-label="Safety floor"')).toBe(floor !== null);
      expect(closed.includes("<button")).toBe(floor !== null);
      for (const html of [closed, open]) {
        expect(html).toMatch(/^<div class="rounded-ui-lg bg-ui-surface">/);
        expect(html).toContain("rounded-full bg-ui-chart2");
        expect(html).not.toContain("danger");
      }
    }
  });

  it("N3 the plan's cells say it in words, with the dashboard's own line", () => {
    expect(NOTHING_FREE_NOT_BROKEN_DOWN).toBe(
      "There's nothing free to spend in this stretch, so it isn't broken down here."
    );
    for (const { amountCents, rule, word, floor } of CASES) {
      const s = summary(amountCents, rule, floor);
      const response = {
        connections: [{ itemId: "item-1", institutionName: "Bank 1", status: "ok", lastSuccessfulUpdate: null }],
        accounts: [],
        summary: s,
      } as ScreenSummaryResponse;
      for (const next of PICKS) {
        const cycle = nextCycle(response, next);
        expect(cycle.goingOut).toEqual({ kind: "line", line: NOTHING_FREE_NOT_BROKEN_DOWN });
        expect(cycle.leftOver).toEqual({ kind: "line", line: `Nothing free to spend ${word} Nov 30` });
        const all = JSON.stringify(cycle);
        expect(all).not.toContain("$");
        expect(all).not.toContain("cents");
        expect(all).not.toContain(PARTS_NOT_SENT);
      }
    }
  });

  it("N4 choosing a lower floor from this state saves it, then reads the figures again through the card's callback", async () => {
    const status = nothing(summary(-123_456_789, "end_of_calendar_month", USER_FLOOR));
    const onFloorSaved = vi.fn(async (_mode: "quiet") => true);
    hooks.save.mockResolvedValue("saved");

    // The picker the opened card draws, with the props the card gave it.
    hooks.bare = true;
    const picker = find(expand(StatusCard, { status, onFloorSaved }, true), (e) => e.type === SafetyFloorPicker);
    expect(picker.props).toMatchObject({ floor: { cents: 400_000, source: "user" }, spendableCents: SPENDABLE });
    expect(picker.props.onSaved).toBe(onFloorSaved);

    const press = find(
      (SafetyFloorPicker as unknown as (props: unknown) => ReactNode)(picker.props),
      (e) => e.type === "button" && e.props.children === "$500"
    );
    (press.props.onClick as () => void)();
    await vi.waitFor(() => expect(onFloorSaved).toHaveBeenCalledTimes(1));
    expect(onFloorSaved).toHaveBeenCalledWith("quiet");
    expect(hooks.save).toHaveBeenCalledTimes(1);
    expect(hooks.save.mock.calls[0][2]).toBe(50_000);
  });

  it("N5 the chat line and its meaning, word for word, with no size", () => {
    const state = (amountCents: number, until: string | null): OwnAggregatesState => ({
      average: { value: null, reason: "unavailable" },
      months: { value: null, reason: "unavailable" },
      safeToSpend: { value: { amountCents, until }, reason: null },
      recurring: { value: null, reason: "unavailable" },
    });
    for (const amountCents of [-1, -123_456_789]) {
      for (const until of ["2026-11-30", null]) {
        const s = state(amountCents, until);
        expect(renderOwnAggregateLines(s)[2]).toBe(
          until === null ? "Safe to spend: nothing" : "Safe to spend: nothing until 2026-11-30"
        );
        const block = buildOwnAggregatesBlock(s);
        // No other figure is in this block, so no amount at all may be.
        expect(block).not.toContain("$");
        expect(block).not.toMatch(/short by/i);
        expect(block).toContain(
          "Safe to spend: nothing means no money is free to spend until the date shown; it does not by itself " +
            "mean the user cannot pay their bills. The size is not given, so never state, work out or estimate one."
        );
      }
    }
  });
});

// ---- a component's elements, without a browser --------------------------------------

interface Element {
  type: unknown;
  props: Record<string, unknown>;
}

/** Every element under a node, in order; plain function components other than the picker are called. */
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const e = node as unknown as Element;
  if (typeof e.type === "function" && e.type !== SafetyFloorPicker) {
    return elements((e.type as (props: unknown) => ReactNode)(e.props));
  }
  return [e, ...elements(e.props.children as ReactNode)];
}

/** The card's node with its "open" state as given. */
function expand(component: unknown, props: unknown, open: boolean): ReactNode {
  hooks.bare = false;
  hooks.openNext = open;
  const node = (component as (props: unknown) => ReactNode)(props);
  hooks.bare = true;
  return node;
}

function find(node: ReactNode, match: (e: Element) => boolean): Element {
  const found = elements(node).filter(match);
  expect(found).toHaveLength(1);
  return found[0];
}
