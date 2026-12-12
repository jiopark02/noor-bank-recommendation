import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the request limit migration for routes called before
 * sign-in. It cannot run the SQL; it holds the lines whose loss would open the
 * table or a function to client roles, let a function resolve names through a
 * search_path, move the decision off the database clock, let a key in clear
 * text be stored, or drop the check that rolls the file back. Whether the file
 * is applied, and whether its DO block passed, is live state that only the
 * database can answer; the decision itself (the count, the window edge, the
 * prune cut-off) is checked with SQL against a database.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw, once,
 * for the order it states.
 *
 * Mutations and the test each one turns red:
 *   security invoker changed to security definer             -> P1
 *   a set search_path line removed                             -> P2
 *   a table reference or now() left unqualified                -> P3
 *   the client-role revoke, or the service_role grant, removed -> P4
 *   anon or authenticated granted anything on the table        -> P4
 *   a function revoke or EXECUTE grant removed                 -> P5
 *   EXECUTE granted to anon or authenticated                   -> P4
 *   RLS left off, or a policy added                            -> P6
 *   the count or window taken from anything but the arguments  -> P7
 *   the argument check removed                                 -> P7
 *   the decision split out of the one upsert                   -> P8
 *   a key-shape check removed from the table or the claim      -> P9
 *   a column, a type, a NOT NULL or a check changed in the table
 *   without the DO block's expected definitions                -> P9
 *   the DO block checking a constraint by name or by count      -> P11
 *   the DO block's column, default, constraint or validation
 *   check removed or loosened                                  -> P11
 *   the DO block's kind, inheritance, index or trigger check
 *   removed, or the index read without an empty search_path    -> P11
 *   the prune cut-off taken from anything but its argument     -> P10
 *   the DO block or the transaction removed                    -> P11
 *   the header's order sentence or reversal removed            -> P12
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261213120000_prelogin_request_limits.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const CLAIM = "public.prelogin_request_claim(text, text, integer, integer)";
const PRUNE = "public.prelogin_request_prune(integer)";
const TABLE = "public.prelogin_request_counts";

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

/** A function's body, between its opening and closing dollar quotes. */
function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open + 5);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(open + 5, close);
}

/** A function's header: from its create line to its body. */
function functionHeader(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  const open = sql.indexOf("as $$", start);
  return sql.slice(start, open);
}

/** The closing DO block. */
function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

describe("prelogin request limits migration", () => {
  it("P1 declares both functions SECURITY INVOKER, never DEFINER", () => {
    expect(occurrences("security invoker")).toBe(2);
    expect(functionHeader("prelogin_request_claim")).toContain("security invoker");
    expect(functionHeader("prelogin_request_prune")).toContain("security invoker");
    expect(sql.toLowerCase()).not.toContain("security definer");
  });

  it("P2 pins an empty search_path on both functions", () => {
    expect(occurrences("set search_path = ''")).toBe(2);
    expect(functionHeader("prelogin_request_claim")).toContain("set search_path = ''");
    expect(functionHeader("prelogin_request_prune")).toContain("set search_path = ''");
  });

  it("P3 qualifies every table reference with public. and the clock with pg_catalog.", () => {
    expect(sql.match(/(^|[^.\w'])prelogin_request_counts\b/g)).toBeNull();
    const claim = functionBody("prelogin_request_claim");
    const prune = functionBody("prelogin_request_prune");
    expect(claim).toContain("insert into public.prelogin_request_counts as s");
    expect(prune).toContain("delete from public.prelogin_request_counts");
    for (const body of [claim, prune]) {
      expect(body.match(/(^|[^.\w])now\(\)/g)).toBeNull();
      expect(body.match(/(^|[^.\w])make_interval\(/g)).toBeNull();
      expect(body).toContain("pg_catalog.now()");
      // The database clock decides; nothing from the caller stands in for it.
      expect(body).not.toMatch(/p_now|clock_timestamp|statement_timestamp/);
    }
  });

  it("P4 revokes the table from PUBLIC, anon and authenticated, and grants service_role four privileges", () => {
    expect(sql).toContain(
      `revoke all on table ${TABLE} from public, anon, authenticated;`
    );
    const revoke = sql.indexOf(`revoke all on table ${TABLE} from service_role;`);
    const grant = sql.indexOf(
      `grant select, insert, update, delete on table ${TABLE} to service_role;`
    );
    expect(revoke).toBeGreaterThan(-1);
    expect(grant).toBeGreaterThan(revoke);
    // One table grant and two EXECUTE grants, every one to service_role.
    expect(occurrences("grant ")).toBe(3);
    const grants = sql.match(/grant [^;]*;/g) ?? [];
    expect(grants).toHaveLength(3);
    for (const statement of grants) {
      expect(statement).toMatch(/ to service_role;$/);
      expect(statement).not.toMatch(/\b(anon|authenticated|public)\s*;$/);
    }
  });

  it("P5 revokes EXECUTE on both functions from PUBLIC, anon and authenticated and grants it to service_role", () => {
    for (const fn of [CLAIM, PRUNE]) {
      expect(sql).toContain(`revoke all on function ${fn}\n  from public, anon, authenticated;`);
      expect(sql).toContain(`grant execute on function ${fn} to service_role;`);
      expect(sql.indexOf(`revoke all on function ${fn}`)).toBeLessThan(
        sql.indexOf(`grant execute on function ${fn}`)
      );
    }
  });

  it("P6 turns RLS on and creates no policy", () => {
    expect(sql).toContain(`alter table ${TABLE} enable row level security;`);
    expect(sql.toLowerCase()).not.toContain("create policy");
  });

  it("P7 the claim takes the count and the window from its arguments, and refuses a bad one", () => {
    const body = functionBody("prelogin_request_claim");
    expect(body).toContain("or s.window_count < p_max_count");
    expect(body).toContain("v_window := pg_catalog.make_interval(secs => p_window_seconds);");
    expect(body.split("pg_catalog.now() - v_window").length - 1).toBe(3);
    // No limit value of its own: the application holds the values.
    expect(body).not.toMatch(/window_count < \d/);
    expect(body).not.toMatch(/interval '\d/);
    expect(body).toMatch(
      /if p_bucket is null or p_bucket !~ '\^\[a-z_\]\{1,32\}\$'\s+or p_key_hash is null or p_key_hash !~ '\^\[0-9a-f\]\{64\}\$'\s+or p_max_count is null or p_max_count < 1\s+or p_window_seconds is null or p_window_seconds < 1 then\s+raise exception/
    );
    expect(body).toContain("using errcode = '22023'");
  });

  it("P8 the claim decides in one upsert on (bucket, key_hash) and answers whether it wrote", () => {
    const body = functionBody("prelogin_request_claim");
    expect(occurrences("on conflict (bucket, key_hash) do update")).toBe(1);
    expect(body).toContain("values (p_bucket, p_key_hash, pg_catalog.now(), 1)");
    expect(body).toContain("returning true");
    expect(body).toContain("select exists (select 1 from claimed) into v_claimed;");
    expect(body).toContain("return v_claimed;");
    // One statement writes; nothing else in the claim touches the table.
    expect(body.match(/\b(insert|update|delete)\s+(into\s+|from\s+)?public\./g)).toEqual([
      "insert into public.",
    ]);
  });

  it("P9 a key that is not a 64-character lower-case hex hash is refused by the table as well as the claim", () => {
    expect(sql).toContain(
      "constraint prelogin_request_counts_pkey primary key (bucket, key_hash),"
    );
    expect(sql).toContain(
      "constraint prelogin_request_counts_bucket_shape check (bucket ~ '^[a-z_]{1,32}$'),"
    );
    expect(sql).toContain(
      "constraint prelogin_request_counts_key_hash_shape check (key_hash ~ '^[0-9a-f]{64}$')"
    );
    // The table holds no column that could carry an address or a user.
    const head = `create table if not exists ${TABLE} (`;
    const start = sql.indexOf(head);
    const end = sql.indexOf("\n);", start);
    const columnPattern = /^ {2}([a-z_]+) /gm;
    const tableBody = sql.slice(start + head.length, end);
    const columns: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = columnPattern.exec(tableBody)) !== null) {
      if (match[1] !== "constraint") columns.push(match[1]);
    }
    expect(columns).toEqual(["bucket", "key_hash", "window_start", "window_count"]);
  });

  it("P9 the DO block's expected definitions are the create table's own, so one cannot change without the other", () => {
    const head = `create table if not exists ${TABLE} (`;
    const start = sql.indexOf(head);
    const tableBody = sql.slice(start + head.length, sql.indexOf("\n);", start));
    const block = doBlock();

    // Each column line: name, declared type, not null. The DO block names the
    // type as format_type prints it.
    const PRINTED: Record<string, string> = {
      text: "text",
      timestamptz: "timestamp with time zone",
      int: "integer",
    };
    const columnLine = /^ {2}([a-z_]+) +([a-z]+) +not null,$/gm;
    const expectedColumns: string[] = [];
    let line: RegExpExecArray | null;
    while ((line = columnLine.exec(tableBody)) !== null) {
      expect(PRINTED[line[2]], line[2]).toBeDefined();
      expectedColumns.push(`'${line[1]} ${PRINTED[line[2]]} not null'`);
    }
    expect(expectedColumns).toHaveLength(4);
    expect(block.replace(/\s+/g, " ")).toContain(
      `if v_columns is distinct from array[ ${expectedColumns.join(", ")} ] then`
    );

    // Each check: the DO block holds it as pg_get_constraintdef prints it.
    const checkLine = /check \(([a-z_]+) ~ '([^']+)'\)/g;
    const expectedChecks: string[] = [];
    let check: RegExpExecArray | null;
    while ((check = checkLine.exec(tableBody)) !== null) {
      expectedChecks.push(`'c CHECK ((${check[1]} ~ ''${check[2]}''::text))'`);
    }
    expect(expectedChecks).toHaveLength(2);
    const pk = /primary key \(([a-z_, ]+)\)/.exec(tableBody);
    expect(pk).not.toBeNull();
    expect(block.replace(/\s+/g, " ")).toContain(
      `if v_constraints is distinct from array[ ${expectedChecks.join(", ")}, 'p PRIMARY KEY (${pk?.[1]})' ] then`
    );
  });

  it("P10 the prune deletes by its own argument against the database clock and answers the count", () => {
    const body = functionBody("prelogin_request_prune");
    expect(body).toMatch(
      /if p_retention_seconds is null or p_retention_seconds < 1 then\s+raise exception/
    );
    expect(body).toContain("using errcode = '22023'");
    expect(body).toMatch(
      /where window_start <= pg_catalog\.now\(\)\s+- pg_catalog\.make_interval\(secs => p_retention_seconds\);/
    );
    expect(body).not.toMatch(/interval '\d/);
    expect(body).toContain("get diagnostics v_deleted = row_count;");
    expect(body).toContain("return v_deleted;");
  });

  it("P11 runs in one transaction with a closing DO block that checks every property", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
    const block = doBlock();
    expect(block).toContain(`'${CLAIM}'::regprocedure`);
    expect(block).toContain(`'${PRUNE}'::regprocedure`);
    expect(block).toContain("foreach v_fn in array v_fns loop");
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
    expect(block).toContain("if v_prosecdef then");
    expect(block).toContain(`'search_path=""' = any(v_proconfig)`);
    expect(block).toContain("unnest(array['anon', 'authenticated'])");
    expect(block).toContain("has_any_column_privilege(r.role_name, v_table");
    expect(block).toContain("relrowsecurity");
    expect(block).toContain("from pg_policy where polrelid = v_table");
    expect(block).toContain("a.grantee = 0");
    expect(block).toContain("where p.privilege not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')");
    // The table is compared by definition, never by a constraint's name or a
    // count of names.
    expect(block).not.toMatch(/conname/);
    expect(block).not.toMatch(/v_checks|v_pk_columns/);
    expect(block).toMatch(
      /format_type\(a\.atttypid, a\.atttypmod\),\s+case when a\.attnotnull then 'not null' else 'null' end/
    );
    expect(block).toMatch(/order by a\.attnum\s+\)\s+into v_columns/);
    expect(block).toMatch(
      /if v_columns is distinct from array\[\s+'bucket text not null',\s+'key_hash text not null',\s+'window_start timestamp with time zone not null',\s+'window_count integer not null'\s+\] then\s+raise exception/
    );
    expect(block).toContain(
      "and (a.atthasdef or a.attidentity <> '' or a.attgenerated <> '')"
    );
    expect(block).toContain("format('%s %s', c.contype, pg_get_constraintdef(c.oid))");
    expect(block).toContain('order by c.contype, pg_get_constraintdef(c.oid) collate "C"');
    expect(block.split("and c.contype <> 'n'").length - 1).toBe(2);
    expect(block).toMatch(
      /if v_constraints is distinct from array\[\s+'c CHECK \(\(bucket ~ ''\^\[a-z_\]\{1,32\}\$''::text\)\)',\s+'c CHECK \(\(key_hash ~ ''\^\[0-9a-f\]\{64\}\$''::text\)\)',\s+'p PRIMARY KEY \(bucket, key_hash\)'\s+\] then\s+raise exception/
    );
    expect(block).toMatch(/and not c\.convalidated\s+\) then\s+raise exception/);
    // An ordinary table with no inheritance or partition link either way.
    expect(block).toContain("select c.relkind into v_relkind from pg_class c where c.oid = v_table;");
    expect(block).toMatch(/if v_relkind is distinct from 'r' then\s+raise exception/);
    expect(block).toMatch(
      /from pg_inherits h\s+where h\.inhrelid = v_table\s+or h\.inhparent = v_table\s+\) then\s+raise exception/
    );
    // Exactly the primary key's index, by definition, read with an empty
    // search_path so the text is fixed; valid and ready.
    const resetAt = block.indexOf("perform pg_catalog.set_config('search_path', '', true);");
    const indexAt = block.indexOf("pg_catalog.pg_get_indexdef(i.indexrelid)");
    expect(resetAt).toBeGreaterThan(-1);
    expect(indexAt).toBeGreaterThan(resetAt);
    expect(block).toContain(
      'order by pg_catalog.pg_get_indexdef(i.indexrelid) collate "C"'
    );
    expect(block).toMatch(
      /if v_indexes is distinct from array\[\s+'CREATE UNIQUE INDEX prelogin_request_counts_pkey ON public\.prelogin_request_counts USING btree \(bucket, key_hash\)'\s+\] then\s+raise exception/
    );
    expect(block).toMatch(/and not \(i\.indisvalid and i\.indisready\)\s+\) then\s+raise exception/);
    // No trigger but PostgreSQL's own.
    expect(block).toMatch(
      /from pg_catalog\.pg_trigger t\s+where t\.tgrelid = v_table\s+and not t\.tgisinternal\s+\) then\s+raise exception/
    );
  });

  it("P12 the header states that the file is applied before the code that calls it, and how to reverse it", () => {
    const header = raw.slice(0, raw.indexOf("begin;"));
    expect(header).toMatch(
      /this\s*\n?(--\s*)?file is applied before the code that calls either function is deployed/
    );
    expect(header).toContain(`drop function if exists ${PRUNE};`);
    expect(header).toContain(`drop function if exists ${CLAIM};`);
    expect(header).toContain(`drop table if exists ${TABLE};`);
  });
});
