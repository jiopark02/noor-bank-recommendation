import { describe, expect, it } from "vitest";
import {
  EXPORT_SECTIONS,
  buildAccountExport,
  type ExportRow,
  type PageRequest,
} from "../accountExport";

/**
 * The export of the first use, the tax answers, the days the user was asked
 * and the planned expenses.
 *
 * Mutations and the test each one turns red:
 *   Y1  a section or one of its columns left out, or user_id exported
 *   Y2  the rows that share a page's last day skipped, or exported twice
 *   Y4  a kind of question left out where several share a deadline and a day
 *   Y3  a page of one day alone continued, which would lose rows
 */

const USER = "11111111-1111-4111-8111-111111111111";
const IDENTITY = { id: USER, email: null, emailConfirmed: false };
const KEYS = [
  "user_first_use",
  "user_tax_answers",
  "user_tax_question_days",
  "user_planned_expenses",
];

function reader(tables: Record<string, ExportRow[]>) {
  return async (request: PageRequest) => {
    const column = request.orderColumn;
    const after = request.afterKey;
    const rows = (tables[request.table] ?? [])
      .filter((r) => r[request.filterColumn] === request.filterValue)
      .filter((r) => after === undefined || String(r[column]) > String(after))
      .sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : 1))
      .slice(0, request.limit)
      .map((r) => {
        const out: ExportRow = {};
        for (const c of request.select.split(",")) out[c.trim()] = r[c.trim()];
        return out;
      });
    return { data: rows, error: null };
  };
}

const DAYS = EXPORT_SECTIONS.filter((s) => s.key === "user_tax_question_days");

function day(due: string, asked: string, kind = "tax_due"): ExportRow {
  return { user_id: USER, due_date: due, kind, asked_on: asked };
}

describe("account export: values the user entered", () => {
  it("Y1 carries all four, without the user's id and without another user's rows", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const own: ExportRow[][] = [
      [{ first_used_at: "2027-01-02T03:04:05+00:00", first_used_date: "2027-01-01" }],
      [
        {
          id,
          due_date: "2027-04-15",
          kind: "tax_due",
          choice: "amount",
          amount_cents: 5,
          answered_at: "2027-01-02T03:04:05+00:00",
          confirmed_at: "2027-01-03T03:04:05+00:00",
        },
      ],
      [{ due_date: "2027-04-15", kind: "confirm", asked_on: "2027-01-03" }],
      [
        {
          id,
          label: "Car",
          amount_cents: 7,
          expense_date: "2027-06-01",
          is_april_tax: false,
          created_at: "2027-01-02T03:04:05+00:00",
        },
      ],
    ];
    const tables: Record<string, ExportRow[]> = {};
    KEYS.forEach((key, i) => {
      tables[key] = [
        { ...own[i][0], user_id: USER },
        { ...own[i][0], user_id: "someone-else" },
      ];
    });
    const result = await buildAccountExport(IDENTITY, reader(tables));
    expect(result.status).toBe(200);
    const body = result.body as Record<string, unknown>;
    expect(KEYS.map((key) => body[key])).toEqual(own);
  });

  it("Y2 exports every asked day once when a page ends inside one day", async () => {
    const rows = [
      day("2027-04-15", "2027-01-01"),
      day("2027-04-15", "2027-01-02"),
      day("2028-04-18", "2027-01-02"),
      day("2027-04-15", "2027-01-03"),
      day("2028-04-18", "2027-01-03"),
      day("2027-04-15", "2027-01-04"),
    ];
    const text = (list: ExportRow[]) => list.map((r) => `${r.due_date} ${r.asked_on}`).sort();
    for (const pageSize of [3, 4, 5, 6, 7]) {
      const result = await buildAccountExport(IDENTITY, reader({ user_tax_question_days: rows }), {
        sections: DAYS,
        pageSize,
      });
      expect(result.status, String(pageSize)).toBe(200);
      const out = (result.body as Record<string, ExportRow[]>).user_tax_question_days;
      expect(text(out), String(pageSize)).toEqual(text(rows));
    }
  });

  it("Y4 exports every kind of question asked about one deadline on one day", async () => {
    const kinds = ["tax_due", "tax_complete", "confirm"];
    const rows: ExportRow[] = [];
    for (const asked of ["2027-01-01", "2027-01-02", "2027-01-03"]) {
      for (const kind of kinds) rows.push(day("2027-04-15", asked, kind));
    }
    const text = (list: ExportRow[]) =>
      list.map((r) => `${r.due_date} ${r.asked_on} ${r.kind}`).sort();
    // Page ends fall before, inside and after the rows of a day.
    for (const pageSize of [4, 5, 6, 7, 8, 9, 10]) {
      const result = await buildAccountExport(IDENTITY, reader({ user_tax_question_days: rows }), {
        sections: DAYS,
        pageSize,
      });
      expect(result.status, String(pageSize)).toBe(200);
      const out = (result.body as Record<string, ExportRow[]>).user_tax_question_days;
      expect(text(out), String(pageSize)).toEqual(text(rows));
    }
  });

  it("Y3 fails rather than losing rows when one day fills a whole page", async () => {
    const rows = [
      day("2027-04-15", "2027-01-01"),
      day("2028-04-18", "2027-01-01"),
      day("2029-04-17", "2027-01-01"),
    ];
    const result = await buildAccountExport(IDENTITY, reader({ user_tax_question_days: rows }), {
      sections: DAYS,
      pageSize: 2,
    });
    expect(result.status).toBe(500);
  });
});
