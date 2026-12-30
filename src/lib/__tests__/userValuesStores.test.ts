import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLANNED_EXPENSE_LABEL_MAX,
  isPlannedExpenseLabel,
  type PlannedExpense,
} from "../plannedExpenses";
import {
  addPlannedExpense,
  deletePlannedExpense,
  readPlannedExpenses,
  updatePlannedExpense,
} from "../plannedExpensesStore";
import { TAX_CHOICES, type TaxAnswer } from "../taxAnswer";
import {
  addTaxQuestionDay,
  confirmTaxAnswer,
  readTaxAnswers,
  readTaxQuestionDays,
  saveTaxAnswer,
} from "../taxAnswerStore";
import { TaxQuestionKind } from "../taxQuestion";
import { USER_AMOUNT_MAX_CENTS } from "../userAmount";

/**
 * The stores of tax answers, asked days and planned expenses, over a fake
 * client that records what reaches the database.
 *
 * Mutations and the test each one turns red:
 *   S1  a value the tables refuse sent to the database (any check removed)
 *   S2  an error's message, details or hint returned or logged
 *   S3  a word the function does not answer taken as an answer
 *   S4  a read without the user filter, or a bad row skipped
 *   S5  the asked day taken from anything but the server's today
 *   S6  a limit of the application and of the tables made to differ
 *   S8  the kind of a question left out, merged with another, or mixed with
 *       the kind of an answer
 *   S7  the kind left out of a save or a confirmation, or a stored kind or
 *       confirmation dropped or accepted in another form
 */

const ID = "00000000-0000-4000-8000-000000000001";
const TODAY = {
  today: "2027-04-01",
  dateBasis: "user_time_zone",
  timeZone: "America/New_York",
} as const;
const LABEL = "Surgery-LABEL-7d1";

type Answer = { data: unknown; error: unknown };

const rpcCalls: Array<[string, Record<string, unknown>]> = [];
const reads: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
let answer: Answer | (() => never);

const client = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push([fn, args]);
    return typeof answer === "function" ? answer() : answer;
  },
  from: (table: string) => ({
    select: () => ({
      eq: async (column: string, value: unknown) => {
        reads.push({ table, filters: [[column, value]] });
        return typeof answer === "function" ? answer() : answer;
      },
    }),
  }),
} as any;

let logged: unknown[][] = [];

beforeEach(() => {
  rpcCalls.length = 0;
  reads.length = 0;
  answer = { data: null, error: null };
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const EXPENSE: PlannedExpense = {
  id: ID,
  label: LABEL,
  amountCents: 654321,
  expenseDate: "2027-06-01",
  isAprilTax: false,
};
const TAX: TaxAnswer = {
  dueDate: "2027-04-15",
  kind: "tax_due",
  choice: "amount",
  amountCents: 654321,
};

describe("stores of user-entered values", () => {
  it("S1 a value the tables would refuse is answered refused and never sent", async () => {
    const expenses: Array<Record<string, unknown>> = [
      { id: "1" },
      { label: "" },
      { label: "   " },
      { label: "a\nb" },
      { label: "a\u0000b" },
      { label: "a\u0085b" },
      { label: "a\uD840" },
      { label: "\uDC00a" },
      { label: "x".repeat(81) },
      { label: 5 },
      { amountCents: 0 },
      { amountCents: -1 },
      { amountCents: 1.5 },
      { amountCents: USER_AMOUNT_MAX_CENTS + 1 },
      { amountCents: "5" },
      { amountCents: null },
      { expenseDate: "2027-02-30" },
      { expenseDate: "infinity" },
      { expenseDate: "0000-01-01" },
      { isAprilTax: null },
    ];
    for (const over of expenses) {
      for (const write of [addPlannedExpense, updatePlannedExpense]) {
        const result = await write(client, "user-a", { ...EXPENSE, ...over } as never);
        expect(result, JSON.stringify(over)).toEqual({ ok: false, code: "refused" });
      }
    }
    const answers: Array<Record<string, unknown>> = [
      { dueDate: "2027-04-16" },
      { choice: "maybe" },
      { choice: "complete", amountCents: null },
      { kind: "tax_complete", choice: "unsure", amountCents: null },
      { kind: "tax_complete", choice: "complete" },
      { kind: "tax_complete", amountCents: null },
      { kind: "other" },
      { kind: "confirm" },
      { kind: undefined },
      { kind: "toString" },
      { choice: "none" },
      { choice: "paid" },
      { amountCents: null },
      { amountCents: 0 },
      { amountCents: 0.5 },
      { amountCents: USER_AMOUNT_MAX_CENTS + 1 },
    ];
    for (const over of answers) {
      for (const write of [saveTaxAnswer, confirmTaxAnswer]) {
        const result = await write(client, "user-a", { ...TAX, ...over } as never);
        expect(result, JSON.stringify(over)).toEqual({ ok: false, code: "refused" });
      }
    }
    const due = TaxQuestionKind.TaxDue;
    const none = { ...TODAY, today: "2027-02-30" };
    for (const result of [
      await addTaxQuestionDay(client, "user-a", "2027-04-16", due, TODAY),
      await addTaxQuestionDay(client, "user-a", "2027-04-15", due, none),
      await addTaxQuestionDay(client, "user-a", "2027-04-15", "other" as never, TODAY),
      await addTaxQuestionDay(client, "user-a", "2027-04-15", undefined as never, TODAY),
    ]) {
      expect(result).toEqual({ ok: false, code: "refused" });
    }
    expect(await deletePlannedExpense(client, "user-a", "x")).toEqual({
      ok: false,
      code: "refused",
    });
    expect(rpcCalls).toEqual([]);

    // The edges are accepted, and characters are counted as the database
    // counts them: a character outside the basic plane is one.
    answer = { data: "added", error: null };
    for (const over of [
      { amountCents: 1 },
      { amountCents: USER_AMOUNT_MAX_CENTS },
      { label: "x".repeat(80) },
      { label: "\u{20000}".repeat(80) },
    ]) {
      expect((await addPlannedExpense(client, "user-a", { ...EXPENSE, ...over })).ok).toBe(true);
    }
    expect(rpcCalls).toHaveLength(4);
  });

  it("S2 a database error leaves its code and nothing else", async () => {
    const error = {
      code: "23514",
      message: `new row violates check constraint ${LABEL}`,
      details: `Failing row contains (user-a, ${ID}, ${LABEL}, 654321, 2027-06-01).`,
      hint: `hint ${LABEL} 654321`,
    };
    const calls = [
      () => addPlannedExpense(client, "user-a", EXPENSE),
      () => updatePlannedExpense(client, "user-a", EXPENSE),
      () => deletePlannedExpense(client, "user-a", ID),
      () => readPlannedExpenses(client, "user-a"),
      () => saveTaxAnswer(client, "user-a", TAX),
      () => confirmTaxAnswer(client, "user-a", TAX),
      () => readTaxAnswers(client, "user-a"),
      () => addTaxQuestionDay(client, "user-a", "2027-04-15", TaxQuestionKind.Confirm, TODAY),
      () => readTaxQuestionDays(client, "user-a"),
    ];
    for (const call of calls) {
      answer = { data: null, error };
      expect(await call()).toEqual({ ok: false, code: "23514" });
      answer = { data: null, error: { ...error, code: `23514 ${LABEL}` } };
      expect(await call()).toEqual({ ok: false, code: "invalid" });
      answer = () => {
        throw new Error(error.details);
      };
      expect(await call()).toEqual({ ok: false, code: "throw" });
    }
    expect(logged).toEqual([]);
  });

  it("S3 only the function's own words are answers", async () => {
    for (const word of ["added", "already_added", "id_conflict", "limit_reached"]) {
      answer = { data: word, error: null };
      expect(await addPlannedExpense(client, "user-a", EXPENSE)).toEqual({ ok: true, word });
    }
    for (const data of ["saved", "", null, ["added"]]) {
      answer = { data, error: null };
      expect(await addPlannedExpense(client, "user-a", EXPENSE)).toEqual({
        ok: false,
        code: "bad_answer",
      });
      const asked = await addTaxQuestionDay(
        client,
        "user-a",
        "2027-04-15",
        TaxQuestionKind.TaxDue,
        TODAY
      );
      expect(asked.ok).toBe(false);
    }
    const args = {
      p_user_id: "user-a",
      p_id: ID,
      p_label: LABEL,
      p_amount_cents: 654321,
      p_expense_date: "2027-06-01",
      p_is_april_tax: false,
    };
    expect(rpcCalls[0]).toEqual(["user_planned_expense_add", args]);

    rpcCalls.length = 0;
    for (const word of ["updated", "not_found"]) {
      answer = { data: word, error: null };
      expect(await updatePlannedExpense(client, "user-a", EXPENSE)).toEqual({ ok: true, word });
    }
    answer = { data: "added", error: null };
    expect((await updatePlannedExpense(client, "user-a", EXPENSE)).ok).toBe(false);
    expect(rpcCalls[0]).toEqual(["user_planned_expense_update", args]);
  });

  it("S4 a read is the given user's, and one bad row fails it", async () => {
    const row = {
      id: ID,
      label: LABEL,
      amount_cents: 5,
      expense_date: "2027-06-01",
      is_april_tax: true,
      created_at: "2026-12-31T00:00:00+00:00",
    };
    answer = { data: [row, { ...row, expense_date: "2027-01-01" }], error: null };
    const read = await readPlannedExpenses(client, "user-a");
    expect(read.ok && read.rows.map((r) => r.expenseDate)).toEqual(["2027-01-01", "2027-06-01"]);
    answer = { data: [row, { ...row, amount_cents: null }], error: null };
    expect(await readPlannedExpenses(client, "user-a")).toEqual({ ok: false, code: "bad_row" });

    const asked = { due_date: "2027-04-15", kind: "confirm", asked_on: "2027-04-01" };
    answer = { data: [asked], error: null };
    expect(await readTaxQuestionDays(client, "user-a")).toEqual({
      ok: true,
      rows: [
        { dueDate: "2027-04-15", questionKind: TaxQuestionKind.Confirm, askedOn: "2027-04-01" },
      ],
    });
    answer = { data: [asked, { ...asked, asked_on: null }], error: null };
    expect((await readTaxQuestionDays(client, "user-a")).ok).toBe(false);

    for (const made of reads) expect(made.filters).toEqual([["user_id", "user-a"]]);
    expect(reads.map((r) => r.table)).toEqual([
      "user_planned_expenses",
      "user_planned_expenses",
      "user_tax_question_days",
      "user_tax_question_days",
    ]);
  });

  it("S5 the asked day is the server's reading of the user's today", async () => {
    answer = { data: "already_added", error: null };
    expect(
      await addTaxQuestionDay(client, "user-a", "2027-04-15", TaxQuestionKind.TaxDue, TODAY)
    ).toEqual({ ok: true, word: "already_added" });
    expect(rpcCalls).toEqual([
      [
        "user_tax_question_day_add",
        {
          p_user_id: "user-a",
          p_due_date: "2027-04-15",
          p_kind: "tax_due",
          p_asked_on: "2027-04-01",
        },
      ],
    ]);
  });

  it("S8 three kinds of question about one deadline on one day are three records", async () => {
    const kinds = [TaxQuestionKind.TaxDue, TaxQuestionKind.TaxComplete, TaxQuestionKind.Confirm];
    answer = { data: "added", error: null };
    for (const kind of kinds) {
      expect(await addTaxQuestionDay(client, "user-a", "2027-04-15", kind, TODAY)).toEqual({
        ok: true,
        word: "added",
      });
    }
    expect(rpcCalls.map(([, args]) => args.p_kind)).toEqual(["tax_due", "tax_complete", "confirm"]);

    const rows = kinds.map((kind) => ({
      due_date: "2027-04-15",
      kind,
      asked_on: "2027-04-01",
    }));
    answer = { data: rows, error: null };
    const read = await readTaxQuestionDays(client, "user-a");
    expect(read.ok && read.rows.map((r) => r.questionKind).sort()).toEqual(kinds.slice().sort());

    for (const kind of [null, undefined, "other"]) {
      answer = { data: [{ ...rows[0], kind }], error: null };
      expect(await readTaxQuestionDays(client, "user-a")).toEqual({ ok: false, code: "bad_row" });
    }
  });

  it("S7 a save and a confirmation carry the kind, and a read carries both moments", async () => {
    const complete: TaxAnswer = {
      dueDate: "2027-04-15",
      kind: "tax_complete",
      choice: "complete",
      amountCents: null,
    };
    for (const word of ["saved", "unchanged"]) {
      answer = { data: word, error: null };
      expect(await saveTaxAnswer(client, "user-a", complete)).toEqual({ ok: true, word });
    }
    for (const word of ["confirmed", "already_confirmed", "changed", "missing"]) {
      answer = { data: word, error: null };
      expect(await confirmTaxAnswer(client, "user-a", TAX)).toEqual({ ok: true, word });
    }
    answer = { data: "saved", error: null };
    expect((await confirmTaxAnswer(client, "user-a", TAX)).ok).toBe(false);
    expect(rpcCalls[0]).toEqual([
      "user_tax_answer_save",
      {
        p_user_id: "user-a",
        p_due_date: "2027-04-15",
        p_kind: "tax_complete",
        p_choice: "complete",
        p_amount_cents: null,
      },
    ]);
    expect(rpcCalls[2]).toEqual([
      "user_tax_answer_confirm",
      {
        p_user_id: "user-a",
        p_due_date: "2027-04-15",
        p_kind: "tax_due",
        p_choice: "amount",
        p_amount_cents: 654321,
      },
    ]);

    const row = {
      due_date: "2027-04-15",
      kind: "tax_complete",
      choice: "complete",
      amount_cents: null,
      answered_at: "2027-01-02T03:04:05+00:00",
      confirmed_at: "2027-01-03T03:04:05+00:00",
    };
    answer = { data: [row], error: null };
    expect(await readTaxAnswers(client, "user-a")).toEqual({
      ok: true,
      rows: [
        { ...complete, answeredAt: row.answered_at, confirmedAt: "2027-01-03T03:04:05+00:00" },
      ],
    });
    for (const over of [{ kind: "tax_due" }, { kind: null }, { confirmed_at: "" }, { confirmed_at: undefined }]) {
      answer = { data: [{ ...row, ...over }], error: null };
      expect(await readTaxAnswers(client, "user-a"), JSON.stringify(over)).toEqual({
        ok: false,
        code: "bad_row",
      });
    }
  });

  it("S6 the application's limits are the tables' limits", () => {
    const sql = readFileSync(
      path.resolve(
        __dirname,
        "../../../supabase/migrations/20261231120000_user_entered_values.sql"
      ),
      "utf8"
    ).replace(/--[^\n]*/g, "");
    const limits = sql.match(/amount_cents <= (\d+)/g) ?? [];
    expect(limits.length).toBeGreaterThan(0);
    for (const limit of limits) expect(limit).toBe(`amount_cents <= ${USER_AMOUNT_MAX_CENTS}`);
    expect(sql).toContain(`char_length(label) <= ${PLANNED_EXPENSE_LABEL_MAX}`);
    for (const [kind, choices] of Object.entries(TAX_CHOICES)) {
      const list = choices.map((c) => `'${c}'`).join(", ");
      expect(sql).toContain(`(kind = '${kind}' and choice in (${list}))`);
    }
    const questions = Object.values(TaxQuestionKind).map((k) => `'${k}'`).join(", ");
    expect(sql).toContain(`check (kind in (${questions}))`);
    expect(sql).toContain("label !~ '[\\u0001-\\u001F\\u007F-\\u009F]'");
    for (const unit of [0x01, 0x1f, 0x7f, 0x9f]) {
      expect(isPlannedExpenseLabel(`a${String.fromCharCode(unit)}`), String(unit)).toBe(false);
    }
    for (const unit of [0x20, 0x7e, 0xa0]) {
      expect(isPlannedExpenseLabel(`a${String.fromCharCode(unit)}`), String(unit)).toBe(true);
    }
  });
});
