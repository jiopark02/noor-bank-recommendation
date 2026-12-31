import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { analyzeCashFlow, ENGINE_VERSION } from "@sungwon0162/cf-engine";
import {
  ENGINE_INPUT_ERROR_CODES,
  EngineContractBreach,
  bankWindow,
  engineInputErrorCodeOf,
  engineProfileOf,
  readBankData,
  runCashFlowEngine,
  runCashFlowEngineForChat,
  runCashFlowEngineWithInsights,
  summaryConnections,
  toDisplayAccount,
  toPackageInput,
  type EngineInputDates,
  type PlaidReadCalls,
  type StoredConnectionRow,
} from "../plaidEngineAdapter";
import {
  banksNotRead,
  creditUsedCents,
  dashboardStatus,
  decideBankView,
  HIDDEN_SAFE_TO_SPEND_ANSWER,
  parseFinanceSummaryResponse,
  recurringDateLine,
  safeToSpendHiddenReason,
  SCREEN_SUMMARY_FIELDS,
  SUMMARY_INSIGHTS_FIELDS,
  SUMMARY_NEXT_ACTION_FIELDS,
  spendableCashTile,
  type BankView,
  type FieldSpec,
} from "../bankSummaryView";
import { ACCT_INPUT_ERROR_CODES } from "../depositAccounts";
import { logSafeCode } from "../householdInvite";

/**
 * Adapter -> engine package -> response summary, executed with the real
 * package over a fake Plaid client.
 *
 * Mutations that turn this file red:
 *   - the engine's answer, or any part of it, sent without being picked
 *     down to the screen fields                                    -> "only the screen fields"
 *   - credit utilization computed over every account the adapter
 *     read, or over the copy the engine left out                   -> "copies"
 *   - the adapter keeping a later copy of an account id            -> "copies"
 *   - the installed engine being another version than the one
 *     package.json pins                                            -> "installed"
 *   - the cushion the screens name read from anything but the
 *     amount the figure was computed with                          -> "cushion"
 *   - a recurring item's payment field left out of the screen
 *     fields, so it never reaches the screens                      -> "payment"
 *   - the reason the engine gives when no bank reported a recurring
 *     charge explained as any other reason, or the cash tile going
 *     blank in that case                                           -> "all empty"
 *   - the cash total sent with any other reason                    -> "cash total"
 *   - the cash total sent while a connection of the read was not
 *     read                                                         -> "partial cash"
 *   - the next step read from the first candidate instead of the
 *     one the engine picked                                        -> "the pick"
 *   - anything else about the candidates (their ids included)
 *     passed on with the next step                                 -> "only the screen fields"
 *   - keepCents, a safe-to-spend total, horizon.from or .days, or an aggregate
 *     input not passed on as the engine gave it, or a per-row input
 *     passed on                                                    -> "totals"
 *   - a short history held back for too few pay cycles explained
 *     with another sentence                                        -> "short history"
 *   - a pay stream's transaction ids not passed on to the engine   -> "short history,
 *                                                                      two paydays"
 *
 * With every bank's recurring read empty the engine now holds safe-to-spend
 * back itself, so this file cannot tell the app's own decision for that case
 * from the engine's. financeSummaryRoute.test.ts holds the app's decision
 * apart, with an engine answer that does not make it.
 */

const TODAY = "2026-11-11";
const DATES: EngineInputDates = {
  nowIso: "2026-11-11T12:00:00.000Z",
  today: TODAY,
  dateBasis: "user_time_zone",
  timeZone: "UTC",
  readWindow: bankWindow(TODAY, 397),
  period: bankWindow(TODAY, 90),
};
const FRESH = "2026-11-11T10:00:00Z";

type Acct = Record<string, unknown>;
type Script = {
  accounts: Acct[];
  transactions?: Acct[];
  outflow?: Acct[];
  inflow?: Acct[];
  lastUpdate?: string | null;
  /** The recurring call fails. */
  recurringFails?: boolean;
};

function account(id: string, over: Acct = {}, balances: Acct = {}): Acct {
  return {
    account_id: id,
    name: "Checking",
    official_name: null,
    mask: "1111",
    type: "depository",
    subtype: "checking",
    balances: {
      current: 1000,
      available: 950,
      limit: null,
      iso_currency_code: "USD",
      unofficial_currency_code: null,
      last_updated_datetime: null,
      ...balances,
    },
    ...over,
  };
}

function card(id: string, owed: number, asOf: string | null): Acct {
  return account(
    id,
    { name: "Card", mask: "9999", type: "credit", subtype: "credit card" },
    { current: owed, available: null, limit: 2000, last_updated_datetime: asOf }
  );
}

function txn(id: string, accountId: string, amount: number, date: string, pfc: [string, string]): Acct {
  return {
    transaction_id: id,
    account_id: accountId,
    amount,
    iso_currency_code: "USD",
    date,
    pending: false,
    name: id,
    merchant_name: null,
    logo_url: null,
    category: [],
    personal_finance_category: { primary: pfc[0], detailed: pfc[1], version: "v2" },
  };
}

function stream(id: string, accountId: string, amount: number, over: Acct = {}): Acct {
  return {
    stream_id: id,
    account_id: accountId,
    description: id,
    merchant_name: id,
    last_date: "2026-10-20",
    predicted_next_date: "2026-11-20",
    frequency: "MONTHLY",
    transaction_ids: [],
    average_amount: { amount, iso_currency_code: "USD", unofficial_currency_code: null },
    last_amount: { amount, iso_currency_code: "USD", unofficial_currency_code: null },
    is_active: true,
    status: "MATURE",
    personal_finance_category: { primary: "ENTERTAINMENT", detailed: "ENTERTAINMENT_TV_AND_MOVIES" },
    ...over,
  };
}

/**
 * Just under thirteen months of history on one account: pay every two weeks,
 * groceries every week.
 */
function history(accountId: string, prefix: string): Acct[] {
  const out: Acct[] = [];
  const end = Date.UTC(2026, 10, 11);
  for (let d = 0; d < 390; d += 7) {
    const date = new Date(end - d * 86400000).toISOString().slice(0, 10);
    out.push(txn(`${prefix}-food-${d}`, accountId, 60, date, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]));
    if (d % 14 === 0) {
      out.push(txn(`${prefix}-pay-${d}`, accountId, -1500, date, ["INCOME", "INCOME_WAGES"]));
    }
  }
  return out;
}

/** A calendar date `d` days before today. */
function daysBefore(d: number): string {
  return new Date(Date.UTC(2026, 10, 11) - d * 86400000).toISOString().slice(0, 10);
}

/**
 * history() plus one grocery run 395 days back, so the history read covers
 * thirteen months and still falls inside the read window.
 */
function thirteenMonths(accountId: string, prefix: string): Acct[] {
  return [
    ...history(accountId, prefix),
    txn(`${prefix}-food-oldest`, accountId, 60, daysBefore(395), ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]),
  ];
}

/**
 * The biweekly pay stream naming two of history()'s paydays on "chk". The
 * engine counts full pay cycles only on the paydays a pay stream names, and
 * holds safe-to-spend back with fewer than two, whatever the length of the
 * history; a test that needs a computed figure uses this stream.
 */
function payrollNamingPaydays(): Acct {
  return stream("payroll", "chk", -1500, {
    frequency: "BIWEEKLY",
    predicted_next_date: "2026-11-20",
    transaction_ids: ["a-pay-14", "a-pay-28"],
    personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
  });
}

function fakePlaid(scripts: Record<string, Script>): PlaidReadCalls {
  const of = (token: string) => scripts[token];
  return {
    itemGet: async (req) => ({
      data: {
        item: {} as never,
        status: {
          transactions: {
            last_successful_update: of(req.access_token).lastUpdate ?? FRESH,
            last_failed_update: null,
          },
        },
        request_id: "r",
      },
    }),
    accountsGet: async (req) =>
      ({ data: { accounts: of(req.access_token).accounts, item: {}, request_id: "r" } }) as never,
    transactionsGet: async (req) => {
      const list = of(req.access_token).transactions ?? [];
      return {
        data: { accounts: [], transactions: list, total_transactions: list.length, item: {}, request_id: "r" },
      } as never;
    },
    transactionsRecurringGet: async (req) => {
      if (of(req.access_token).recurringFails) throw new Error("recurring read failed");
      return {
        data: {
          outflow_streams: of(req.access_token).outflow ?? [],
          inflow_streams: of(req.access_token).inflow ?? [],
          updated_datetime: FRESH,
          request_id: "r",
        },
      } as never;
    },
  };
}

function row(n: number, institution = "Bank"): StoredConnectionRow {
  return { access_token: `CIPHER_${n}`, item_id: `item-${n}`, institution_name: institution };
}

async function readWith(scripts: Script[], institutions?: string[]) {
  const byToken: Record<string, Script> = {};
  scripts.forEach((s, i) => (byToken[`TOKEN_${i}`] = s));
  return readBankData(
    "user-1",
    scripts.map((_, i) => row(i, institutions ? institutions[i] : "Bank")),
    { accounts: true, transactions: true, recurring: true },
    DATES.readWindow,
    { plaid: fakePlaid(byToken), decrypt: (s) => s.replace("CIPHER_", "TOKEN_") }
  );
}

/** Paths in `value` that the field list does not name, at any depth. */
function unlistedPaths(spec: FieldSpec, value: unknown, at = "summary"): string[] {
  if (typeof spec === "string" || (spec as { oneOf?: unknown }).oneOf !== undefined) return [];
  const node = spec as { listOf?: FieldSpec; orNull?: FieldSpec };
  if (node.listOf !== undefined) {
    return Array.isArray(value)
      ? value.flatMap((v, i) => unlistedPaths(node.listOf as FieldSpec, v, `${at}[${i}]`))
      : [];
  }
  if (node.orNull !== undefined) return value === null ? [] : unlistedPaths(node.orNull, value, at);
  if (value === null || typeof value !== "object") return [];
  const fields = spec as Record<string, FieldSpec>;
  const out: string[] = [];
  for (const key of Object.keys(value as object)) {
    if (!(key in fields)) out.push(`${at}.${key}`);
    else out.push(...unlistedPaths(fields[key], (value as Record<string, unknown>)[key], `${at}.${key}`));
  }
  return out;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("adapter -> engine package -> summary", () => {
  const oneBank = (): Script[] => [
    {
      accounts: [account("chk"), card("card", 300, null)],
      transactions: history("chk", "a"),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [
        stream("payroll", "chk", -1500, {
          frequency: "BIWEEKLY",
          predicted_next_date: "2026-11-20",
          personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
        }),
      ],
    },
  ];
  // oneBank with thirteen months of history and a pay stream naming its
  // paydays: the engine computes safe-to-spend from it.
  const computedBank = (): Script[] => [
    {
      accounts: [account("chk"), card("card", 300, null)],
      transactions: thirteenMonths("chk", "a"),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [payrollNamingPaydays()],
    },
  ];

  it("the summary holds only the screen fields, and the screens accept it", async () => {
    const read = await readWith(computedBank());
    const summary = runCashFlowEngine(read, DATES, {});
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Record<string, unknown>;
    // The engine does send more than the field lists name; none of that is
    // passed on. Some listed fields are passed on though no screen reads them yet.
    expect(typeof answer.inputHash).toBe("string");
    // The next step has a field list of its own, beside the screen fields.
    expect(
      unlistedPaths(
        { ...SCREEN_SUMMARY_FIELDS, nextAction: { orNull: SUMMARY_NEXT_ACTION_FIELDS } },
        summary
      )
    ).toEqual([]);
    expect(JSON.stringify(summary)).not.toContain(answer.inputHash as string);
    const body = { success: true, connections: [], accounts: [], summary };
    expect(parseFinanceSummaryResponse(JSON.parse(JSON.stringify(body)))).not.toBeNull();
    // The figures are the engine's own.
    const engineSafe = answer.safeToSpend as Record<string, unknown>;
    expect(summary.safeToSpend.status).toBe(engineSafe.status);
    expect(summary.safeToSpend.amountCents).toBe(engineSafe.amountCents);
    expect(summary.cashFlow.period.completeness).toBe(
      ((answer.cashFlow as Record<string, unknown>).period as Record<string, unknown>).completeness
    );
    // The engine sends the display window's income and spending totals; no
    // screen draws them, so they are not passed on.
    expect(typeof (answer.cashFlow as Record<string, unknown>).incomeCents).toBe("number");
    expect(summary.cashFlow).not.toHaveProperty("incomeCents");
    expect(summary.cashFlow).not.toHaveProperty("spendingNetCents");
  });

  // "hidden line". Red if: the held-back log line is written for a figure
  // that is computed and shown.
  it("a computed figure that is shown writes no held-back log line", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const read = await readWith(computedBank());
    info.mockClear();
    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.safeToSpend.status).toBe("computed");
    expect(summary.coverage.safeToSpendShowable).toBe(true);
    const lines = info.mock.calls.map((c) => c.map(String).join(" "));
    expect(lines.filter((l) => l.includes("safe_to_spend=hidden"))).toEqual([]);
  });

  // "insights". Red if: a field of the insights is read from another field of
  // the engine's answer than the one it names, or the insights carry a field
  // their list does not name.
  it("each field of the insights is the engine's own value for it", async () => {
    // oneBank's paychecks carry a detailed category the engine's table does
    // not hold, so the engine counts no income over them and gives no monthly
    // averages: the insights say there is nothing to average.
    const plain = await readWith(oneBank());
    const plainAnswer = analyzeCashFlow(toPackageInput(plain, DATES), {}) as unknown as Record<string, any>;
    expect(plainAnswer.monthlyFinances).toMatchObject({ status: "unavailable", reason: "no_income" });
    expect(runCashFlowEngineWithInsights(plain, DATES, {}).insights!.monthlyFlow.average).toEqual({
      value: null,
      missing: "not_applicable",
    });

    // The same bank with paychecks the table holds, so every section has a
    // value to compare, and one more grocery run 395 days back: the engine
    // gives irregular income only over that much history. A gig payment of a
    // different amount each month makes the months' irregular income differ,
    // so its quartiles do too.
    const daysBack = (d: number) => new Date(Date.UTC(2026, 10, 11) - d * 86400000).toISOString().slice(0, 10);
    const oldest = daysBack(395);
    const gigs: Acct[] = [];
    for (let k = 0; k < 13; k++) {
      gigs.push(txn(`a-gig-${k}`, "chk", -(100 + 37 * k), daysBack(15 + 30 * k), ["INCOME", "INCOME_GIG_ECONOMY"]));
    }
    const salaried = oneBank().map((s) => ({
      ...s,
      transactions: [
        ...(s.transactions ?? []).map((t) =>
          (t.personal_finance_category as { detailed: string }).detailed === "INCOME_WAGES"
            ? { ...t, personal_finance_category: { primary: "INCOME", detailed: "INCOME_SALARY", version: "v2" } }
            : t
        ),
        txn("a-food-oldest", "chk", 60, oldest, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]),
        ...gigs,
      ],
    }));
    const read = await readWith(salaried);
    const { insights } = runCashFlowEngineWithInsights(read, DATES, {});
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Record<string, any>;
    expect(insights).not.toBeNull();
    expect(unlistedPaths(SUMMARY_INSIGHTS_FIELDS, insights, "insights")).toEqual([]);
    const i = insights!;

    expect(answer.spendingMonthly.status).toBe("available");
    expect(i.monthlyFlow.months.value).toHaveLength(answer.spendingMonthly.value.length);
    i.monthlyFlow.months.value!.forEach((row, n) => {
      const engine = answer.spendingMonthly.value[n];
      expect(row.month).toBe(engine.month);
      expect(row.essentialCents).toBe(engine.essential);
      expect(row.lumpyCents).toBe(engine.lumpy);
      expect(row.discretionaryCents).toBe(engine.discretionary);
      expect(row.debtPaymentsCents).toBe(engine.debtPayments);
    });

    expect(answer.monthlyFinances.status).toBe("available");
    const average = i.monthlyFlow.average.value!;
    const mf = answer.monthlyFinances.value;
    expect(average.incomeCents).toBe(mf.incomeCents);
    expect(average.spendingCents).toBe(mf.spendingCents);
    expect(average.surplusCents).toBe(mf.surplusCents);
    expect(average.savingsRateBp).toBe(mf.savingsRateBp);
    expect(average.housingRatioBp).toBe(mf.housingRatioBp);
    expect(average.debtPaymentRatioBp).toBe(mf.debtPaymentRatioBp);
    expect(average.fixedCostRatioBp).toBe(mf.fixedCostRatioBp);
    expect(average.months).toEqual(mf.months);

    expect(answer.incomeMonthlyRegular.status).toBe("available");
    expect(i.monthlyFlow.regularIncome).toEqual({
      value: { monthlyCents: answer.incomeMonthlyRegular.value },
      missing: null,
    });

    expect(answer.incomeIrregular.status).toBe("available");
    const engineIrregular = answer.incomeIrregular.value;
    // Three different quartiles, so a field read from the wrong one shows.
    expect(new Set([engineIrregular.p25, engineIrregular.median, engineIrregular.p75]).size).toBe(3);
    expect(i.monthlyFlow.irregularIncome).toEqual({
      value: {
        lowCents: engineIrregular.p25,
        midCents: engineIrregular.median,
        highCents: engineIrregular.p75,
        months: engineIrregular.months,
      },
      missing: null,
    });

    expect(i.cardInterest.value!.map((c) => c.accountId)).toEqual(
      answer.adviceInputs.cardInterest.map((c: { accountId: string }) => c.accountId)
    );
    i.cardInterest.value!.forEach((card, n) => {
      const engine = answer.adviceInputs.cardInterest[n];
      expect(card.interestCents).toBe(engine.interestCents);
      expect(card.months).toEqual(engine.months);
    });

    // This read has no savings account: the engine says so, and the fund is
    // not applicable rather than a balance of 0.
    expect(
      answer.emergencyFund.dataIssues.map((d: { reason: string }) => d.reason)
    ).toContain("no_savings_account");
    expect(i.emergencyFund).toEqual({ value: null, missing: "not_applicable" });

    const leftOut = i.leftOut.value!;
    expect(leftOut.transfers).toEqual(answer.cashFlow.excluded.betweenAccounts);
    expect(leftOut.cardPayments).toEqual(answer.cashFlow.excluded.cardPayments);
    expect(leftOut.refundsCents).toBe(answer.cashFlow.refundsCents);
  });

  // "totals". Red if: keepCents, a total, horizon.from, horizon.days or an aggregate
  // input of the real engine's answer does not reach the summary as the
  // engine gave it, or assumptions or a per-row input does.
  it("the summary carries the engine's own totals and aggregate inputs, and no per-row input", async () => {
    const read = await readWith(computedBank());
    const summary = runCashFlowEngine(read, DATES, {});
    const engineSafe = (
      analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as { safeToSpend: Record<string, any> }
    ).safeToSpend;
    expect(engineSafe.status).toBe("computed");
    expect(summary.safeToSpend.keepCents).toBe(engineSafe.keepCents);
    expect(summary.safeToSpend.totals).toEqual(engineSafe.totals);
    expect(summary.safeToSpend.horizon).toEqual({
      from: engineSafe.horizon.from,
      to: engineSafe.horizon.to,
      days: engineSafe.horizon.days,
      rule: engineSafe.horizon.rule,
    });
    expect(summary.safeToSpend.inputs).toEqual({
      cushionFloor: engineSafe.inputs.cushionFloor,
      essential: engineSafe.inputs.essential,
      discretionary: engineSafe.inputs.discretionary,
    });
    expect(summary.safeToSpend).not.toHaveProperty("assumptions");
    expect(Object.keys(summary.safeToSpend.inputs!).sort()).toEqual(["cushionFloor", "discretionary", "essential"]);

    // The relations the dashboard's breakdown draws, held on the real
    // engine's answer: the figure is the cash less the approved moves less
    // what is kept back, exactly.
    const safe = summary.safeToSpend;
    const t = safe.totals!;
    expect(safe.status).toBe("computed");
    expect(t.spendableCashCents - t.pendingMovesCents - safe.keepCents!).toBe(safe.amountCents);
    // The parts of what is kept back add up to keepCents within 2 cents: the
    // buffer, essential and discretionary totals are each rounded to the cent
    // on their own (at most half a cent off each), while keepCents rounds the
    // sum of those three up once (less than a cent off), so the two can differ
    // by under two and a half cents, that is by 2 cents at most.
    const parts =
      t.upcomingRecurringCents +
      t.reservedCreditCents +
      t.essentialCents +
      t.discretionaryCents +
      t.bufferCents +
      t.lastYearReserveCents +
      t.plannedExpensesCents +
      t.nextCycleDeficitCents +
      t.detectedTransfersCents +
      t.cushionFloorCents;
    expect(Math.abs(parts - safe.keepCents!)).toBeLessThanOrEqual(2);
  });

  // "installed". Red if: node_modules holds another version than package.json
  // pins, so these tests would run against an engine that is not the one
  // deployed.
  it("the installed engine is the version package.json pins", () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8")
    ) as { dependencies: Record<string, string> };
    expect(ENGINE_VERSION).toBe(pkg.dependencies["@sungwon0162/cf-engine"]);
  });

  // "cushion". Red if: the amount the screens name comes from a field that
  // does not follow the cushion the figure was computed with.
  it("the cushion the screens read is the one the figure was computed with", async () => {
    const read = await readWith(computedBank());
    const summary = runCashFlowEngine(read, DATES, {});
    type Safe = {
      status: string;
      amountCents: number;
      inputs: { cushionFloor: { cents: number } };
      policy: { cushionFloorDefaultCents: number };
    };
    const safeOf = (profile: Record<string, unknown>) =>
      (analyzeCashFlow(toPackageInput(read, DATES), profile as never) as unknown as { safeToSpend: Safe })
        .safeToSpend;
    const engineSafe = safeOf({});
    expect(summary.safeToSpend.status).toBe("computed");
    expect(engineSafe.status).toBe("computed");
    // An empty profile names no cushion, so the engine's default is kept.
    expect(summary.safeToSpend.totals?.cushionFloorCents).toBe(75000);
    expect(summary.safeToSpend.totals?.cushionFloorCents).toBe(engineSafe.inputs.cushionFloor.cents);
    expect(summary.safeToSpend.amountCents).toBe(engineSafe.amountCents);

    // The field follows the cushion in use, where the policy's default does
    // not: with another cushion the figure moves by the difference.
    const other = safeOf({ cushionFloorCents: { value: 30000, source: "user", asOf: null } });
    const otherTotals = (other as unknown as { totals: { cushionFloorCents: number } }).totals;
    expect(otherTotals.cushionFloorCents).toBe(30000);
    expect(other.policy.cushionFloorDefaultCents).toBe(75000);
    expect(other.amountCents - engineSafe.amountCents).toBe(45000);
  });

  // "profile". Red if: the profile a caller passes does not reach the engine
  // (the adapter runs it on an empty one instead).
  it("a floor passed in the profile is the floor the figure is computed with", async () => {
    const read = await readWith(computedBank());
    const byDefault = runCashFlowEngine(read, DATES, {});
    const chosen = runCashFlowEngine(read, DATES, {
      cushionFloorCents: { value: 30000, source: "user", asOf: null },
    });
    expect(byDefault.safeToSpend.inputs?.cushionFloor).toEqual({
      cents: 75000,
      source: "default",
      asOf: null,
    });
    expect(chosen.safeToSpend.status).toBe("computed");
    expect(chosen.safeToSpend.totals?.cushionFloorCents).toBe(30000);
    expect(chosen.safeToSpend.inputs?.cushionFloor).toEqual({
      cents: 30000,
      source: "user",
      asOf: null,
    });
    expect((chosen.safeToSpend.amountCents as number) - (byDefault.safeToSpend.amountCents as number)).toBe(
      45000
    );
    // The insights and the chat's run take the same profile.
    expect(
      runCashFlowEngineWithInsights(read, DATES, {
        cushionFloorCents: { value: 30000, source: "user", asOf: null },
      }).summary.safeToSpend.amountCents
    ).toBe(chosen.safeToSpend.amountCents);
    expect(
      runCashFlowEngineForChat(read, DATES, {
        cushionFloorCents: { value: 30000, source: "user", asOf: null },
      }).summary.safeToSpend.amountCents
    ).toBe(chosen.safeToSpend.amountCents);
  });

  // "stored floor". Red if: the date a stored floor was set on is handed to
  // the engine later than today (the engine refuses it), or the stored value
  // is not the one handed over.
  it("a stored floor set at a moment after today's date is accepted by the engine", async () => {
    const read = await readWith(computedBank());
    const profile = engineProfileOf(
      { kind: "user", cushionFloorCents: 30000, updatedAt: "2026-11-12T03:00:00.123456+00:00" },
      DATES
    );
    expect(profile).toEqual({ cushionFloorCents: { value: 30000, source: "user", asOf: TODAY } });
    const summary = runCashFlowEngine(read, DATES, profile);
    expect(summary.safeToSpend.inputs?.cushionFloor).toEqual({
      cents: 30000,
      source: "user",
      asOf: TODAY,
    });
  });

  // "refused profile". Red if: the adapter builds the refusal's code from
  // anything but the engine error's own code (its message, say).
  it("a floor the engine refuses carries the engine's own refusal code", async () => {
    const read = await readWith(computedBank());
    const input = toPackageInput(read, DATES);
    const refused = (profile: Record<string, unknown>): unknown => {
      try {
        runCashFlowEngine(read, DATES, profile as never);
      } catch (error: unknown) {
        return error;
      }
      return null;
    };
    const engineCode = (profile: Record<string, unknown>): unknown => {
      try {
        analyzeCashFlow(input, profile as never);
      } catch (error: unknown) {
        return (error as { code?: unknown }).code;
      }
      return null;
    };
    // Each profile breaks one condition only: a negative floor, a floor dated
    // after today, and a key present with no value (which is why an unset
    // floor is given as no key at all).
    const profiles: Array<[string, Record<string, unknown>]> = [
      ["negative", { cushionFloorCents: { value: -1, source: "user", asOf: null } }],
      ["future", { cushionFloorCents: { value: 30000, source: "user", asOf: "2026-11-12" } }],
      ["unset", { cushionFloorCents: undefined }],
    ];
    for (const [name, profile] of profiles) {
      const breach = refused(profile);
      expect(breach, name).toBeInstanceOf(EngineContractBreach);
      const expected = engineCode(profile);
      expect(ENGINE_INPUT_ERROR_CODES as ReadonlyArray<unknown>, name).toContain(expected);
      expect((breach as EngineContractBreach).code, name).toBe(expected);
      expect((breach as EngineContractBreach).code, name).not.toBe("unknown");
    }
  });
});

/*
 * The code an engine refusal is logged under comes from the error's code
 * field, and only a value of the application's closed list gets through.
 *
 * Mutations that turn this block red:
 *   - the code built from the message instead of the code field  -> "its own code"
 *   - any string code let through without the list check         -> "anything else"
 *   - a list value that logSafeCode would change                 -> "unchanged"
 */
describe("engine refusal codes", () => {
  const SENTINEL = "SENTINEL-acct-4417-balance-1234.56";

  it("an error is logged under its own code, whatever its message says", () => {
    for (const code of ENGINE_INPUT_ERROR_CODES) {
      // "date" is a message the engine refuses with; it is not read.
      expect(engineInputErrorCodeOf({ code, message: "date" })).toBe(code);
    }
    expect(engineInputErrorCodeOf({ code: "invalid_card_statements", message: "date" })).toBe(
      "invalid_card_statements"
    );
  });

  it("anything else is unknown", () => {
    const throwing = {
      get code(): unknown {
        throw new Error(SENTINEL);
      },
    };
    const others: unknown[] = [
      { code: "x " + SENTINEL },
      { code: 7 },
      { code: "INVALID_SHAPE" },
      { code: "cf_input_invalid" },
      { message: "invalid_shape" },
      {},
      throwing,
      null,
      undefined,
      "invalid_shape",
    ];
    for (const value of others) {
      expect(engineInputErrorCodeOf(value)).toBe("unknown");
    }
  });

  it("every code of both lists passes logSafeCode unchanged", () => {
    for (const code of [...ENGINE_INPUT_ERROR_CODES, ...ACCT_INPUT_ERROR_CODES]) {
      expect(logSafeCode(code)).toBe(code);
    }
  });
});

/*
 * The next step the engine picks, with no record of what the user was shown
 * or answered handed to it: the summary carries the picked candidate's kind
 * and amount and the engine's reason, and nothing else about the candidates.
 */
describe("the next step the engine picked", () => {
  type Said = {
    advice: {
      pick: string | null;
      reason: string;
      candidates: Array<{
        id: string;
        kind: string;
        amountCents: number | null;
        suppressed: string | null;
      }>;
    };
    safeToSpend: { status: string; amountCents: number | null };
  };
  const said = (read: Awaited<ReturnType<typeof readWith>>) =>
    analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Said;
  const payroll = () =>
    stream("payroll", "chk", -1500, {
      frequency: "BIWEEKLY",
      predicted_next_date: "2026-11-20",
      personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
    });

  it("a recurring charge worth a look: the summary carries its kind, amount and reason only", async () => {
    const read = await readWith([
      {
        accounts: [account("chk"), card("card", 300, null)],
        transactions: thirteenMonths("chk", "a"),
        outflow: [stream("netflix", "chk", 15.49)],
        inflow: [payrollNamingPaydays()],
      },
    ]);
    const answer = said(read);
    expect(answer.advice.pick).toBe("review_recurring:hh");
    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.nextAction).toEqual({
      reason: "best",
      pick: { kind: "review_recurring", amountCents: 1549 },
    });
    expect(JSON.stringify(summary)).not.toContain("review_recurring:hh");
  });

  it("safe-to-spend not computed: the engine's pick has no amount", async () => {
    const read = await readWith([
      {
        accounts: [account("chk")],
        transactions: history("chk", "a"),
        outflow: [],
        inflow: [payroll()],
      },
    ]);
    const answer = said(read);
    expect(answer.safeToSpend.status).toBe("unavailable");
    expect(answer.advice.pick).toBe("fix_connection:hh");
    expect(runCashFlowEngine(read, DATES, {}).nextAction).toEqual({
      reason: "data_incomplete",
      pick: { kind: "fix_connection", amountCents: null },
    });
  });

  // "the pick". Red if: the next step is read from the first candidate the
  // engine lists, or from any candidate but the one it picked. The engine
  // lists a held-back candidate first here, so the two differ; which
  // candidates it lists, and in what order, is the engine's own.
  it("the next step is the candidate the engine picked, when its first candidate is held back", async () => {
    const read = await readWith([
      {
        accounts: [account("chk", {}, { current: 1050, available: 1000 })],
        transactions: thirteenMonths("chk", "a"),
        outflow: [stream("netflix", "chk", 5)],
        inflow: [payrollNamingPaydays()],
      },
    ]);
    const answer = said(read);
    const first = answer.advice.candidates[0];
    const picked = answer.advice.candidates.filter((c) => c.id === answer.advice.pick);
    expect(picked).toHaveLength(1);
    // (1) The engine's first candidate is held back.
    expect(first.suppressed).not.toBeNull();
    // (2) What it picked is not its first candidate.
    expect(picked[0].id).not.toBe(first.id);
    // (3) The pick carries an amount above zero.
    expect(picked[0].amountCents).toBeGreaterThan(0);
    // (4) The next step is the picked candidate's kind and amount.
    expect(runCashFlowEngine(read, DATES, {}).nextAction).toEqual({
      reason: answer.advice.reason,
      pick: { kind: picked[0].kind, amountCents: picked[0].amountCents },
    });
  });
});

/*
 * "payment". What is known about a payment since a passed expected date
 * reaches the screens as the engine said it.
 */
describe("a recurring charge whose expected date has passed", () => {
  const withCharge = (pending: boolean): Script[] => [
    {
      accounts: [account("chk")],
      transactions: [
        ...history("chk", "a"),
        {
          ...txn("gym-nov", "chk", 40, "2026-11-06", ["PERSONAL_CARE", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS"]),
          pending,
        },
      ],
      outflow: [
        stream("gym", "chk", 40, {
          last_date: "2026-10-05",
          predicted_next_date: "2026-11-05",
          transaction_ids: ["gym-nov"],
          personal_finance_category: {
            primary: "PERSONAL_CARE",
            detailed: "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS",
          },
        }),
      ],
      inflow: [
        stream("payroll", "chk", -1500, {
          frequency: "BIWEEKLY",
          predicted_next_date: "2026-11-20",
          personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
        }),
      ],
    },
  ];

  it("a pending transaction since then reaches the screens as pending, and draws the pending label", async () => {
    const read = await readWith(withCharge(true));
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
      recurring: { items: Array<{ streamId: string; paymentSincePredicted: string | null }> };
    };
    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.recurring.items.map((i) => i.streamId)).toEqual(["gym"]);
    expect(answer.recurring.items[0].paymentSincePredicted).toBe("pending");
    expect(summary.recurring.items[0].paymentSincePredicted).toBe("pending");
    expect(summary.recurring.items[0].pastDue).toBe(true);
    expect(recurringDateLine(summary.recurring.items[0])).toBe("pending");
  });

  it("the screens carry whatever the engine says for a posted one", async () => {
    const read = await readWith(withCharge(false));
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
      recurring: { items: Array<{ paymentSincePredicted: string | null }> };
    };
    const summary = runCashFlowEngine(read, DATES, {});
    const said = answer.recurring.items[0].paymentSincePredicted;
    expect(["counted", "unconfirmed"]).toContain(said);
    expect(summary.recurring.items[0].paymentSincePredicted).toBe(said);
    expect(recurringDateLine(summary.recurring.items[0])).toBe(said === "counted" ? "none" : "date");
  });
});

describe("account copies: the adapter's first copy and the engine's choice together", () => {
  it("a card linked through two banks is counted once, as the copy the engine kept", async () => {
    const read = await readWith([
      // The same account id on both connections: the adapter keeps the first.
      { accounts: [account("chk"), card("card-old", 300, "2026-11-10T08:00:00Z")], transactions: history("chk", "a") },
      {
        accounts: [account("chk"), card("card-new", 500, "2026-11-11T08:00:00Z")],
        transactions: history("chk-other", "b"),
      },
    ]);
    expect(read.accounts.map((a) => a.accountId)).toEqual(["chk", "card-old", "card-new"]);
    // The two cards look alike (same bank, type, subtype, mask and name).
    expect(read.accounts[1].duplicateKey).toBe(read.accounts[2].duplicateKey);

    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
      dataIssues: Array<{ reason: string; accountKey?: string }>;
    };
    const collapsed = answer.dataIssues
      .filter((d) => d.reason === "duplicate_account_collapsed")
      .map((d) => d.accountKey);
    // The engine keeps the copy whose balance was measured last.
    expect(collapsed).toEqual(["card-old"]);

    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.creditUtilization.accounts.map((a) => a.accountId)).toEqual(["card-new"]);
    expect(creditUsedCents(summary)).toBe(50000);
  });
});

describe("every bank's recurring read empty", () => {
  const emptyScripts = (over: Partial<Script> = {}): Script[] => [
    {
      accounts: [account("chk")],
      transactions: history("chk", "a"),
      outflow: [],
      inflow: [
        stream("payroll", "chk", -1500, {
          frequency: "BIWEEKLY",
          predicted_next_date: "2026-11-20",
          personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
        }),
      ],
      ...over,
    },
  ];
  const hidden: BankView = { figures: "ready", showSafeToSpend: false, actions: [], missingFrom: [] };

  // "all empty".
  it("recurring charges are unknown, not $0, and safe-to-spend is not shown", async () => {
    const read = await readWith(emptyScripts());
    expect(read.engineConnections.map((c) => c.recurringRead)).toEqual(["empty"]);

    // What the engine itself says: it holds the figure back, with a reason of
    // its own for this case.
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
      recurring: { totalMonthlyCents: number | null };
      coverage: { safeToSpendShowable: boolean };
      safeToSpend: { status: string; reason: string | null };
    };
    expect(answer.safeToSpend.status).toBe("unavailable");
    expect(answer.safeToSpend.reason).toBe("recurring_empty_unknown");
    expect(answer.recurring.totalMonthlyCents).toBeNull();
    expect(answer.coverage.safeToSpendShowable).toBe(false);

    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.recurring).toEqual({ totalMonthlyCents: null, items: [] });
    expect(summary.coverage.safeToSpendShowable).toBe(false);
    // The screens explain it as recurring charges being unknown, and still
    // show the cash: the account's available balance.
    expect(safeToSpendHiddenReason(hidden, summary)).toBe("recurring_unknown");
    expect(summary.cashBalanceCents).toBe(95000);
    expect(spendableCashTile(summary)).toEqual({ kind: "amount", cents: 95000 });
  });

  // "cash total". Red if: the cash total is sent whenever the engine has one.
  it("the cash total is not sent when safe-to-spend is held back for another reason", async () => {
    const read = await readWith(emptyScripts({ recurringFails: true }));
    expect(read.engineConnections.map((c) => c.recurringRead)).toEqual(["failed"]);
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
      safeToSpend: { status: string; reason: string | null };
      cashBalance: { status: string; value?: { cents: number } };
    };
    expect(answer.safeToSpend.status).toBe("unavailable");
    expect(answer.safeToSpend.reason).toBe("recurring_unavailable");
    // The engine does have a cash total here; the app does not pass it on.
    expect(answer.cashBalance.status).toBe("available");
    expect(answer.cashBalance.value?.cents).toBe(95000);

    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.cashBalanceCents).toBeNull();
    expect(spendableCashTile(summary)).toEqual({ kind: "unknown" });
  });

  it("a computed figure carries no separate cash total", async () => {
    const read = await readWith(
      emptyScripts({
        transactions: thirteenMonths("chk", "a"),
        outflow: [stream("netflix", "chk", 15.49)],
        inflow: [payrollNamingPaydays()],
      })
    );
    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.safeToSpend.status).toBe("computed");
    expect(summary.cashBalanceCents).toBeNull();
  });
});

/*
 * "partial cash". A connection that was not read adds nothing to the engine's
 * input, so a cash total over such a read is the cash of the remaining banks
 * only. It is never sent.
 */
describe("a connection of the read was not read", () => {
  const emptyBank = (): Script => ({
    accounts: [account("chk")],
    transactions: history("chk", "a"),
    outflow: [],
    inflow: [
      stream("payroll", "chk", -1500, {
        frequency: "BIWEEKLY",
        predicted_next_date: "2026-11-20",
        personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" },
      }),
    ],
  });
  type Said = {
    safeToSpend: { status: string; reason: string | null };
    cashBalance: { status: string; value?: { cents: number } };
  };

  it("one bank fails, the other reports no recurring charge: no cash total, and the tile shows no amount", async () => {
    // The second bank's first data call fails, so nothing of it is read.
    const plaid = fakePlaid({ TOKEN_0: emptyBank(), TOKEN_1: { accounts: [account("chk-2")] } });
    const accountsGet = plaid.accountsGet;
    plaid.accountsGet = async (req, ...rest) => {
      if (req.access_token === "TOKEN_1") throw new Error("accounts read failed");
      return accountsGet(req, ...rest);
    };
    const read = await readBankData(
      "user-1",
      [row(0, "First Bank"), row(1, "Second Bank")],
      { accounts: true, transactions: true, recurring: true },
      DATES.readWindow,
      { plaid, decrypt: (s) => s.replace("CIPHER_", "TOKEN_") }
    );
    expect(read.connections.map((c) => c.status)).toEqual(["ok", "failed"]);
    expect(read.engineConnections.map((c) => c.recurringRead)).toEqual(["empty", null]);
    expect(read.accounts.map((a) => a.accountId)).toEqual(["chk"]);
    // The screens name the bank the figures leave out.
    expect(banksNotRead(read.connections)).toEqual(["Second Bank"]);

    // What the engine itself says here: its reason is not the one the cash
    // total goes out with, though it does have a total, of the first bank only.
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Said;
    expect(answer.safeToSpend.status).toBe("unavailable");
    expect(answer.safeToSpend.reason).toBe("history_incomplete");
    expect(answer.cashBalance.status).toBe("available");
    expect(answer.cashBalance.value?.cents).toBe(95000);

    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.cashBalanceCents).toBeNull();
    expect(spendableCashTile(summary)).toEqual({ kind: "unknown" });
  });

  // Red if: the cash total is sent on the engine's reason alone. The read is
  // built by hand, as one the adapter does not produce: the bank that was not
  // read is absent from what the engine is given, so the engine answers as if
  // the first bank were the only one.
  it("the engine's reason alone does not send the cash total", async () => {
    const whole = await readWith([emptyBank()]);
    const sent = runCashFlowEngine(whole, DATES, {});
    expect(sent.safeToSpend.reason).toBe("recurring_empty_unknown");
    expect(sent.cashBalanceCents).toBe(95000);

    const read = {
      ...whole,
      connections: [
        ...whole.connections,
        { itemId: "item-1", institutionName: "Second Bank", status: "failed" as const },
      ],
    };
    expect(banksNotRead(read.connections)).toEqual(["Second Bank"]);
    const answer = analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as Said;
    expect(answer.safeToSpend.reason).toBe("recurring_empty_unknown");
    expect(answer.cashBalance.value?.cents).toBe(95000);

    const summary = runCashFlowEngine(read, DATES, {});
    expect(summary.safeToSpend.reason).toBe("recurring_empty_unknown");
    expect(summary.cashBalanceCents).toBeNull();
    expect(spendableCashTile(summary)).toEqual({ kind: "unknown" });
  });

  it("each state of a connection that was not read holds the total back", async () => {
    const whole = await readWith([emptyBank()]);
    for (const status of ["failed", "login_required", "syncing"] as const) {
      const read = {
        ...whole,
        connections: [...whole.connections, { itemId: "item-1", institutionName: "Second Bank", status }],
      };
      expect(runCashFlowEngine(read, DATES, {}).cashBalanceCents).toBeNull();
    }
  });
});

/*
 * The reasons the installed engine holds safe-to-spend back on for the pay
 * cycle: no next payday can be found for a pay stream it is given, and the
 * pay stream names fewer than two paydays to count full pay cycles on, over
 * a long history or a short one (under thirteen months). Each runs adapter
 * -> engine -> summary -> response -> dashboard.
 *
 * Red if: the engine does not give the reason for that input, the summary
 * refuses it, the held-back log line names another reason or is not written,
 * or the dashboard explains it with another sentence.
 */
describe("safe-to-spend held back for the pay cycle", () => {
  const PAY_EVERY = 14;

  /** `days` of history ending today: groceries weekly, salary every two weeks. */
  function payHistory(days: number): Acct[] {
    const out: Acct[] = [];
    const end = Date.UTC(2026, 10, 11);
    for (let d = 0; d < days; d += 7) {
      const date = new Date(end - d * 86400000).toISOString().slice(0, 10);
      out.push(txn(`food-${d}`, "chk", 60, date, ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"]));
    }
    for (let d = 0; d < days; d += PAY_EVERY) {
      const date = new Date(end - d * 86400000).toISOString().slice(0, 10);
      out.push(txn(`pay-${d}`, "chk", -1500, date, ["INCOME", "INCOME_SALARY"]));
    }
    return out;
  }

  /** A mature, active biweekly salary stream whose last payday is today. */
  function salary(over: Acct = {}): Acct {
    return stream("payroll", "chk", -1500, {
      frequency: "BIWEEKLY",
      last_date: TODAY,
      predicted_next_date: "2026-11-25",
      personal_finance_category: { primary: "INCOME", detailed: "INCOME_SALARY" },
      ...over,
    });
  }

  /** The summary, the response body as the screens parse it, the dashboard line and the held-back lines. */
  async function throughTheScreens(script: Script) {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const read = await readWith([script]);
    info.mockClear();
    const summary = runCashFlowEngine(read, DATES, {});
    const hiddenLines = info.mock.calls
      .map((c) => c.map(String).join(" "))
      .filter((l) => l.startsWith("[finance-engine] safe_to_spend=hidden"));
    const response = parseFinanceSummaryResponse(
      JSON.parse(
        JSON.stringify({
          success: true,
          connections: summaryConnections(read),
          accounts: read.accounts.map(toDisplayAccount),
          summary,
        })
      )
    );
    expect(response).not.toBeNull();
    const view = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response });
    const status = dashboardStatus(view, response!.summary!, response!.summary!.nextAction);
    return { summary, hiddenLines, status };
  }

  it("a pay stream with no next payday: no_income_cycle, logged, and the payday sentence", async () => {
    // Under thirteen months of history, and the stream names no payday: with
    // no next payday the engine gives this reason, not the pay-cycle one the
    // same history gets when the next payday is known (below).
    const { summary, hiddenLines, status } = await throughTheScreens({
      accounts: [account("chk")],
      transactions: payHistory(390),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [salary({ predicted_next_date: null })],
    });
    expect(summary.safeToSpend.status).toBe("unavailable");
    expect(summary.safeToSpend.reason).toBe("no_income_cycle");
    expect(summary.safeToSpend.horizon).toBeNull();
    expect(hiddenLines).toEqual(["[finance-engine] safe_to_spend=hidden reason=no_income_cycle"]);
    expect(status).toEqual({ kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER.payday_unconfirmed });
  });

  it("a pay stream that names fewer than two paydays: insufficient_buffer_windows, logged, and the pay-cycle sentence", async () => {
    // Thirteen months of history or more. The engine counts full pay cycles
    // only on the paydays a regular pay stream names.
    const script = (paydays: string[]): Script => ({
      accounts: [account("chk")],
      transactions: payHistory(406),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [salary({ transaction_ids: paydays })],
    });

    const { summary, hiddenLines, status } = await throughTheScreens(script(["pay-0"]));
    expect(summary.safeToSpend.status).toBe("unavailable");
    expect(summary.safeToSpend.reason).toBe("insufficient_buffer_windows");
    expect(summary.safeToSpend.horizon).toBeNull();
    expect(hiddenLines).toEqual(["[finance-engine] safe_to_spend=hidden reason=insufficient_buffer_windows"]);
    expect(status).toEqual({ kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER.pay_cycles_short });

    // Two named paydays are two full cycles: the same read is computed.
    const two = await throughTheScreens(script([`pay-${PAY_EVERY}`, `pay-${2 * PAY_EVERY}`]));
    expect(two.summary.safeToSpend.status).toBe("computed");
    expect(two.hiddenLines).toEqual([]);
  });

  // "short history". Red if: a short history held back for too few pay
  // cycles is explained with another sentence, or the installed engine
  // computes a figure from it or gives it another reason.
  it("a short history whose pay stream names no payday: insufficient_buffer_windows, logged, and the pay-cycle sentence", async () => {
    // Under thirteen months of history, a next payday known, no payday named.
    const { summary, hiddenLines, status } = await throughTheScreens({
      accounts: [account("chk")],
      transactions: payHistory(390),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [salary()],
    });
    expect(summary.safeToSpend.status).toBe("unavailable");
    expect(summary.safeToSpend.reason).toBe("insufficient_buffer_windows");
    expect(summary.safeToSpend.horizon).toBeNull();
    expect(hiddenLines).toEqual(["[finance-engine] safe_to_spend=hidden reason=insufficient_buffer_windows"]);
    expect(status).toEqual({ kind: "held_back", line: HIDDEN_SAFE_TO_SPEND_ANSWER.pay_cycles_short });
  });

  // "short history, two paydays". Red if: the pay stream's transaction ids
  // do not reach the engine, so a short history whose pay stream names two
  // paydays is held back instead of computed.
  it("a short history whose pay stream names two paydays: computed, passed on as the engine gave it, and shown", async () => {
    // Under thirteen months of history (history() covers 390 days), a next
    // payday known, two paydays named.
    const script: Script = {
      accounts: [account("chk"), card("card", 300, null)],
      transactions: history("chk", "a"),
      outflow: [stream("netflix", "chk", 15.49)],
      inflow: [payrollNamingPaydays()],
    };
    const read = await readWith([script]);
    const engineSafe = (
      analyzeCashFlow(toPackageInput(read, DATES), {}) as unknown as {
        safeToSpend: { status: string; amountCents: number | null };
      }
    ).safeToSpend;
    expect(engineSafe.status).toBe("computed");

    const { summary, hiddenLines, status } = await throughTheScreens(script);
    expect(summary.safeToSpend.status).toBe(engineSafe.status);
    expect(summary.safeToSpend.amountCents).toBe(engineSafe.amountCents);
    expect(summary.coverage.safeToSpendShowable).toBe(true);
    expect(hiddenLines).toEqual([]);
    // The figure for this input is below zero, so the dashboard says nothing
    // is free to spend and names no size.
    const cents = summary.safeToSpend.amountCents as number;
    expect(cents).toBeLessThan(0);
    expect(status.kind).toBe("nothing");
    expect(status.line).toMatch(/^Nothing free to spend (?:until|through) [A-Z][a-z]{2} \d{1,2}$/);
    expect(JSON.stringify(status)).not.toContain((-cents / 100).toFixed(2));
  });
});
