import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  calendarDayIn,
  comingUp,
  COMING_UP_DEFAULT_DAYS,
  COMING_UP_ROWS,
  formatCentsOrDash,
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  monthlyAmountLabel,
  nameInitial,
  orderRecurringItems,
  NO_CASH_ACCOUNT_HINT,
  parseFinanceSummaryResponse,
  PAYMENT_PENDING_LABEL,
  pickFields,
  recurringDateLine,
  safeToSpendHiddenReason,
  spendableCashTile,
  SUMMARY_RESPONSE_FIELDS,
  type BankView,
  type ScreenSummary,
  type ScreenSummaryResponse,
} from "../bankSummaryView";

/**
 * The summary fields that may be missing, and how the screens draw them.
 * Bodies are written out by hand, so these hold whichever engine computed
 * the figures.
 *
 * Mutations that turn this file red:
 *   - safeToSpend.horizon or .totals, or a recurring item's monthlyCents,
 *     no longer allowed to be null in the field list          -> null fields
 *   - the cash behind safe-to-spend given an amount (or 0) when the figure
 *     was not computed, or `?? 0` anywhere on that path          -> tile
 *   - a missing checking account read as an unknown balance, or the
 *     other way round                                            -> tile
 *   - the cash total drawn for any reason but the one where no bank
 *     reported a recurring charge, or not drawn for that one     -> tile
 *   - an unknown monthly amount drawn as $0.00/mo                 -> items
 *   - a charge outside the safe-to-spend period listed as coming up -> T6
 *   - pickFields passing a field the list does not name, or passing a value
 *     that does not fit                                          -> pickFields
 *   - a hidden figure explained with the wrong reason             -> hidden
 *   - recurring charges drawn unsorted, in the order they arrived, or with
 *     an unknown amount sorted as 0                              -> order
 *   - the order decided by locale, or without a final tie-break  -> order
 *   - a screen drawing recurring charges from anything but the parsed
 *     body, or reordering them itself                            -> order
 *   - a dashboard answer kept for a bank not read, or one missing -> hidden
 *   - a date the engine filled in with today drawn as "Next expected",
 *     or the money screen drawing a line without recurringDateLine -> items
 *   - a payment taken as made still drawn as "Was expected"; a pending
 *     one drawn as a date, or as nothing; a posted transaction that was
 *     not taken as the payment hiding the date                    -> items
 *   - an item without paymentSincePredicted, or with a value the list
 *     does not name, read                                         -> items
 */

function screenSummary(over: {
  safeToSpend?: Partial<ScreenSummary["safeToSpend"]>;
  recurring?: Partial<ScreenSummary["recurring"]>;
  cashBalanceCents?: number | null;
} = {}): ScreenSummary {
  return {
    coverage: { safeToSpendShowable: true },
    cashFlow: { period: { completeness: "complete" } },
    safeToSpend: {
      status: "computed",
      reason: null,
      amountCents: 50000,
      keepCents: 50000,
      horizon: { from: "2026-11-18", to: "2026-11-30", days: 13, rule: "end_of_calendar_month" },
      totals: {
        spendableCashCents: 100000,
        upcomingRecurringCents: 1500,
        reservedCreditCents: 0,
        bufferCents: 2000,
        essentialCents: 6000,
        discretionaryCents: 3000,
        lastYearReserveCents: 0,
        plannedExpensesCents: 0,
        pendingMovesCents: 0,
        cushionFloorCents: 75000,
        nextCycleDeficitCents: 0,
        detectedTransfersCents: 0,
      },
      inputs: {
        cushionFloor: { cents: 75000, source: "default", asOf: null },
        essential: { cents: 6000, days: 13, windowDays: 90 },
        discretionary: { cents: 3000, days: 13, windowDays: 90 },
      },
      ...over.safeToSpend,
    },
    recurring: { totalMonthlyCents: 1500, items: [], ...over.recurring },
    creditUtilization: { accounts: [] },
    cashBalanceCents: over.cashBalanceCents ?? null,
  };
}

function unavailable(reason: string, cashBalanceCents: number | null = null): ScreenSummary {
  return screenSummary({
    safeToSpend: {
      status: "unavailable",
      reason,
      amountCents: null,
      keepCents: null,
      horizon: null,
      totals: null,
      inputs: null,
    },
    cashBalanceCents,
  });
}

function body(summary: ScreenSummary | null): ScreenSummaryResponse {
  return { connections: [], accounts: [], summary };
}

const shown: BankView = { figures: "ready", showSafeToSpend: true, actions: [], missingFrom: [] };
const hidden: BankView = { ...shown, showSafeToSpend: false };

describe("summary fields that may be null", () => {
  it("a summary whose safe-to-spend could not be computed is read, not failed", () => {
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(unavailable("stale_balance")))))).not.toBeNull();
  });

  it("a recurring item with no monthly amount is read, not failed", () => {
    const s = screenSummary({
      recurring: {
        totalMonthlyCents: null,
        items: [
          {
            streamId: "s1",
            label: "Gym",
            monthlyCents: null,
            nextDate: "2026-11-20",
            nextDateAssumedToday: false,
            pastDue: false,
            paymentSincePredicted: null,
          },
        ],
      },
    });
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))))).not.toBeNull();
  });

  it("a horizon rule the screens do not know is a failed read", () => {
    const s = screenSummary({ safeToSpend: { horizon: { to: "2026-11-30", rule: "someday" } } });
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))))).toBeNull();
  });
});

describe("the cash behind safe-to-spend (spendableCashTile)", () => {
  it("is the cash safe-to-spend was computed from", () => {
    expect(spendableCashTile(screenSummary())).toEqual({ kind: "amount", cents: 100000 });
  });

  it("with no connection the zero is true", () => {
    expect(spendableCashTile(null)).toEqual({ kind: "amount", cents: 0 });
  });

  it("no checking account says so, with a hint to link one", () => {
    const tile = spendableCashTile(unavailable("no_cash_account"));
    expect(tile).toEqual({ kind: "no_cash_account" });
    expect(NO_CASH_ACCOUNT_HINT).not.toBe("");
  });

  it("any other reason has no amount", () => {
    for (const reason of ["stale_balance", "null_balance", "history_incomplete", "recurring_unavailable", "x"]) {
      expect(spendableCashTile(unavailable(reason)), reason).toEqual({ kind: "unknown" });
    }
  });

  it("a computed status with no totals is not drawn as an amount", () => {
    expect(spendableCashTile(screenSummary({ safeToSpend: { totals: null } }))).toEqual({ kind: "unknown" });
  });

  // Red if: the reason is not looked at, so a cash total that came with any
  // other reason is drawn; or the total for this reason is not drawn.
  it("a figure held back only because no bank reported a recurring charge shows the cash total", () => {
    const tile = spendableCashTile(unavailable("recurring_empty_unknown", 95000));
    expect(tile).toEqual({ kind: "amount", cents: 95000 });
  });

  it("that reason with no cash total has no amount", () => {
    expect(spendableCashTile(unavailable("recurring_empty_unknown", null))).toEqual({ kind: "unknown" });
  });

  it("a cash total that came with any other reason is not drawn", () => {
    for (const reason of [
      "stale_balance",
      "null_balance",
      "history_incomplete",
      "recurring_unavailable",
      "recurring_amount_unknown",
      "non_usd_present",
      "x",
    ]) {
      expect(spendableCashTile(unavailable(reason, 95000)), reason).toEqual({ kind: "unknown" });
    }
    expect(spendableCashTile(unavailable("no_cash_account", 95000))).toEqual({ kind: "no_cash_account" });
  });

  it("a computed figure shows the cash it was computed from, not the separate total", () => {
    expect(spendableCashTile(screenSummary({ cashBalanceCents: 1 }))).toEqual({ kind: "amount", cents: 100000 });
  });
});

describe("recurring items", () => {
  type Payment = "counted" | "pending" | "unconfirmed" | null;
  const passed = (paymentSincePredicted: Payment) => ({
    nextDate: "2026-11-05",
    nextDateAssumedToday: false,
    paymentSincePredicted,
  });

  it("a date the engine filled in with today is not drawn; an expected date is", () => {
    const none = { paymentSincePredicted: null };
    expect(recurringDateLine({ nextDate: "2026-11-11", nextDateAssumedToday: true, ...none })).toBe("none");
    expect(recurringDateLine({ nextDate: "2026-11-20", nextDateAssumedToday: false, ...none })).toBe("date");
    expect(recurringDateLine({ nextDate: null, nextDateAssumedToday: false, ...none })).toBe("none");
  });

  // Red if: a payment taken as made still reads "Was expected <date>".
  it("a passed date whose payment was taken as made draws no line", () => {
    expect(recurringDateLine(passed("counted"))).toBe("none");
  });

  // Red if: a payment that is only pending is drawn as a date (it would read
  // "Was expected"), or as nothing (it would read as paid).
  it("a passed date with only a pending payment draws the pending label, not the date", () => {
    expect(recurringDateLine(passed("pending"))).toBe("pending");
    expect(PAYMENT_PENDING_LABEL).toBe("Payment pending");
  });

  // Red if: a posted transaction the engine did not take as the payment
  // hides the date, as if the charge had been paid.
  it("a passed date with an unconfirmed payment, or with nothing since, keeps the date", () => {
    expect(recurringDateLine(passed("unconfirmed"))).toBe("date");
    expect(recurringDateLine(passed(null))).toBe("date");
  });

  it("a date the engine filled in, or no date, draws no line whatever the payment says", () => {
    for (const payment of ["counted", "pending", "unconfirmed", null] as Payment[]) {
      expect(
        recurringDateLine({ nextDate: "2026-11-11", nextDateAssumedToday: true, paymentSincePredicted: payment })
      ).toBe("none");
      expect(
        recurringDateLine({ nextDate: null, nextDateAssumedToday: false, paymentSincePredicted: payment })
      ).toBe("none");
    }
  });

  it("an item with a payment value the list does not name is a failed read", () => {
    const s = screenSummary({
      recurring: {
        totalMonthlyCents: 1500,
        items: [
          {
            streamId: "s1",
            label: "Gym",
            monthlyCents: 1500,
            nextDate: "2026-11-05",
            nextDateAssumedToday: false,
            pastDue: true,
            paymentSincePredicted: "maybe",
          } as never,
        ],
      },
    });
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))))).toBeNull();
  });

  it("the item list reads paymentSincePredicted, and no longer paidSincePredicted", () => {
    const item = SUMMARY_RESPONSE_FIELDS.summary.orNull.recurring.items.listOf;
    expect(Object.keys(item).sort()).toEqual([
      "label",
      "monthlyCents",
      "nextDate",
      "nextDateAssumedToday",
      "pastDue",
      "paymentSincePredicted",
      "streamId",
    ]);
  });

  it("an item without paymentSincePredicted is a failed read", () => {
    const s = screenSummary({
      recurring: {
        totalMonthlyCents: 1500,
        items: [
          {
            streamId: "s1",
            label: "Gym",
            monthlyCents: 1500,
            nextDate: "2026-11-05",
            nextDateAssumedToday: false,
            pastDue: true,
          } as never,
        ],
      },
    });
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))))).toBeNull();
  });

  it("the money screen draws a charge's line only through recurringDateLine", () => {
    // The money screen's tabs take every string from moneyView, which writes
    // the line under a recurring charge; the tab only places it.
    const view = readFileSync(
      fileURLToPath(new URL("../../app/money/moneyView.ts", import.meta.url)),
      "utf8"
    );
    const spend = readFileSync(
      fileURLToPath(new URL("../../app/money/SpendTab.tsx", import.meta.url)),
      "utf8"
    );
    expect(view).toContain("const line = recurringDateLine(item);");
    expect(view).toContain('if (line === "pending") return PAYMENT_PENDING_LABEL;');
    expect(view).toContain('if (line === "date" && item.nextDate !== null) {');
    expect(view).toContain("dateLine: recurringRowDateLine(item),");
    expect(spend).toContain("{item.dateLine}");
    for (const [file, source] of [["moneyView", view], ["SpendTab", spend]]) {
      // The pending wording comes from the tested constant, never typed in.
      expect(source, file).not.toContain("Payment pending");
      // Nothing on the screen decides from the payment field itself.
      expect(source, file).not.toMatch(/paymentSincePredicted|paidSincePredicted/);
      expect(source, file).not.toMatch(/recurringDateLine\(item\) ===/);
    }
    // The date line is written in one place only.
    expect(view.match(/Next expected/g) ?? []).toHaveLength(1);
    expect(view.match(/Was expected/g) ?? []).toHaveLength(1);
    expect(spend).not.toMatch(/Next expected|Was expected/);
  });

  it("an item without nextDateAssumedToday is a failed read", () => {
    const s = screenSummary({
      recurring: {
        totalMonthlyCents: 1500,
        items: [
          {
            streamId: "s1",
            label: "Gym",
            monthlyCents: 1500,
            nextDate: "2026-11-20",
            pastDue: false,
            paymentSincePredicted: null,
          } as never,
        ],
      },
    });
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))))).toBeNull();
  });

  it("an unknown monthly amount is a dash, never $0.00", () => {
    expect(formatCentsOrDash(null)).toBe("—");
    expect(formatCentsOrDash(1500)).toBe("$15.00");
  });
});

describe("the safe-to-spend field list", () => {
  // Red if: uncoveredObligationsCents, assumptions or a per-row input is
  // listed, or a total, a horizon field or an aggregate input is dropped.
  it("carries the figure, what it keeps back, every total, the horizon and the aggregate inputs only", () => {
    const safe = SUMMARY_RESPONSE_FIELDS.summary.orNull.safeToSpend;
    expect(Object.keys(safe).sort()).toEqual([
      "amountCents",
      "horizon",
      "inputs",
      "keepCents",
      "reason",
      "status",
      "totals",
    ]);
    expect(Object.keys(safe.totals.orNull).sort()).toEqual([
      "bufferCents",
      "cushionFloorCents",
      "detectedTransfersCents",
      "discretionaryCents",
      "essentialCents",
      "lastYearReserveCents",
      "nextCycleDeficitCents",
      "pendingMovesCents",
      "plannedExpensesCents",
      "reservedCreditCents",
      "spendableCashCents",
      "upcomingRecurringCents",
    ]);
    expect(Object.keys(safe.horizon.orNull).sort()).toEqual(["days", "from", "rule", "to"]);
    expect(Object.keys(safe.inputs.orNull).sort()).toEqual([
      "cushionFloor",
      "discretionary",
      "essential",
    ]);
  });
});

/*
 * T6. The dashboard's charges coming up (comingUp): the period ends at the
 * safe-to-spend horizon, and nothing is added up.
 *
 * Mutations that turn this block red:
 *   - the end-of-period check removed, so a charge after the horizon is listed
 *   - the next income date counted as inside the period, or the month's last
 *     day as outside it
 *   - the 30-day period used while a horizon is known, or none used without one
 *   - a passed, assumed or already-paid date listed
 *   - more than three rows, or rows not in date order
 *   - a total of the amounts carried in the answer
 */
describe("T6: the charges coming up stay inside the figure's period", () => {
  type Item = ScreenSummary["recurring"]["items"][number];
  const item = (id: string, nextDate: string | null, over: Partial<Item> = {}): Item => ({
    streamId: id,
    label: id,
    monthlyCents: 1000,
    nextDate,
    nextDateAssumedToday: false,
    pastDue: false,
    paymentSincePredicted: null,
    ...over,
  });
  const TODAY = "2026-11-18";
  const withItems = (items: Item[], horizon: ScreenSummary["safeToSpend"]["horizon"]) =>
    screenSummary({ recurring: { totalMonthlyCents: 9999, items }, safeToSpend: { horizon } });
  const names = (s: ScreenSummary) => (comingUp(s, TODAY)?.rows ?? []).map((r) => r.name);

  it("month-end horizon: through its last day, not the day after", () => {
    const s = withItems(
      [item("in", "2026-11-25"), item("last", "2026-11-30"), item("after", "2026-12-01")],
      { to: "2026-11-30", rule: "end_of_calendar_month" }
    );
    expect(names(s)).toEqual(["in", "last"]);
  });

  it("next-income horizon: up to the day before the income, not the income day", () => {
    const s = withItems(
      [item("before", "2026-11-19"), item("payday", "2026-11-20"), item("after", "2026-11-21")],
      { to: "2026-11-20", rule: "next_income_date" }
    );
    expect(names(s)).toEqual(["before"]);
  });

  it("no horizon: the next 30 days, counting today", () => {
    const s = withItems(
      [item("today", "2026-11-18"), item("day30", "2026-12-18"), item("day31", "2026-12-19")],
      null
    );
    expect(names(s)).toEqual(["today", "day30"]);
    expect(COMING_UP_DEFAULT_DAYS).toBe(30);
  });

  it("lists only dates the engine expected that have not passed", () => {
    const s = withItems(
      [
        item("yesterday", "2026-11-17"),
        item("pastDue", "2026-11-19", { pastDue: true }),
        item("assumed", "2026-11-19", { nextDateAssumedToday: true }),
        item("paid", "2026-11-19", { paymentSincePredicted: "counted" }),
        item("pending", "2026-11-19", { paymentSincePredicted: "pending" }),
        item("noDate", null),
        item("kept", "2026-11-19"),
      ],
      { to: "2026-11-30", rule: "end_of_calendar_month" }
    );
    expect(names(s)).toEqual(["kept"]);
  });

  it("by date, at most three rows, with the money screen's order on the same day", () => {
    const s = withItems(
      [
        item("d", "2026-11-28"),
        item("b", "2026-11-20", { monthlyCents: 500 }),
        item("a", "2026-11-20", { monthlyCents: 900 }),
        item("c", "2026-11-22"),
      ],
      { to: "2026-11-30", rule: "end_of_calendar_month" }
    );
    const answer = comingUp(s, TODAY);
    expect(answer?.rows.map((r) => r.name)).toEqual(["a", "b", "c"]);
    expect(answer?.rows).toHaveLength(COMING_UP_ROWS);
    expect(COMING_UP_ROWS).toBe(3);
  });

  it("each row is the charge's own first letter, name, date and monthly amount; no total of amounts", () => {
    const s = withItems(
      [item("s1", "2026-11-20", { label: " netflix", monthlyCents: 1549 }), item("s2", "2026-11-21", { label: "Gym", monthlyCents: null })],
      { to: "2026-11-30", rule: "end_of_calendar_month" }
    );
    expect(comingUp(s, TODAY)).toEqual({
      rows: [
        { key: "s1", initial: "N", name: " netflix", date: "Nov 20", amount: "$15.49 a month" },
        { key: "s2", initial: "G", name: "Gym", date: "Nov 21", amount: "Amount unknown" },
      ],
      total: 2,
      allLabel: "All 2 in Money",
    });
    expect(monthlyAmountLabel(1549)).toBe("$15.49 a month");
    expect(monthlyAmountLabel(null)).toBe("Amount unknown");
  });

  it("nothing in the period: no block", () => {
    const s = withItems([item("later", "2026-12-15")], { to: "2026-11-30", rule: "end_of_calendar_month" });
    expect(comingUp(s, TODAY)).toBeNull();
  });

  it("today is the calendar day in the zone given, UTC when the zone is unknown", () => {
    const at = new Date("2026-11-18T15:00:00Z");
    expect(calendarDayIn(at, "America/Los_Angeles")).toBe("2026-11-18");
    expect(calendarDayIn(at, "Asia/Seoul")).toBe("2026-11-19");
    expect(calendarDayIn(at, null)).toBe("2026-11-18");
    expect(calendarDayIn(at, "Not/AZone")).toBe("2026-11-18");
  });

  it("a name's first letter keeps a surrogate pair whole", () => {
    expect(nameInitial("\u{1D400}bc")).toBe("\u{1D400}");
    expect(nameInitial("  ")).toBe("?");
  });
});

describe("why safe-to-spend is not shown", () => {
  it("a shown, computed figure has no reason", () => {
    expect(safeToSpendHiddenReason(shown, screenSummary())).toBeNull();
  });

  it("a bank that was not read comes first", () => {
    const view: BankView = {
      ...hidden,
      actions: [{ kind: "retry", itemId: "i", institutionName: "Bank" }],
    };
    expect(safeToSpendHiddenReason(view, unavailable("stale_balance"))).toBe("banks_not_read");
  });

  it("each unavailable reason maps to its explanation", () => {
    const cases: Array<[string, string]> = [
      ["no_cash_account", "no_cash_account"],
      ["no_spendable_balance", "no_cash_account"],
      ["null_balance", "balance_unknown"],
      ["stale_balance", "balance_unknown"],
      ["recurring_unavailable", "recurring_unknown"],
      ["recurring_empty_unknown", "recurring_unknown"],
      ["recurring_amount_unknown", "recurring_unknown"],
      ["history_incomplete", "history_incomplete"],
      ["insufficient_buffer_windows", "pay_cycles_short"],
      ["no_income_cycle", "payday_unconfirmed"],
      ["non_usd_present", "other"],
    ];
    for (const [reason, expected] of cases) {
      expect(safeToSpendHiddenReason(hidden, unavailable(reason)), reason).toBe(expected);
    }
  });

  it("a computed figure hidden because recurring charges are unknown says so", () => {
    const s = screenSummary({ recurring: { totalMonthlyCents: null, items: [] } });
    expect(safeToSpendHiddenReason(hidden, s)).toBe("recurring_unknown");
  });

  it("every reason the dashboard answers from the table has an answer; a bank not read is not one", () => {
    expect(Object.keys(HIDDEN_SAFE_TO_SPEND_ANSWER).sort()).toEqual(
      [
        "balance_unknown",
        "history_incomplete",
        "no_cash_account",
        "other",
        "pay_cycles_short",
        "payday_unconfirmed",
        "recurring_unknown",
      ]
    );
    for (const key of Object.keys(HIDDEN_SAFE_TO_SPEND_ANSWER)) {
      expect(HIDDEN_SAFE_TO_SPEND_ANSWER[key as keyof typeof HIDDEN_SAFE_TO_SPEND_ANSWER]).not.toBe("");
    }
  });
});

describe("the order recurring charges are drawn in", () => {
  type Item = ScreenSummary["recurring"]["items"][number];
  const item = (streamId: string, label: string, monthlyCents: number | null): Item => ({
    streamId,
    label,
    monthlyCents,
    nextDate: "2026-11-20",
    nextDateAssumedToday: false,
    pastDue: false,
    paymentSincePredicted: null,
  });
  // The engine sends its items by stream id; none of these is in the drawn order.
  const fromEngine = [
    item("a-gym", "Gym", 4000),
    item("b-unknown", "Alarm", null),
    item("c-zero", "Zero plan", 0),
    item("d-tv", "Streaming", 1549),
    item("e-tv2", "Streaming", 1549),
    item("f-big", "Rent share", 90000),
    item("g-unknown", "Alarm", null),
    item("h-cloud", "Cloud", 1549),
  ];
  const drawn = [
    "f-big", // largest amount first
    "a-gym",
    "h-cloud", // equal amounts: by label, "Cloud" before "Streaming"
    "d-tv", // equal amount and label: by stream id
    "e-tv2",
    "c-zero", // a known 0 is still a known amount
    "b-unknown", // no known amount: after every known one, then label, then id
    "g-unknown",
  ];

  it("largest monthly amount first, unknown amounts last, then label, then stream id", () => {
    expect(orderRecurringItems(fromEngine).map((i) => i.streamId)).toEqual(drawn);
  });

  it("the same charges in any arrival order are drawn in the same order", () => {
    expect(orderRecurringItems(fromEngine.slice().reverse()).map((i) => i.streamId)).toEqual(drawn);
  });

  it("labels compare by code unit, not by locale", () => {
    const order = orderRecurringItems([item("1", "b", 100), item("2", "B", 100), item("3", "a", 100)]);
    expect(order.map((i) => i.label)).toEqual(["B", "a", "b"]);
  });

  it("does not change the list it is given", () => {
    const input = fromEngine.slice();
    orderRecurringItems(input);
    expect(input).toEqual(fromEngine);
  });

  it("a parsed summary carries its recurring charges in that order", () => {
    const s = screenSummary({ recurring: { totalMonthlyCents: null, items: fromEngine } });
    const parsed = parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body(s))));
    expect(parsed?.summary?.recurring.items.map((i) => i.streamId)).toEqual(drawn);
  });

  // Red if: a screen draws recurring charges from anything but the parsed
  // body, or puts them in another order on its own; or the dashboard reads
  // the charges itself instead of drawing comingUp's rows (the full list
  // lives on the money screen).
  it("the money screen draws recurring charges only from the parsed body, in its order, and the dashboard only comingUp's rows", () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    for (const page of ["../../app/dashboard/page.tsx", "../../app/money/page.tsx"]) {
      expect(read(page), page).toContain("parseFinanceSummaryResponse(");
    }
    for (const file of ["../../app/dashboard/page.tsx", "../../app/dashboard/dashboardView.ts"]) {
      expect(read(file), file).not.toMatch(/\.recurring\b|orderRecurringItems|\.sort\(/);
    }
    expect(read("../../app/dashboard/dashboardView.ts").match(/\bcomingUp\(/g) ?? []).toHaveLength(1);
    expect(read("../../app/dashboard/page.tsx")).toContain("{money.comingUp.rows.map((row) => (");
    // The money screen: moneyView maps the parsed summary's items as they
    // came, and the spend tab draws that list as it is given.
    const view = read("../../app/money/moneyView.ts");
    const spend = read("../../app/money/SpendTab.tsx");
    expect(view).toContain("const recurring = summary.recurring;");
    expect(view).toContain("items: recurring.items.map(");
    for (const [file, source] of [["moneyView", view], ["SpendTab", spend]]) {
      expect(source, file).not.toMatch(/items[^\n]*\.(?:sort|reverse)\(/);
    }
    expect(spend).toContain("recurring.items.map((item) => (");
  });
});

describe("pickFields", () => {
  it("keeps exactly the listed fields, at every depth", () => {
    const source = JSON.parse(JSON.stringify(body(screenSummary()))) as Record<string, unknown>;
    source.inputHash = "abc";
    (source.summary as Record<string, unknown>).inputHash = "def";
    ((source.summary as Record<string, Record<string, unknown>>).safeToSpend).uncoveredObligationsCents = 1;
    const picked = pickFields(SUMMARY_RESPONSE_FIELDS, source);
    expect(picked.ok).toBe(true);
    if (!picked.ok) return;
    expect(picked.value).toEqual(body(screenSummary()));
    expect(JSON.stringify(picked.value)).not.toContain("inputHash");
    expect(JSON.stringify(picked.value)).not.toContain("uncoveredObligationsCents");
  });

  it("a value that does not fit is refused, not passed on", () => {
    const source = JSON.parse(JSON.stringify(body(screenSummary()))) as {
      summary: { safeToSpend: { status: string } };
    };
    source.summary.safeToSpend.status = "maybe";
    expect(pickFields(SUMMARY_RESPONSE_FIELDS, source)).toEqual({ ok: false });
  });

  it("null passes only where the list allows it", () => {
    expect(pickFields(SUMMARY_RESPONSE_FIELDS, body(null))).toEqual({ ok: true, value: body(null) });
    expect(pickFields({ a: "number" }, { a: null })).toEqual({ ok: false });
  });
});
