/**
 * What the dashboard, the money screen and the plan say about a bank that was
 * given up because it kept updating, or because its last update is not known.
 *
 * The finance summary route is executed with the real bank adapter and the
 * real engine package; the token check, the database, the Plaid client and the
 * token decryption are faked. Its body then goes through the functions the
 * three screens draw from. What the pages themselves lay out is checked by
 * source probe.
 *
 * Mutations and the test each one turns red:
 *   `updating` given to every failed bank         -> "the cause", other failures
 *   the failed Item read left out of `updating`   -> "the cause", other failures
 *   exactly 24 hours counted as under             -> "24 hours", at the mark
 *   the age not looked at                         -> "24 hours", one millisecond short
 *   an unknown age counted as over                -> "24 hours", no usable time
 *   an old bank handed to the engine as failed    -> "the engine is told the status only"
 *   the cause put into the engine's input         -> "the engine is told the status only"
 *   the cause decided by the status alone         -> "the sentences", still preparing
 *   a sentence or a label changed                 -> "the sentences"
 *   the dashboard's sentence used when only some of the unread banks have a cause
 *                                                 -> "the sentences", one needs a sign-in
 *   a bank with a cause also named among the others -> "the sentences", plan
 *   the cause required, or an unknown one refused -> "a body without a cause"
 *   a given-up bank's state alone handed to the engine as ok
 *                                                 -> "the engine is told the status only"
 *   the same, with an update time and recurringRead "ok" as well
 *                                                 -> that one, and "no amount and no move"
 *   a button drawn for the new kinds              -> "nothing to press"
 *   the dashboard page not drawing the notes      -> "the dashboard page"
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

type Obj = Record<string, any>;

const USER = "user-a";
const NOW = "2026-11-11T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const DAY_MS = 24 * 60 * 60 * 1000;
const OLD = "2026-01-01T00:00:00+00:00";

/**
 *   ok         read
 *   updating   every /item/get names another update
 *   no_time    /item/get answers and never names an update
 *   item_down  /item/get fails
 *   mixed      one /item/get fails, the others each name another update
 *   preparing  Plaid says the transactions are not ready
 *   sign_in    Plaid says the login expired
 *   down       the bank cannot be reached
 */
type Behavior =
  | "ok"
  | "updating"
  | "no_time"
  | "item_down"
  | "mixed"
  | "preparing"
  | "sign_in"
  | "down";

interface Bank {
  name: string | null;
  does: Behavior;
  createdAt?: string | null;
}

const state = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  does: {} as Record<string, string>,
  itemCalls: {} as Record<string, number>,
  engineInputs: [] as Array<Record<string, any>>,
}));

vi.mock("@sungwon0162/cf-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sungwon0162/cf-engine")>();
  return {
    ...real,
    analyzeCashFlow: (input: Obj, profile: Obj) => {
      state.engineInputs.push(input);
      return real.analyzeCashFlow(input as never, profile as never);
    },
  };
});

vi.mock("../apiAuth", () => ({
  resolveRequestAuth: async () => ({ ok: true, user: { id: USER } }),
}));

function tableBuilder(table: string): unknown {
  const rows = table === "plaid_connections" ? state.rows : [];
  const builder: Obj = {
    select: () => builder,
    eq: () => builder,
    gt: () => builder,
    order: () => builder,
    limit: () => builder,
    abortSignal: () => builder,
    then: (onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected),
  };
  return builder;
}

vi.mock("../supabase", () => ({
  createServerClient: () => ({ from: withAcceptedConsent(tableBuilder) }),
  createAdminClient: () => {
    throw new Error("the admin client must not be used");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("../plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  isPlaidTokenCryptoConfigured: () => true,
  decryptPlaidAccessToken: (stored: string) => stored,
}));

function plaidError(code: string): Error {
  return Object.assign(new Error("Request failed with status code 400"), {
    isAxiosError: true,
    response: { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } },
  });
}

/** Pay, rent and groceries every month from the start of the read window on. */
function history(bank: string): Obj[] {
  const out: Obj[] = [];
  const add = (id: string, amount: number, date: string, primary: string, detailed: string) =>
    out.push({
      transaction_id: `${bank}-${id}`,
      account_id: `${bank}-chk`,
      amount,
      iso_currency_code: "USD",
      date,
      pending: false,
      name: id,
      merchant_name: null,
      logo_url: null,
      category: [],
      personal_finance_category: { primary, detailed, version: "v2" },
    });
  for (let back = 0; back <= 13; back++) {
    const ym = new Date(Date.UTC(2026, 10 - back, 1)).toISOString().slice(0, 7);
    if (back < 13) {
      add(`pay-${ym}`, -4200, `${ym}-01`, "INCOME", "INCOME_SALARY");
      add(`rent-${ym}`, 1500, `${ym}-02`, "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT");
    }
    add(`food-${ym}`, 431.07, `${ym}-${back < 13 ? "05" : "11"}`, "FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES");
  }
  return out;
}

function stream(bank: string, id: string, amount: number, last: string, next: string, pfc: [string, string]): Obj {
  const money = { amount, iso_currency_code: "USD", unofficial_currency_code: null };
  return {
    stream_id: `${bank}-${id}`,
    account_id: `${bank}-chk`,
    description: id,
    merchant_name: id,
    last_date: last,
    predicted_next_date: next,
    frequency: "MONTHLY",
    transaction_ids: ["2026-11", "2026-10", "2026-09"].map((m) => `${bank}-${id}-${m}`),
    average_amount: money,
    last_amount: money,
    is_active: true,
    status: "MATURE",
    personal_finance_category: { primary: pfc[0], detailed: pfc[1] },
  };
}

vi.mock("../plaid", () => ({
  isPlaidConfigured: () => true,
  plaidClient: {
    async itemGet({ access_token: bank }: Obj) {
      const call = (state.itemCalls[bank] ?? 0) + 1;
      state.itemCalls[bank] = call;
      const does = state.does[bank];
      if (does === "item_down" || (does === "mixed" && call === 1)) {
        throw plaidError("INTERNAL_SERVER_ERROR");
      }
      const at =
        does === "no_time"
          ? null
          : does === "updating" || does === "mixed"
            ? `2026-11-11T11:00:0${call}Z`
            : "2026-11-11T03:00:00Z";
      return { data: { item: {}, status: { transactions: { last_successful_update: at } } } };
    },
    async accountsGet({ access_token: bank }: Obj) {
      if (state.does[bank] === "sign_in") throw plaidError("ITEM_LOGIN_REQUIRED");
      if (state.does[bank] === "down") throw plaidError("INSTITUTION_DOWN");
      return {
        data: {
          accounts: [
            {
              account_id: `${bank}-chk`,
              name: "Checking",
              official_name: null,
              mask: "1111",
              type: "depository",
              subtype: "checking",
              balances: { current: 5000, available: 4800, limit: null, iso_currency_code: "USD" },
            },
          ],
        },
      };
    },
    async transactionsGet({ access_token: bank }: Obj) {
      if (state.does[bank] === "preparing") throw plaidError("PRODUCT_NOT_READY");
      const transactions = history(bank);
      return { data: { transactions, total_transactions: transactions.length } };
    },
    async transactionsRecurringGet({ access_token: bank }: Obj) {
      return {
        data: {
          outflow_streams: [
            stream(bank, "rent", 1500, "2026-11-02", "2026-12-02", [
              "RENT_AND_UTILITIES",
              "RENT_AND_UTILITIES_RENT",
            ]),
          ],
          inflow_streams: [
            stream(bank, "pay", -4200, "2026-11-01", "2026-12-01", ["INCOME", "INCOME_SALARY"]),
          ],
        },
      };
    },
  },
}));

import { POST as summaryPost } from "../../app/api/finance/summary/route";
import { comingUpMissingNote, dashboardMoney } from "../../app/dashboard/dashboardView";
import { moneyLoadFailedLine } from "../../app/money/moneyView";
import { planSheet, planSheetAnswer } from "../../app/plan/planSheet";
import {
  decideBankView,
  describeBankAction,
  linkedBankRows,
  parseFinanceSummaryResponse,
  parseSummaryNextAction,
  unreadCauseNotes,
} from "../bankSummaryView";
import { parsePlanAccounts } from "../planView";

/** The summary route's body for these banks. */
async function bodyFor(banks: Bank[]): Promise<Obj> {
  state.itemCalls = {};
  state.does = {};
  state.rows = banks.map((b, i) => {
    state.does[`bank${i}`] = b.does;
    return {
      user_id: USER,
      access_token: `bank${i}`,
      item_id: `item-${i}`,
      institution_name: b.name,
      status: "active",
      created_at: b.createdAt === undefined ? OLD : b.createdAt,
    };
  });
  const res = await summaryPost(
    new Request("https://noor.test/api/finance/summary", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: "{}",
    }) as unknown as NextRequest
  );
  expect(res.status).toBe(200);
  return res.json();
}

/** Every sentence, label and button the three screens draw about the banks. */
function screens(body: Obj) {
  const response = parseFinanceSummaryResponse(body);
  if (response === null) throw new Error("the body was refused");
  const view = decideBankView({ hasActiveConnection: true, fetchState: "loaded", response });
  const now = new Date(NOW);
  const money = dashboardMoney({
    view,
    response,
    planAccounts: parsePlanAccounts(body),
    nextAction: parseSummaryNextAction(body),
    timeZone: null,
    now,
  });
  const dashboard: string[] = [];
  if (money.kind === "ready") {
    if (money.updated !== null) dashboard.push(money.updated);
    if (money.reconnect !== null) dashboard.push(`[${money.reconnect.label}]`);
    dashboard.push(...money.notes, money.status.line);
    const missing = comingUpMissingNote(money, view);
    if (missing !== null) dashboard.push(missing);
  } else if (money.kind === "unavailable") {
    dashboard.push(money.line);
    if (money.reconnect !== null) dashboard.push(`[${money.reconnect.label}]`);
  } else {
    throw new Error(`unexpected ${money.kind}`);
  }
  const failed = moneyLoadFailedLine(view.figures, null);
  const answer = planSheetAnswer(true, body);
  if (answer.kind !== "loaded") throw new Error("the plan refused the body");
  return {
    dashboard,
    money: {
      sentences: (failed === null ? [] : [failed]).concat(view.actions.map(describeBankAction)),
      labels: linkedBankRows(
        response.connections.map((c) => ({
          itemId: c.itemId,
          institutionName: c.institutionName ?? "Your bank",
        })),
        response
      ).map((r) => r.statusLabel),
      // The page draws a button for these two kinds only ("nothing to press").
      buttons: view.actions
        .filter((a) => a.kind === "relink" || a.kind === "retry")
        .map((a) => (a.kind === "relink" ? `Re-link ${a.institutionName}` : "Try again")),
    },
    plan: planSheet(answer, null, now).topNote,
  };
}

beforeEach(() => {
  state.engineInputs = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const A = "First Bank";
const B = "Second Bank";
const C = "Third Bank";

/** Each case: its banks, and exactly what the screens say. */
const TABLE: Array<[string, Bank[], ReturnType<typeof screens>]> = [
  ["one bank, updating", [{ name: A, does: "updating" }], {
      dashboard: [
        "First Bank is updating its information right now. Check back in a few minutes."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is updating its information right now. Check back in a few minutes."
        ],
        labels: [
          "Updating"
        ],
        buttons: []
      },
      plan: "First Bank is updating its information right now. Check back in a few minutes."
    }],
  ["one bank, no update time for over 24 hours", [{ name: A, does: "no_time" }], {
      dashboard: [
        "We can't tell when First Bank last updated, so its accounts aren't included here."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "We can't tell when First Bank last updated, so its accounts aren't included here."
        ],
        labels: [
          "Not included"
        ],
        buttons: []
      },
      plan: "We can't tell when First Bank last updated, so its accounts aren't included here."
    }],
  [
    "one read, one updating",
    [
      { name: A, does: "ok" },
      { name: B, does: "updating" },
    ],
    {
      dashboard: [
        "Updated Nov 11",
        "Second Bank is updating its information right now. Check back in a few minutes.",
        "Not every bank was read, so there is no spending number yet.",
        "Doesn't include Second Bank"
      ],
      money: {
        sentences: [
          "Second Bank is updating its information right now. Check back in a few minutes."
        ],
        labels: [
          "Connected",
          "Updating"
        ],
        buttons: []
      },
      plan: "Second Bank is updating its information right now. Check back in a few minutes."
    },
  ],
  [
    "one updating, one needs a sign-in",
    [
      { name: A, does: "updating" },
      { name: B, does: "sign_in" },
    ],
    {
      dashboard: [
        "We couldn't read any of your banks just now.",
        "[Reconnect]"
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is updating its information right now. Check back in a few minutes.",
          "Second Bank needs you to sign in again."
        ],
        labels: [
          "Updating",
          "Sign-in needed"
        ],
        buttons: [
          "Re-link Second Bank"
        ]
      },
      plan: "We couldn't read Second Bank, so parts of this page are missing. First Bank is updating its information right now. Check back in a few minutes."
    },
  ],
  [
    "one updating, one with no update time",
    [
      { name: A, does: "updating" },
      { name: B, does: "no_time" },
    ],
    {
      dashboard: [
        "First Bank is updating its information right now. Check back in a few minutes. We can't tell when Second Bank last updated, so its accounts aren't included here."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is updating its information right now. Check back in a few minutes.",
          "We can't tell when Second Bank last updated, so its accounts aren't included here."
        ],
        labels: [
          "Updating",
          "Not included"
        ],
        buttons: []
      },
      plan: "First Bank is updating its information right now. Check back in a few minutes. We can't tell when Second Bank last updated, so its accounts aren't included here."
    },
  ],
  [
    "three banks, all updating",
    [
      { name: A, does: "updating" },
      { name: B, does: "updating" },
      { name: C, does: "updating" },
    ],
    {
      dashboard: [
        "First Bank, Second Bank and Third Bank are updating their information right now. Check back in a few minutes."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is updating its information right now. Check back in a few minutes.",
          "Second Bank is updating its information right now. Check back in a few minutes.",
          "Third Bank is updating its information right now. Check back in a few minutes."
        ],
        labels: [
          "Updating",
          "Updating",
          "Updating"
        ],
        buttons: []
      },
      plan: "First Bank, Second Bank and Third Bank are updating their information right now. Check back in a few minutes."
    },
  ],
  ["the Item read fails", [{ name: A, does: "item_down" }], {
      dashboard: [
        "We couldn't read any of your banks just now."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "We couldn't reach First Bank just now. Try again in a moment."
        ],
        labels: [
          "Couldn't reach"
        ],
        buttons: [
          "Try again"
        ]
      },
      plan: "We couldn't read First Bank, so parts of this page are missing."
    }],
  [
    "no update time, under 24 hours old",
    [{ name: A, does: "no_time", createdAt: "2026-11-11T09:00:00+00:00" }],
    {
      dashboard: [
        "We couldn't read any of your banks just now."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is still importing your transactions. Check back shortly."
        ],
        labels: [
          "Importing"
        ],
        buttons: []
      },
      plan: "We couldn't read First Bank, so parts of this page are missing."
    },
  ],
  ["still preparing after 24 hours", [{ name: A, does: "preparing" }], {
      dashboard: [
        "We couldn't read any of your banks just now."
      ],
      money: {
        sentences: [
          "We couldn't read any of your banks just now.",
          "First Bank is still importing your transactions. Check back shortly."
        ],
        labels: [
          "Importing"
        ],
        buttons: []
      },
      plan: "We couldn't read First Bank, so parts of this page are missing."
    }],
];

describe("the sentences", () => {
  it.each(TABLE)("%s", async (_name, banks, expected) => {
    expect(screens(await bodyFor(banks))).toEqual(expected);
  });
});

describe("two banks at once, in every sentence that joins names", () => {
  it("two updating, and two with no update time", async () => {
    const updating = screens(
      await bodyFor([
        { name: A, does: "updating" },
        { name: B, does: "updating" },
      ])
    );
    const said =
      "First Bank and Second Bank are updating their information right now. Check back in a few minutes.";
    expect([updating.dashboard, updating.plan]).toEqual([[said], said]);

    const unknown = screens(
      await bodyFor([
        { name: A, does: "no_time" },
        { name: B, does: "no_time" },
      ])
    );
    const cannotTell =
      "We can't tell when First Bank and Second Bank last updated, so their accounts aren't included here.";
    expect([unknown.dashboard, unknown.plan]).toEqual([[cannotTell], cannotTell]);
  });

  it("a name two connections share is said once, and a bank with no name is Your bank", async () => {
    const same = await bodyFor([
      { name: A, does: "updating" },
      { name: A, does: "updating" },
      { name: null, does: "no_time" },
    ]);
    expect(unreadCauseNotes(same.connections)).toEqual({
      notes: [
        "First Bank is updating its information right now. Check back in a few minutes.",
        "We can't tell when Your bank last updated, so its accounts aren't included here.",
      ],
      others: [],
    });
  });
});

const causes = (body: Obj) => body.connections.map((c: Obj) => [c.status, c.cause]);

describe("the cause", () => {
  it("updating goes only to a bank given up with every Item read answered; other failures have none", async () => {
    const body = await bodyFor([
      { name: "a", does: "updating" },
      { name: "b", does: "mixed" },
      { name: "c", does: "item_down" },
      { name: "d", does: "down" },
      { name: "e", does: "sign_in" },
      { name: "f", does: "ok" },
    ]);
    expect(causes(body)).toEqual([
      ["failed", "updating"],
      ["failed", undefined],
      ["failed", undefined],
      ["failed", undefined],
      ["login_required", undefined],
      ["ok", undefined],
    ]);
    // Left out, not sent as null.
    expect(body.connections.map((c: Obj) => "cause" in c)).toEqual([true, false, false, false, false, false]);
    // One failed Item read among answers is said as a bank out of reach.
    expect(screens(body).money.sentences[1]).toBe("We couldn't reach b just now. Try again in a moment.");
  });
});

describe("24 hours", () => {
  const at = async (createdAt: string | null) =>
    screens(await bodyFor([{ name: A, does: "no_time", createdAt }])).money.sentences[1];
  const IMPORTING = "First Bank is still importing your transactions. Check back shortly.";
  const NOT_INCLUDED =
    "We can't tell when First Bank last updated, so its accounts aren't included here.";

  it("one millisecond short of 24 hours: still importing", async () => {
    expect(await at(new Date(NOW_MS - DAY_MS + 1).toISOString())).toBe(IMPORTING);
  });

  it("at the mark, exactly 24 hours: not included", async () => {
    expect(await at(new Date(NOW_MS - DAY_MS).toISOString())).toBe(NOT_INCLUDED);
  });

  it("no usable time: still importing", async () => {
    expect(await at(null)).toBe(IMPORTING);
    expect(await at("not a date")).toBe(IMPORTING);
  });
});

describe("the engine is told the status only", () => {
  it("syncing after 24 hours, failed when updating, and no cause anywhere in its input", async () => {
    const body = await bodyFor([
      { name: A, does: "ok" },
      { name: B, does: "no_time" },
      { name: C, does: "updating" },
    ]);
    expect(causes(body)).toEqual([
      ["ok", undefined],
      ["syncing", "update_unknown"],
      ["failed", "updating"],
    ]);
    expect(state.engineInputs).toHaveLength(1);
    const input = state.engineInputs[0];
    expect(input.connections.map((c: Obj) => c.state)).toEqual(["ok", "syncing", "failed"]);
    expect(JSON.stringify(input)).not.toMatch(/cause|updating|update_unknown/);
  });
});

describe("a body without a cause, or with one this build does not know", () => {
  const twoBanks: Bank[] = [
    { name: A, does: "updating" },
    { name: B, does: "no_time" },
  ];
  const STATUS_ONLY = {
    dashboard: ["We couldn't read any of your banks just now."],
    money: {
      sentences: [
        "We couldn't read any of your banks just now.",
        "We couldn't reach First Bank just now. Try again in a moment.",
        "Second Bank is still importing your transactions. Check back shortly.",
      ],
      labels: ["Couldn't reach", "Importing"],
      buttons: ["Try again"],
    },
    plan: "We couldn't read First Bank and Second Bank, so parts of this page are missing.",
  };

  it("no cause: each bank is told by its status", async () => {
    const body = await bodyFor(twoBanks);
    for (const c of body.connections) delete c.cause;
    expect(screens(body)).toEqual(STATUS_ONLY);
  });

  it("an unknown cause: the same as none", async () => {
    for (const cause of ["something_new", "constructor", "", null, 7, {}]) {
      const body = await bodyFor(twoBanks);
      for (const c of body.connections) c.cause = cause;
      expect(screens(body), JSON.stringify(cause)).toEqual(STATUS_ONLY);
    }
  });

  it("a cause beside a status it does not go with: the status alone", async () => {
    const body = await bodyFor(twoBanks);
    body.connections[0].cause = "update_unknown";
    body.connections[1].cause = "updating";
    expect(screens(body)).toEqual(STATUS_ONLY);
    const read = await bodyFor([{ name: A, does: "ok" }]);
    const before = screens(read);
    read.connections[0].cause = "updating";
    expect(screens(read)).toEqual(before);
  });
});

describe("no amount and no move while a bank is given up", () => {
  const drawn = (body: Obj) => {
    const response = parseFinanceSummaryResponse(body);
    const answer = planSheetAnswer(true, body);
    if (response === null || answer.kind !== "loaded") throw new Error("the body was refused");
    const now = new Date(NOW);
    const money = dashboardMoney({
      view: decideBankView({ hasActiveConnection: true, fetchState: "loaded", response }),
      response,
      planAccounts: parsePlanAccounts(body),
      nextAction: parseSummaryNextAction(body),
      timeZone: null,
      now,
    });
    if (money.kind !== "ready") throw new Error(`unexpected ${money.kind}`);
    const sheet = planSheet(answer, null, now);
    return { status: money.status, netWorth: money.netWorth, cycle: sheet.nextCycle, step: sheet.nextStep };
  };

  it("with every bank read, both screens draw an amount", async () => {
    const all = drawn(await bodyFor([{ name: A, does: "ok" }]));
    expect(all.status.kind).not.toBe("held_back");
    expect(JSON.stringify(all.status)).toContain("$");
    expect(JSON.stringify(all.cycle)).toContain("$");
  });

  for (const does of ["updating", "no_time", "item_down"] as const) {
    it(`${does}: the dashboard and the plan draw none`, async () => {
      const some = drawn(
        await bodyFor([
          { name: A, does: "ok" },
          { name: B, does },
        ])
      );
      const line = "Not every bank was read, so there is no spending number yet.";
      expect(some.status).toEqual({ kind: "held_back", line });
      expect(JSON.stringify(some)).not.toContain("$");
      expect(some.cycle).toMatchObject({
        comingIn: line,
        goingOut: { kind: "line", line },
        leftOver: { kind: "line", line },
      });
      expect(some.step.kind).toBe("none");
    });
  }
});

// ---- the pages (source probes) ---------------------------------------------------

function page(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
}

describe("the pages", () => {
  it("nothing to press: the money screen draws a button for a re-link and a retry only", () => {
    const source = page("../../app/money/page.tsx");
    const from = source.indexOf("bankActionLines(view.actions, relinkNotice)");
    const lines = source.slice(from, source.indexOf("removeNotice !== null", from));
    expect(from).toBeGreaterThan(-1);
    const kinds = (lines.match(/action\.kind === "\w+"/g) ?? []).map((m) => m.split('"')[1]);
    expect(Array.from(new Set(kinds)).sort()).toEqual(["relink", "retry"]);
    expect(lines).not.toMatch(/action\.kind !==/);
  });

  it("the dashboard page draws every note once, between the update line and the status", () => {
    const source = page("../../app/dashboard/page.tsx");
    expect(source.match(/money\.notes/g) ?? []).toHaveLength(1);
    const at = source.indexOf("{money.notes.map((note) => (");
    expect(at).toBeGreaterThan(source.indexOf("{money.updated}"));
    expect(at).toBeLessThan(source.indexOf("<StatusCard status="));
    expect(source.slice(at, source.indexOf("<StatusCard status="))).toContain("{note}");
  });
});
