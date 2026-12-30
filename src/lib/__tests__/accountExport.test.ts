import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  buildAccountExport,
  EXPORT_PAGE_SIZE,
  EXPORT_SECTIONS,
  makeSupabasePageReader,
  type ExportKeyType,
  type ExportRow,
  type ExportSection,
  type PageRequest,
  type ReadPage,
} from "../accountExport";

/**
 * GET /api/account/export, executed through buildAccountExport with a fake
 * page reader (no vi.mock, no auth boundary — the route is probed by source
 * at the end).
 *
 * The fake answers a page the way the keyset asks PostgreSQL to: the caller's
 * rows, ordered by the section's key, those greater than afterKey, at most
 * `limit` of them, projected to the select. Its comparison follows the key
 * type — uuid as the canonical lowercase string, int8 as a number — and it
 * refuses an int8 key that arrives as anything but a number. Whether this is
 * how PostgreSQL and PostgREST compare `gt` on these columns is checked live,
 * not here.
 */

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
/** The caller with no confirmed address: no section is read by an address. */
const UNCONFIRMED = { id: USER, email: null, emailConfirmed: false };
/** The caller with a confirmed address, as the auth server might return it. */
const CONFIRMED = { id: USER, email: " Person@Example.TEST ", emailConfirmed: true };
const CONFIRMED_ADDRESS = "person@example.test";

function uuidFor(i: number): string {
  return `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
}

function compareKeys(a: unknown, b: unknown, type: ExportKeyType): number {
  if (type === "int8") return (a as number) - (b as number);
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function project(row: ExportRow, select: string): ExportRow {
  if (select === "*") return { ...row };
  const out: ExportRow = {};
  for (const column of select.split(",").map((c) => c.trim())) {
    out[column] = row[column];
  }
  return out;
}

type FakeOptions = {
  /** Answer with an error on this call number (1-based) for this table. */
  failOn?: { table: string; call: number };
};

function fakeReader(
  rowsByTable: Record<string, ExportRow[]>,
  sections: readonly ExportSection[] = EXPORT_SECTIONS,
  options: FakeOptions = {}
) {
  const calls: PageRequest[] = [];
  const keyTypes: Record<string, ExportKeyType> = {};
  for (const s of sections) keyTypes[s.table] = s.orderKeyType;

  const readPage: ReadPage = async (request) => {
    calls.push({ ...request });
    const callNumber = calls.filter((c) => c.table === request.table).length;
    if (
      options.failOn &&
      options.failOn.table === request.table &&
      options.failOn.call === callNumber
    ) {
      return { data: null, error: { message: "boom" } };
    }

    const type = keyTypes[request.table];
    if (
      type === "int8" &&
      request.afterKey !== undefined &&
      typeof request.afterKey !== "number"
    ) {
      return { data: null, error: { message: "int8 key compared as text" } };
    }

    const rows = (rowsByTable[request.table] ?? [])
      .filter((r) => r[request.filterColumn] === request.userId)
      .filter(
        (r) =>
          request.afterKey === undefined ||
          compareKeys(r[request.orderColumn], request.afterKey, type) > 0
      )
      .sort((a, b) =>
        compareKeys(a[request.orderColumn], b[request.orderColumn], type)
      )
      .slice(0, request.limit)
      .map((r) => project(r, request.select));
    return { data: rows, error: null };
  };

  return { readPage, calls };
}

function sectionFor(table: string): ExportSection {
  const section = EXPORT_SECTIONS.find((s) => s.table === table);
  if (!section) throw new Error(`no section for ${table}`);
  return section;
}

/** chat_messages rows for USER, inserted in reverse key order, plus noise. */
function messages(n: number): ExportRow[] {
  const rows: ExportRow[] = [];
  for (let i = n - 1; i >= 0; i--) {
    rows.push({ id: uuidFor(i), user_id: USER, content: `m${i}` });
  }
  rows.push({ id: uuidFor(n + 5), user_id: OTHER, content: "not yours" });
  return rows;
}

function plaidRows(ids: number[]): ExportRow[] {
  return ids.map((id) => ({
    id,
    user_id: USER,
    institution_name: `bank${id}`,
    status: "active",
    item_id: `item${id}`,
    access_token: "v1:secret",
  }));
}

const MESSAGES = sectionFor("chat_messages");
const PLAID = sectionFor("plaid_connections");

function callsFor(calls: PageRequest[], table: string): PageRequest[] {
  return calls.filter((c) => c.table === table);
}

async function exportOf(
  rowsByTable: Record<string, ExportRow[]>,
  sections: readonly ExportSection[],
  options: FakeOptions = {},
  pageSize?: number
) {
  const fake = fakeReader(rowsByTable, sections, options);
  const result = await buildAccountExport(UNCONFIRMED, fake.readPage, {
    sections,
    pageSize,
  });
  return { result, calls: fake.calls };
}

describe("account export: keyset page boundaries", () => {
  it("E1 exactly one full page: the second read asks after the last key, is empty and ends the section", async () => {
    const { result, calls } = await exportOf(
      { chat_messages: messages(EXPORT_PAGE_SIZE) },
      [MESSAGES]
    );
    expect(result.status).toBe(200);

    const reads = callsFor(calls, "chat_messages");
    expect(reads).toHaveLength(2);
    expect(reads[0].afterKey).toBeUndefined();
    expect(reads[1].afterKey).toBe(uuidFor(EXPORT_PAGE_SIZE - 1));

    const ids = (result.body.chat_messages as ExportRow[]).map((r) => r.id);
    const expected = Array.from({ length: EXPORT_PAGE_SIZE }, (_, i) => uuidFor(i));
    expect(ids).toEqual(expected);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("E2 one row past a full page: the second read asks after the last key of page one and returns the rest", async () => {
    const n = EXPORT_PAGE_SIZE + 1;
    const { result, calls } = await exportOf({ chat_messages: messages(n) }, [
      MESSAGES,
    ]);
    expect(result.status).toBe(200);

    const reads = callsFor(calls, "chat_messages");
    expect(reads).toHaveLength(2);
    expect(reads[1].afterKey).toBe(uuidFor(EXPORT_PAGE_SIZE - 1));

    const ids = (result.body.chat_messages as ExportRow[]).map((r) => r.id);
    expect(ids).toEqual(Array.from({ length: n }, (_, i) => uuidFor(i)));
    expect(new Set(ids).size).toBe(n);
  });

  it("E2 one row past a full page, int8 key: every row once, the key passed on as the number it is", async () => {
    const ids = Array.from({ length: EXPORT_PAGE_SIZE + 1 }, (_, i) => i + 1);
    const { result, calls } = await exportOf(
      { plaid_connections: plaidRows([...ids].reverse()) },
      [PLAID]
    );
    expect(result.status).toBe(200);

    const reads = callsFor(calls, "plaid_connections");
    expect(reads).toHaveLength(2);
    expect(reads[1].afterKey).toBe(EXPORT_PAGE_SIZE);

    const items = (result.body.plaid_connections as ExportRow[]).map((r) => r.item_id);
    expect(items).toEqual(ids.map((id) => `item${id}`));
    expect(new Set(items).size).toBe(ids.length);
  });

  it("E2b int8 keys are ordered as numbers, not as text", async () => {
    expect(PLAID.orderKeyType).toBe("int8");
    // As text, "10" < "11" < "9"; as numbers, 9 < 10 < 11.
    const { result, calls } = await exportOf(
      { plaid_connections: plaidRows([11, 9, 10]) },
      [PLAID],
      {},
      2
    );
    expect(result.status).toBe(200);
    const reads = callsFor(calls, "plaid_connections");
    expect(reads[1].afterKey).toBe(10);
    expect(typeof reads[1].afterKey).toBe("number");
    const items = (result.body.plaid_connections as ExportRow[]).map((r) => r.item_id);
    expect(items).toEqual(["item9", "item10", "item11"]);
  });

  it("E3 no rows: every section is present as an empty array after one read each", async () => {
    // A confirmed address, so the sections read by it are read too. Two
    // sections can read one table, so reads are counted per table and filter
    // column. An unconfirmed caller's address sections are covered elsewhere.
    const fake = fakeReader({}, EXPORT_SECTIONS);
    const result = await buildAccountExport(CONFIRMED, fake.readPage);
    const calls = fake.calls;
    expect(result.status).toBe(200);
    for (const section of EXPORT_SECTIONS) {
      expect(result.body[section.key], section.key).toEqual([]);
      expect(
        calls.filter(
          (c) => c.table === section.table && c.filterColumn === section.filterColumn
        ),
        section.key
      ).toHaveLength(1);
    }
    expect(calls).toHaveLength(EXPORT_SECTIONS.length);
  });
});

describe("account export: failure", () => {
  it("E4 an error on a middle page fails the whole export and stops reading that section", async () => {
    const { result, calls } = await exportOf(
      { chat_messages: messages(EXPORT_PAGE_SIZE * 2 + 500) },
      EXPORT_SECTIONS,
      { failOn: { table: "chat_messages", call: 2 } }
    );
    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: "Failed to export some of your data. Please retry.",
    });
    expect(result.status === 500 && result.failedSections).toEqual([
      "chat_messages",
    ]);
    expect(callsFor(calls, "chat_messages")).toHaveLength(2);
  });

  it("a full page whose rows lack the key fails the export instead of restarting the section", async () => {
    let reads = 0;
    const readPage: ReadPage = async (request) => {
      reads += 1;
      return {
        data: Array.from({ length: request.limit }, () => ({ content: "x" })),
        error: null,
      };
    };
    const result = await buildAccountExport(UNCONFIRMED, readPage, {
      sections: [MESSAGES],
    });
    expect(result.status).toBe(500);
    expect(reads).toBe(1);
  });
});

describe("account export: what each section reads", () => {
  /** The filter column each section is read by, keyed by section. */
  const EXPECTED_FILTER: Record<string, string> = {
    users: "id",
    survey_responses: "user_id",
    chat_sessions: "user_id",
    chat_messages: "user_id",
    chat_summaries: "user_id",
    user_facts: "user_id",
    plaid_connections: "user_id",
    llm_calls: "user_id",
    chat_usage_reservations: "user_id",
    email_confirmation_sends: "user_id",
    plaid_link_token_issues: "user_id",
    household_members: "user_id",
    share_grants: "owner_user_id",
    share_prompt_answers: "owner_user_id",
    chat_shared_sources: "user_id",
    chat_shared_summaries: "user_id",
    chat_shared_summary_sources: "user_id",
    goals: "owner_user_id",
    household_invites: "invited_by",
    household_invite_issues: "user_id",
    account_reauth_codes: "user_id",
    user_engine_settings: "user_id",
    joint_goals_created: "created_by",
    household_invites_received: "invitee_email",
  };

  /** The sections read by the caller's confirmed address; every other is read by their id. */
  const BY_ADDRESS = ["household_invites_received"];

  /** Each table's primary key, the column the keyset pages on. */
  const EXPECTED_ORDER: Record<string, string> = {
    users: "id",
    survey_responses: "id",
    chat_sessions: "id",
    chat_messages: "id",
    chat_summaries: "id",
    user_facts: "id",
    plaid_connections: "id",
    llm_calls: "id",
    chat_usage_reservations: "id",
    email_confirmation_sends: "user_id",
    plaid_link_token_issues: "user_id",
    household_members: "id",
    share_grants: "id",
    share_prompt_answers: "id",
    chat_shared_sources: "id",
    chat_shared_summaries: "id",
    chat_shared_summary_sources: "id",
    goals: "id",
    household_invites: "id",
    household_invite_issues: "user_id",
    account_reauth_codes: "user_id",
    user_engine_settings: "user_id",
  };

  it("E5 the file carries exactly these top-level keys", async () => {
    const { result } = await exportOf({}, EXPORT_SECTIONS);
    expect(result.status).toBe(200);
    expect(Object.keys(result.body).sort()).toEqual(
      [
        "exported_at",
        "user_id",
        "users",
        "survey_responses",
        "chat_sessions",
        "chat_messages",
        "chat_summaries",
        "user_facts",
        "plaid_connections",
        "llm_calls",
        "chat_usage_reservations",
        "email_confirmation_sends",
        "plaid_link_token_issues",
        "household_members",
        "share_grants",
        "share_prompt_answers",
        "chat_shared_sources",
        "chat_shared_summaries",
        "chat_shared_summary_sources",
        "goals",
        "household_invites",
        "household_invite_issues",
        "account_reauth_codes",
        "user_engine_settings",
        "joint_goals_created",
        "household_invites_received",
      ].sort()
    );
  });

  it("E6 no section reads a table the drop migration removes", () => {
    // Read from the migration itself, so a table added to it is covered here
    // without a second list to keep in step.
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../../supabase/migrations/20261104130000_drop_unused_legacy_tables.sql",
          import.meta.url
        )
      ),
      "utf8"
    )
      .replace(/\r\n?/g, "\n")
      .replace(/--[^\n]*/g, "");
    const DROPPED: string[] = [];
    const drop = /drop table if exists public\.([a-z_][a-z0-9_]*);/g;
    let match: RegExpExecArray | null;
    while ((match = drop.exec(migration)) !== null) DROPPED.push(match[1]);
    // An empty list would let every section pass.
    expect(DROPPED.length).toBeGreaterThan(0);
    expect(DROPPED).toContain("posts");
    for (const section of EXPORT_SECTIONS) {
      expect(DROPPED, section.key).not.toContain(section.table);
    }
  });

  it("E7 every read is filtered by the caller's id, or by their confirmed address where the section says so, on the expected column", async () => {
    const fake = fakeReader({}, EXPORT_SECTIONS);
    await buildAccountExport(CONFIRMED, fake.readPage);
    const calls = fake.calls;
    expect(calls.length).toBe(EXPORT_SECTIONS.length);
    for (const section of EXPORT_SECTIONS) {
      const call = calls.find(
        (c) => c.table === section.table && c.filterColumn === section.filterColumn
      );
      expect(call, section.key).toBeDefined();
      expect(call?.userId, section.key).toBe(USER);
      expect(call?.filterColumn, section.key).toBe(EXPECTED_FILTER[section.key]);
      expect(call?.filterValue, section.key).toBe(
        BY_ADDRESS.indexOf(section.key) === -1 ? USER : CONFIRMED_ADDRESS
      );
    }
    expect(EXPORT_SECTIONS.map((s) => s.key).sort()).toEqual(
      Object.keys(EXPECTED_FILTER).sort()
    );
  });

  it("E8 every section pages on its table's primary key", () => {
    for (const section of EXPORT_SECTIONS) {
      expect(section.orderColumn, section.table).toBe(
        EXPECTED_ORDER[section.table]
      );
    }
  });

  it("E9 the page size does not exceed the PostgREST row cap and is the one every read uses", async () => {
    expect(EXPORT_PAGE_SIZE).toBeGreaterThan(0);
    expect(EXPORT_PAGE_SIZE).toBeLessThanOrEqual(1000);
    const { calls } = await exportOf({}, EXPORT_SECTIONS);
    for (const call of calls) expect(call.limit).toBe(EXPORT_PAGE_SIZE);
  });

  it("E13 a key selected only for paging is removed from the output; keys that are columns stay", async () => {
    const { result, calls } = await exportOf(
      {
        plaid_connections: plaidRows([1, 2]),
        chat_messages: messages(2),
        email_confirmation_sends: [
          {
            user_id: USER,
            last_sent_at: "2026-11-04T00:00:00Z",
            window_start: "2026-11-03T12:00:00Z",
            window_count: 2,
          },
          {
            user_id: OTHER,
            last_sent_at: "2026-11-04T00:00:00Z",
            window_start: "2026-11-04T00:00:00Z",
            window_count: 1,
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);

    expect(callsFor(calls, "plaid_connections")[0].select).toBe(
      "institution_name, status, item_id, id, account_count"
    );
    // id is an exported column of plaid_connections, so it stays; the key
    // removed after paging is checked on email_confirmation_sends below.
    for (const row of result.body.plaid_connections as ExportRow[]) {
      expect(Object.keys(row)).toEqual(["institution_name", "status", "item_id", "id", "account_count"]);
    }
    for (const row of result.body.chat_messages as ExportRow[]) {
      expect(row).toHaveProperty("id");
    }

    expect(callsFor(calls, "email_confirmation_sends")[0].select).toBe(
      "last_sent_at, window_start, window_count, user_id"
    );
    expect(result.body.email_confirmation_sends).toEqual([
      {
        last_sent_at: "2026-11-04T00:00:00Z",
        window_start: "2026-11-03T12:00:00Z",
        window_count: 2,
      },
    ]);
  });
});

describe("account export: explicit column lists match the schema", () => {
  const MIGRATIONS_DIR = new URL("../../../supabase/migrations/", import.meta.url);

  /**
   * Normalizes line endings and strips SQL line comments, so a statement
   * quoted in a comment (a reversal block, an example) is not read as a
   * schema change. Every text the column computation sees goes through here.
   */
  function prepareMigrationText(raw: string): string {
    return raw
      .replace(/\r\n?/g, "\n")
      .replace(/--[^\n]*/g, "");
  }

  function readMigration(name: string): string {
    return prepareMigrationText(
      readFileSync(fileURLToPath(new URL(name, MIGRATIONS_DIR)), "utf8")
    );
  }

  const MIGRATION_FILES = readdirSync(fileURLToPath(MIGRATIONS_DIR))
    .filter((name) => name.endsWith(".sql"))
    .sort();

  /**
   * The table's columns as the given migration texts leave them, in order:
   * the CREATE TABLE's column lines, then every later ADD COLUMN / DROP
   * COLUMN on the table. Pure, so it can be run on synthetic texts.
   */
  function migrationColumnsFrom(
    table: string,
    texts: readonly string[]
  ): { columns: string[]; created: number } {
    const columns: string[] = [];
    let created = 0;
    const createHead = `create table if not exists public.${table} (`;
    const alterHead = new RegExp(
      `alter table (?:if exists )?(?:only )?public\\.${table}\\b([\\s\\S]*?);`,
      "gi"
    );
    for (const text of texts) {
      const start = text.indexOf(createHead);
      if (start !== -1) {
        created += 1;
        const end = text.indexOf("\n);", start);
        const body = text.slice(start + createHead.length, end);
        const constraint = body.indexOf("\n  constraint ");
        const columnPart = constraint === -1 ? body : body.slice(0, constraint);
        const pattern = /^ {2}([a-z_]+) /gm;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(columnPart)) !== null) columns.push(match[1]);
      }
      let alter: RegExpExecArray | null;
      alterHead.lastIndex = 0;
      while ((alter = alterHead.exec(text)) !== null) {
        const clause = /\b(add|drop) column (?:if (?:not )?exists )?([a-z_]+)/gi;
        let change: RegExpExecArray | null;
        while ((change = clause.exec(alter[1])) !== null) {
          const column = change[2].toLowerCase();
          if (change[1].toLowerCase() === "add") {
            columns.push(column);
          } else {
            const at = columns.indexOf(column);
            if (at !== -1) columns.splice(at, 1);
          }
        }
      }
    }
    return { columns, created };
  }

  /** The table's columns as the repository's migrations leave them. */
  function migrationColumns(table: string): string[] {
    const { columns, created } = migrationColumnsFrom(
      table,
      MIGRATION_FILES.map(readMigration)
    );
    expect(created, `CREATE TABLE for ${table}`).toBe(1);
    return columns;
  }

  const SYNTHETIC_CREATE =
    "create table if not exists public.users (\n" +
    "  id uuid primary key,\n" +
    "  email text not null\n" +
    ");\n";
  const SYNTHETIC_ADD_STATUS =
    "alter table public.users\n  add column status text not null default 'active';\n";

  it("E15 a drop column quoted in a comment after the real add does not remove the column", () => {
    // Read as a statement, the comment would hide a column the database has.
    const { columns } = migrationColumnsFrom("users", [
      prepareMigrationText(SYNTHETIC_CREATE),
      prepareMigrationText(
        SYNTHETIC_ADD_STATUS + "-- alter table public.users drop column status;\n"
      ),
    ]);
    expect(columns).toEqual(["id", "email", "status"]);
  });

  it("E17 the real migration files are read through the comment stripping", () => {
    // E15 and E16 call prepareMigrationText directly; this holds that the
    // files the column computation reads go through it too. The integrity
    // migration quotes its reversal, a drop of status, only in its header.
    const text = readMigration(
      "20261107130000_add_integrity_constraints_users_plaid_connections.sql"
    );
    expect(text).toContain("add column status");
    expect(text).not.toContain("drop column status");
  });

  it("E16 an add column quoted in a comment does not add a column", () => {
    // Read as a statement, the comment would report a column the database
    // lacks, and an export selecting it would pass here and fail with 42703.
    const { columns } = migrationColumnsFrom("users", [
      prepareMigrationText(SYNTHETIC_CREATE),
      prepareMigrationText(
        SYNTHETIC_ADD_STATUS + "-- alter table public.users add column ghost text;\n"
      ),
    ]);
    expect(columns).toEqual(["id", "email", "status"]);
  });

  const EXPLICIT = [
    "chat_sessions",
    "chat_usage_reservations",
    "email_confirmation_sends",
    "plaid_link_token_issues",
    "household_members",
    "share_grants",
    "share_prompt_answers",
    "chat_shared_sources",
    "chat_shared_summaries",
    "chat_shared_summary_sources",
    "goals",
    "household_invite_issues",
    "account_reauth_codes",
    "user_engine_settings",
  ];

  /**
   * Columns a section leaves out on purpose, beyond its filter column.
   * share_grants.grantee_user_id and share_prompt_answers.grantee_user_id:
   * the other member's identifier is their personal data, so it is not
   * exported to the person who shared or was asked.
   * chat_shared_sources.owner_user_id and chat_shared_sources.resource_id:
   * the person who shared a bank connection, and the row id of that
   * person's connection. Both identify another person's data, so neither is
   * exported to the person it was shared with.
   * chat_shared_summary_sources.owner_user_id and
   * chat_shared_summary_sources.resource_id: the same two, on the rows that
   * say which shared connection a summary was made from.
   * account_reauth_codes.code_hash: the keyed hash of a one-time code,
   * nothing the user entered or can use.
   * account_reauth_codes.verified_session_id: an internal session
   * identifier, nothing the user can use.
   */
  const NOT_EXPORTED: Readonly<Record<string, readonly string[]>> = {
    share_grants: ["grantee_user_id"],
    share_prompt_answers: ["grantee_user_id"],
    chat_shared_sources: ["owner_user_id", "resource_id"],
    chat_shared_summary_sources: ["owner_user_id", "resource_id"],
    account_reauth_codes: ["code_hash", "verified_session_id"],
  };

  for (const table of EXPLICIT) {
    it(`E10 ${table}: the export's columns are the table's columns minus its filter column and the columns it leaves out on purpose`, () => {
      const section = sectionFor(table);
      expect(section.columns).not.toBe("*");
      const exported = section.columns.split(", ");
      const schema = migrationColumns(table);
      const left = NOT_EXPORTED[table] ?? [];
      expect(schema).toContain(section.filterColumn);
      // A left-out column must exist, so this list cannot outlive the schema.
      for (const column of left) {
        expect(schema, `${table}.${column}`).toContain(column);
        expect(exported, `${table}.${column}`).not.toContain(column);
      }
      expect(new Set(exported).size).toBe(exported.length);
      expect([...exported].sort()).toEqual(
        schema.filter((c) => c !== section.filterColumn && !left.includes(c)).sort()
      );
    });
  }

  it("E10 every table with a left-out column is checked by E10", () => {
    for (const table of Object.keys(NOT_EXPORTED)) {
      expect(EXPLICIT).toContain(table);
    }
  });

  it("E19 neither share section's rows carry grantee_user_id, executed", async () => {
    // The other member's identifier is their personal data: it is not
    // exported to the person who shared, or was asked whether to share.
    const GRANTEE = "33333333-3333-4333-8333-333333333333";
    const { result } = await exportOf(
      {
        share_grants: [
          {
            id: uuidFor(1),
            owner_user_id: USER,
            grantee_user_id: GRANTEE,
            household_id: uuidFor(9),
            resource_type: "plaid_connection",
            resource_id: 7,
            scope: "view",
            granted_at: "2026-11-21T00:00:00Z",
            revoked_at: null,
          },
        ],
        share_prompt_answers: [
          {
            id: uuidFor(2),
            owner_user_id: USER,
            grantee_user_id: GRANTEE,
            household_id: uuidFor(9),
            resource_id: 7,
            answered_at: "2026-11-21T00:00:00Z",
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    for (const key of ["share_grants", "share_prompt_answers"]) {
      const rows = result.body[key] as ExportRow[];
      expect(rows.length, key).toBe(1);
      expect(Object.keys(rows[0]), key).not.toContain("grantee_user_id");
      expect(Object.keys(rows[0]), key).not.toContain("owner_user_id");
    }
    expect(JSON.stringify(result.body)).not.toContain(GRANTEE);
  });

  it("E22 a chat_shared_sources row carries neither the owner's id nor their connection's row id, and only the caller's rows are exported, executed", async () => {
    // The person who shared and their bank connection's row id identify
    // another person's data: neither is exported to the person the
    // connection was shared with. Sentinel values, so their absence from
    // the whole file is checked too.
    const SHARER = "55555555-5555-4555-8555-555555555555";
    const CONNECTION_ROW_ID = 918273645;
    const { result } = await exportOf(
      {
        chat_shared_sources: [
          {
            id: uuidFor(1),
            session_id: uuidFor(21),
            user_id: USER,
            owner_user_id: SHARER,
            resource_type: "plaid_connection",
            resource_id: CONNECTION_ROW_ID,
            first_shared_at: "2026-11-22T09:15:30.123456+00:00",
            created_at: "2026-11-22T09:15:31Z",
          },
          {
            id: uuidFor(2),
            session_id: uuidFor(22),
            user_id: OTHER,
            owner_user_id: USER,
            resource_type: "plaid_connection",
            resource_id: 7,
            first_shared_at: "2026-11-22T10:00:00Z",
            created_at: "2026-11-22T10:00:01Z",
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    const rows = result.body.chat_shared_sources as ExportRow[];
    // The second row is another person's session that the caller shared
    // into: it is that person's, read by user_id, and not exported here.
    expect(rows).toEqual([
      {
        id: uuidFor(1),
        session_id: uuidFor(21),
        resource_type: "plaid_connection",
        first_shared_at: "2026-11-22T09:15:30.123456+00:00",
        created_at: "2026-11-22T09:15:31Z",
      },
    ]);
    expect(Object.keys(rows[0])).not.toContain("owner_user_id");
    expect(Object.keys(rows[0])).not.toContain("resource_id");
    expect(Object.keys(rows[0])).not.toContain("user_id");
    const file = JSON.stringify(result.body);
    expect(file).not.toContain(SHARER);
    expect(file).not.toContain(String(CONNECTION_ROW_ID));
    expect(file).not.toContain(uuidFor(22));
  });

  it("E23 a shared summary and its source rows carry neither the owner's id nor their connection's row id, and only the caller's rows are exported, executed", async () => {
    // Sentinel values, so their absence from the whole file is checked too.
    const SHARER = "66666666-6666-4666-8666-666666666666";
    const CONNECTION_ROW_ID = 564738291;
    const { result } = await exportOf(
      {
        chat_shared_summaries: [
          {
            id: uuidFor(31),
            session_id: uuidFor(41),
            user_id: USER,
            summary: "They agreed to save for a deposit.",
            topics: ["saving"],
            message_count: 6,
            generated_by_model: "model-x",
            created_at: "2026-11-28T09:00:00Z",
          },
          {
            id: uuidFor(32),
            session_id: uuidFor(42),
            user_id: OTHER,
            summary: "another person's summary",
            topics: [],
            message_count: 2,
            generated_by_model: "model-x",
            created_at: "2026-11-28T10:00:00Z",
          },
        ],
        chat_shared_summary_sources: [
          {
            id: uuidFor(51),
            summary_id: uuidFor(31),
            user_id: USER,
            owner_user_id: SHARER,
            resource_type: "plaid_connection",
            resource_id: CONNECTION_ROW_ID,
            created_at: "2026-11-28T09:00:00Z",
          },
          {
            id: uuidFor(52),
            summary_id: uuidFor(32),
            user_id: OTHER,
            owner_user_id: USER,
            resource_type: "plaid_connection",
            resource_id: 7,
            created_at: "2026-11-28T10:00:00Z",
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    expect(result.body.chat_shared_summaries).toEqual([
      {
        id: uuidFor(31),
        session_id: uuidFor(41),
        summary: "They agreed to save for a deposit.",
        topics: ["saving"],
        message_count: 6,
        generated_by_model: "model-x",
        created_at: "2026-11-28T09:00:00Z",
      },
    ]);
    // The second link belongs to another person's summary of a connection
    // the caller shared: it is that person's, read by user_id.
    expect(result.body.chat_shared_summary_sources).toEqual([
      {
        id: uuidFor(51),
        summary_id: uuidFor(31),
        resource_type: "plaid_connection",
        created_at: "2026-11-28T09:00:00Z",
      },
    ]);
    const file = JSON.stringify(result.body);
    expect(file).not.toContain(SHARER);
    expect(file).not.toContain(String(CONNECTION_ROW_ID));
    expect(file).not.toContain(uuidFor(32));
    expect(file).not.toContain("another person's summary");
  });

  it("E21 the account_reauth_codes row carries no code_hash, no verified_session_id and only the caller's row, executed", async () => {
    const HASH = "sentinel-code-hash-5e0b";
    const OTHER_HASH = "sentinel-other-hash-91c2";
    const SESSION_ID = "44444444-4444-4444-8444-444444444444";
    const { result } = await exportOf(
      {
        account_reauth_codes: [
          {
            user_id: USER,
            purpose: "export_data",
            code_hash: HASH,
            expires_at: "2026-11-21T00:10:00Z",
            attempts: 1,
            verified_at: "2026-11-21T00:02:00Z",
            verified_session_id: SESSION_ID,
            window_start: "2026-11-21T00:00:00Z",
            window_count: 1,
          },
          {
            user_id: OTHER,
            purpose: "delete_account",
            code_hash: OTHER_HASH,
            expires_at: "2026-11-21T00:10:00Z",
            attempts: 0,
            verified_at: null,
            verified_session_id: null,
            window_start: "2026-11-21T00:00:00Z",
            window_count: 1,
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    const rows = result.body.account_reauth_codes as ExportRow[];
    expect(Object.keys(rows[0])).not.toContain("verified_session_id");
    expect(JSON.stringify(result.body)).not.toContain(SESSION_ID);
    expect(rows).toEqual([
      {
        purpose: "export_data",
        expires_at: "2026-11-21T00:10:00Z",
        attempts: 1,
        verified_at: "2026-11-21T00:02:00Z",
        window_start: "2026-11-21T00:00:00Z",
        window_count: 1,
      },
    ]);
    expect(Object.keys(rows[0])).not.toContain("code_hash");
    expect(JSON.stringify(result.body)).not.toContain(HASH);
    expect(JSON.stringify(result.body)).not.toContain(OTHER_HASH);
  });

  it("E20 a share row's resource_id names a bank connection in the same file, executed", async () => {
    const { result } = await exportOf(
      {
        plaid_connections: plaidRows([7, 8]),
        share_grants: [
          {
            id: uuidFor(1),
            owner_user_id: USER,
            grantee_user_id: OTHER,
            household_id: uuidFor(9),
            resource_type: "plaid_connection",
            resource_id: 8,
            scope: "view",
            granted_at: "2026-11-21T00:00:00Z",
            revoked_at: null,
          },
        ],
        share_prompt_answers: [
          {
            id: uuidFor(2),
            owner_user_id: USER,
            grantee_user_id: OTHER,
            household_id: uuidFor(9),
            resource_id: 7,
            answered_at: "2026-11-21T00:00:00Z",
          },
        ],
      },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    const banks = result.body.plaid_connections as ExportRow[];
    for (const row of banks) expect(row).not.toHaveProperty("access_token");
    const bankFor = (resourceId: unknown) => banks.find((b) => b.id === resourceId)?.item_id;
    expect(bankFor((result.body.share_grants as ExportRow[])[0].resource_id)).toBe("item8");
    expect(bankFor((result.body.share_prompt_answers as ExportRow[])[0].resource_id)).toBe("item7");
  });

  it("E24 a bank connection carries its stored account count, null included, and never the access token, executed", async () => {
    // MUTATION: account_count left out of the section's columns.
    const [counted, uncounted] = plaidRows([1, 2]);
    const { result } = await exportOf(
      { plaid_connections: [{ ...counted, account_count: 3 }, { ...uncounted, account_count: null }] },
      EXPORT_SECTIONS
    );
    expect(result.status).toBe(200);
    expect(result.body.plaid_connections).toEqual([
      { institution_name: "bank1", status: "active", item_id: "item1", id: 1, account_count: 3 },
      { institution_name: "bank2", status: "active", item_id: "item2", id: 2, account_count: null },
    ]);
    expect(JSON.stringify(result.body)).not.toContain("v1:secret");
  });

  it("E14 users: the export's columns are the table's columns, id included", () => {
    // users has no user_id; its id is the user's own id. A column added to
    // the table is exported only once someone adds it here.
    const section = sectionFor("users");
    expect(section.columns).not.toBe("*");
    const exported = section.columns.split(", ");
    const schema = migrationColumns("users");
    expect(schema).not.toContain("user_id");
    expect(schema).toContain("id");
    expect(schema).toContain("status");
    expect(new Set(exported).size).toBe(exported.length);
    expect([...exported].sort()).toEqual([...schema].sort());
  });

  it("E18 chat_sessions: the cron state columns are in the schema and in the export", () => {
    // E10 compares the two sides with each other, so it stays green when
    // both lack these columns: a migration the parser cannot read and an
    // export list without them. This names the columns on both sides.
    const added = [
      "summary_failures",
      "summary_next_attempt_at",
      "summary_outcome",
      "summary_given_up_reason",
      "summary_given_up_at",
      "facts_failures",
      "facts_next_attempt_at",
      "facts_outcome",
      "facts_given_up_reason",
      "facts_given_up_at",
    ];
    const exported = sectionFor("chat_sessions").columns.split(", ");
    const schema = migrationColumns("chat_sessions");
    for (const column of added) {
      expect(exported).toContain(column);
      expect(schema).toContain(column);
    }
    // The file's reversal, quoted only in its header, drops every one of
    // them; read as a statement it would remove them from the schema.
    const text = readMigration("20261111120000_add_cron_retry_state_to_chat_sessions.sql");
    expect(text).toContain("add column summary_failures");
    expect(text).not.toContain("drop column");
  });
});

describe("account export: the production page reader", () => {
  type Call = [string, ...unknown[]];

  function fakeClient(calls: Call[]) {
    const builder = {
      select(columns: string) {
        calls.push(["select", columns]);
        return builder;
      },
      eq(column: string, value: unknown) {
        calls.push(["eq", column, value]);
        return builder;
      },
      gt(column: string, value: unknown) {
        calls.push(["gt", column, value]);
        return builder;
      },
      gte(column: string, value: unknown) {
        calls.push(["gte", column, value]);
        return builder;
      },
      order(column: string, options: unknown) {
        calls.push(["order", column, options]);
        return builder;
      },
      limit(count: number) {
        calls.push(["limit", count]);
        return builder;
      },
      then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
    return {
      from(table: string) {
        calls.push(["from", table]);
        return builder;
      },
    };
  }

  const base = {
    table: "chat_messages",
    select: "*",
    filterColumn: "user_id",
    userId: USER,
    filterValue: USER,
    orderColumn: "id",
    limit: EXPORT_PAGE_SIZE,
  };

  it("E11 the filter compares filterValue, not userId; a fixed equality is added when the section has one", async () => {
    const calls: Call[] = [];
    const read = makeSupabasePageReader(
      fakeClient(calls) as unknown as Parameters<typeof makeSupabasePageReader>[0]
    );
    await read({
      ...base,
      table: "household_invites",
      filterColumn: "invitee_email",
      filterValue: CONFIRMED_ADDRESS,
    });
    expect(calls).toEqual([
      ["from", "household_invites"],
      ["select", "*"],
      ["eq", "invitee_email", CONFIRMED_ADDRESS],
      ["order", "id", { ascending: true }],
      ["limit", EXPORT_PAGE_SIZE],
    ]);

    calls.length = 0;
    await read({
      ...base,
      table: "goals",
      filterColumn: "created_by",
      extraEq: { column: "kind", value: "joint" },
      afterKey: uuidFor(3),
    });
    expect(calls).toEqual([
      ["from", "goals"],
      ["select", "*"],
      ["eq", "created_by", USER],
      ["eq", "kind", "joint"],
      ["gt", "id", uuidFor(3)],
      ["order", "id", { ascending: true }],
      ["limit", EXPORT_PAGE_SIZE],
    ]);
  });

  it("E11 a first page filters, orders ascending and limits; a later page adds gt on the last key", async () => {
    const calls: Call[] = [];
    const read = makeSupabasePageReader(
      fakeClient(calls) as unknown as Parameters<typeof makeSupabasePageReader>[0]
    );

    await read(base);
    expect(calls).toEqual([
      ["from", "chat_messages"],
      ["select", "*"],
      ["eq", "user_id", USER],
      ["order", "id", { ascending: true }],
      ["limit", EXPORT_PAGE_SIZE],
    ]);

    calls.length = 0;
    await read({ ...base, afterKey: uuidFor(7) });
    expect(calls).toEqual([
      ["from", "chat_messages"],
      ["select", "*"],
      ["eq", "user_id", USER],
      ["gt", "id", uuidFor(7)],
      ["order", "id", { ascending: true }],
      ["limit", EXPORT_PAGE_SIZE],
    ]);
  });
});

describe("account export route: identity", () => {
  const ROUTE = readFileSync(
    fileURLToPath(new URL("../../app/api/account/export/route.ts", import.meta.url)),
    "utf8"
  )
    .replace(/\r\n?/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("E12 the caller's id, address and confirmation come from the verified token, before any client is built, and nowhere else", () => {
    // Exempt from the acceptance check: a user who does not accept the legal
    // documents can still have their data.
    const auth = ROUTE.indexOf('const auth = await resolveRequestAuth(request, { consent: "exempt" });');
    const unauthorized = ROUTE.indexOf("if (!auth.ok)");
    const admin = ROUTE.indexOf("createAdminClient()");
    expect(auth).toBeGreaterThan(-1);
    expect(unauthorized).toBeGreaterThan(auth);
    expect(admin).toBeGreaterThan(unauthorized);
    expect(ROUTE.slice(unauthorized, admin)).toContain(
      'authRefusalResponse("account-export", auth.cause)'
    );

    expect(ROUTE).not.toMatch(/request\.(json|text|formData|body|nextUrl|url)|searchParams/);
    expect(ROUTE).not.toContain("getAuthenticatedUserIdFromRequest");

    // One call, with exactly the token's id, address and confirmation and
    // the reader, and no options: a third argument could replace the
    // sections, the page size or the clock.
    expect(ROUTE.split("buildAccountExport(").length - 1).toBe(1);
    expect(ROUTE).toMatch(
      /buildAccountExport\(\s*\{\s*id: user\.id,\s*email: typeof user\.email === "string" \? user\.email : null,\s*emailConfirmed: Boolean\(user\.email_confirmed_at\),?\s*\},\s*makeSupabasePageReader\(admin\),?\s*\)/
    );
    expect(ROUTE).not.toMatch(/\b(sections|pageSize|EXPORT_SECTIONS)\b/);
  });
});
