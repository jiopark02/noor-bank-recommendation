import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the deposit account catalog migration. It cannot run the
 * SQL; it holds the lines whose loss would open the table to client roles,
 * give the server a write it has no use for, let the computed columns drift
 * from the record, let one row fail every evaluation, or drop the check that
 * rolls the file back. Whether the file is applied, and whether its DO block
 * passed, is live state that only the database can answer.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw, once,
 * for the order and the reversal it states.
 *
 * Mutations and the test each one turns red:
 *   the client-role revoke removed, or a grant to anon or authenticated added -> C1
 *   a write privilege granted to service_role, or its revoke removed          -> C2
 *   RLS left off, or a policy or trigger added                                -> C3
 *   a computed column made an ordinary column, or its expression changed      -> C4
 *   the primary key or the productId check removed or loosened                -> C5
 *   a check or a computed column found by name only, not by its definition    -> C6
 *   a product record inserted by the file                                     -> C7
 *   the transaction, the DO block, or the header's order or reversal removed  -> C8
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261209120000_deposit_account_catalog.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

function createTable(): string {
  const start = sql.indexOf("create table if not exists public.deposit_account_catalog (");
  expect(start).toBeGreaterThan(-1);
  const end = sql.indexOf(");", start);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end + 2);
}

describe("deposit account catalog migration", () => {
  it("C1 closes the table to PUBLIC, anon and authenticated", () => {
    expect(sql).toContain(
      "revoke all on table public.deposit_account_catalog from public, anon, authenticated;"
    );
    expect(sql).not.toMatch(/grant [^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b[^;]*;/);
    const block = doBlock();
    expect(block).toContain("unnest(array['anon', 'authenticated'])");
    expect(block).toContain("has_any_column_privilege(r.role_name, v_table, 'SELECT,INSERT,UPDATE,REFERENCES')");
    expect(block).toContain("a.grantee = 0");
  });

  it("C2 grants service_role SELECT and nothing else", () => {
    const revoke = sql.indexOf("revoke all on table public.deposit_account_catalog from service_role;");
    const grant = sql.indexOf("grant select on table public.deposit_account_catalog to service_role;");
    expect(revoke).toBeGreaterThan(-1);
    expect(grant).toBeGreaterThan(revoke);
    expect(occurrences("grant ")).toBe(1);
    const block = doBlock();
    expect(block).toContain("has_table_privilege('service_role', v_table, 'SELECT')");
    expect(block).toMatch(
      /where p\.privilege <> 'SELECT'\s+and has_table_privilege\('service_role', v_table, p\.privilege\);/
    );
  });

  it("C3 turns RLS on and creates no policy and no trigger", () => {
    expect(sql).toContain("alter table public.deposit_account_catalog enable row level security;");
    expect(sql.toLowerCase()).not.toContain("create policy");
    expect(sql.toLowerCase()).not.toContain("create trigger");
    expect(sql.toLowerCase()).not.toContain("create or replace function");
    const block = doBlock();
    expect(block).toContain("relrowsecurity");
    expect(block).toContain("from pg_policy where polrelid = v_table");
    expect(block).toContain("not t.tgisinternal");
  });

  it("C4 computes product_type and status from the record, stored, and the DO block compares their expressions", () => {
    const table = createTable();
    expect(table).toMatch(
      /\n  product_type\s+text generated always as \(record ->> 'productType'\) stored,\n/
    );
    expect(table).toMatch(
      /\n  status\s+text generated always as \(record #>> '\{provenance,status\}'\) stored,\n/
    );
    expect(occurrences("generated always as")).toBe(2);
    const block = doBlock();
    expect(block).toContain("a.attgenerated = 's'");
    expect(block).toContain("pg_get_expr(d.adbin, d.adrelid)");
    expect(block).toContain("v_product_type_expected constant text :=\n    '(record ->> ''productType''::text)';");
    expect(block).toContain("v_status_expected constant text :=\n    '(record #>> ''{provenance,status}''::text[])';");
    expect(block).toMatch(
      /if v_generated is distinct from\s+format\('product_type=%s; status=%s', v_product_type_expected, v_status_expected\) then\s+raise exception/
    );
  });

  it("C5 product_id is the primary key and must equal the record's productId, a string; the record must be an object", () => {
    const table = createTable();
    expect(table).toMatch(/\n  product_id\s+text primary key,\n/);
    expect(table).toMatch(/\n  record\s+jsonb not null,\n/);
    expect(table).toMatch(
      /constraint deposit_account_catalog_record_is_object\s+check \(jsonb_typeof\(record\) = 'object'\)/
    );
    expect(table).toMatch(
      /constraint deposit_account_catalog_product_id_matches\s+check \(jsonb_typeof\(record -> 'productId'\) = 'string'\s+and record ->> 'productId' = product_id\)/
    );
    const block = doBlock();
    expect(block).toContain("and i.indisprimary");
    expect(block).toContain("and i.indnkeyatts = 1");
    expect(block).toContain("and a.attname = 'product_id'");
  });

  it("C6 the DO block compares each check and the columns by definition, not by name", () => {
    const block = doBlock();
    expect(block).toMatch(/if v_checks <> 2 then\s+raise exception/);
    for (const name of [
      "deposit_account_catalog_record_is_object",
      "deposit_account_catalog_product_id_matches",
    ]) {
      expect(block, name).toMatch(
        new RegExp(
          `select pg_get_constraintdef\\(k\\.oid\\) into v_check_def\\s+from pg_constraint k\\s+where k\\.conrelid = v_table\\s+and k\\.contype = 'c'\\s+and k\\.conname = '${name}'\\s+and k\\.convalidated;`
        )
      );
    }
    expect(block).toContain(
      "v_object_check_expected constant text :=\n    'CHECK ((jsonb_typeof(record) = ''object''::text))';"
    );
    expect(block).toContain(
      "v_match_check_expected constant text :=\n    'CHECK (((jsonb_typeof((record -> ''productId''::text)) = ''string''::text) AND ((record ->> ''productId''::text) = product_id)))';"
    );
    expect(block).toMatch(/if v_check_def is distinct from v_object_check_expected then\s+raise exception/);
    expect(block).toMatch(/if v_check_def is distinct from v_match_check_expected then\s+raise exception/);
    expect(block).toContain(
      "'product_id text not null, record jsonb not null, product_type text, status text, created_at timestamp with time zone not null'"
    );
  });

  it("C7 inserts, updates and deletes no row", () => {
    const lower = sql.toLowerCase();
    expect(lower).not.toMatch(/\binsert\s+into\b/);
    expect(lower).not.toMatch(/\bupdate\s+public\./);
    expect(lower).not.toMatch(/\bdelete\s+from\b/);
    expect(lower).not.toMatch(/\bcopy\s+public\./);
  });

  it("C8 runs in one transaction with a closing DO block, and the header states the order and the reversal", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
    expect(sql).toContain("set local lock_timeout = '5s';");
    const header = raw.slice(0, raw.indexOf("\nbegin;"));
    expect(header).toMatch(/this file is applied before the code that\s*\n?--\s*reads the table is deployed/);
    expect(header).toContain("drop table if exists public.deposit_account_catalog;");
  });
});
