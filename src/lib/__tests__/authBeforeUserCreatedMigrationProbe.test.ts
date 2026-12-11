import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that defines auth_before_user_created, the
 * Before User Created hook function. It cannot run the SQL; it holds the
 * lines whose loss would let another kind of Auth user be created, let a
 * client role call the function, or empty the closing check that calls the
 * function with sample events. Whether the file is applied, whether its DO
 * block passed, and whether the hook is registered are live state that only
 * the project can answer.
 *
 * Every statement check reads a canonical form of the file, not its text:
 * comments are removed, whitespace outside quoted text is one space, and SQL
 * outside quoted text is lower case, so neither a statement's case nor its
 * line breaks can hide it. Quoted text is kept exactly, since its case is
 * part of its value. A dollar-quoted body is read the same way, as code. An
 * escape string literal (E'...') or an unclosed quote or comment fails the
 * probe, since the reading could then be wrong.
 *
 * The file's statements are held as a complete list, so a statement added
 * anywhere, after the DO block included, fails the probe. The function body,
 * the DO block's sample events and everything in the block from the samples
 * to its end are held whole. The header is read raw for the order it states,
 * and the whole raw file for the table name it must not contain.
 *
 * Mutations and the test each one turns red:
 *   any statement added, removed or reordered, in any case       -> T0
 *   a statement placed after the DO block                        -> T0
 *   any change to the function body: another branch or condition
 *     (however it is spaced or cased), the is_anonymous condition
 *     removed, the mark compared as a string or read from
 *     user_metadata, the refusal changed                         -> T1
 *   a sample event added, removed, changed or its answer flipped -> T1
 *   EXECUTE granted to anon (or any role but the Auth one)       -> T0, T2
 *   a GRANT, REVOKE, ALTER or dynamic EXECUTE inside the DO block -> T2
 *   service_role dropped from the revoke                         -> T0
 *   a role check removed from the DO block                       -> T2
 *   the file naming the auth users table, in SQL or comment      -> T3
 *   security invoker changed to security definer                 -> T0, T3
 *   the set search_path line removed or changed                  -> T0, T4
 *   the schema USAGE grant, or its DO block check, removed       -> T0, T5
 *   the sample-event loop, its raise, or anything after it changed -> T6
 *   the refusal message changed in one place only                -> T1, T6
 *   the DO block or the transaction removed                      -> T0
 *   the header's register / unregister order removed             -> T7
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261212120000_auth_before_user_created_hook.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

type Piece =
  | { kind: "code"; text: string }
  | { kind: "quoted"; text: string }
  | { kind: "dollar"; tag: string; body: string };

/** Splits SQL into code, quoted text and dollar-quoted bodies; drops comments. */
function lex(src: string): Piece[] {
  const out: Piece[] = [];
  let code = "";
  let i = 0;
  const flush = () => {
    if (code) out.push({ kind: "code", text: code });
    code = "";
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "-" && src[i + 1] === "-") {
      const end = src.indexOf("\n", i);
      i = end === -1 ? src.length : end;
      code += " ";
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) throw new Error("unclosed block comment");
      i = end + 2;
      code += " ";
    } else if (c === "'" || c === '"') {
      if (c === "'" && /(^|[^A-Za-z0-9_$])[eE]$/.test(code)) {
        throw new Error("escape string literal");
      }
      let j = i + 1;
      for (;;) {
        const k = src.indexOf(c, j);
        if (k === -1) throw new Error("unclosed quote");
        if (src[k + 1] === c) {
          j = k + 2;
          continue;
        }
        j = k + 1;
        break;
      }
      flush();
      out.push({ kind: "quoted", text: src.slice(i, j) });
      i = j;
    } else if (c === "$" && !/[A-Za-z0-9_$]/.test(src[i - 1] ?? "")) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
      if (!m) {
        code += c;
        i++;
        continue;
      }
      const tag = m[0];
      const end = src.indexOf(tag, i + tag.length);
      if (end === -1) throw new Error("unclosed dollar quote");
      flush();
      out.push({ kind: "dollar", tag: tag.toLowerCase(), body: src.slice(i + tag.length, end) });
      i = end + tag.length;
    } else {
      code += c;
      i++;
    }
  }
  flush();
  return out;
}

function canonCode(text: string): string {
  return text.replace(/\s+/g, " ").toLowerCase();
}

/**
 * The canonical form. With blankLiterals, single-quoted text is emptied, so
 * keywords can be counted without counting the words of a message.
 */
function canon(src: string, blankLiterals = false): string {
  return lex(src)
    .map((p) => {
      if (p.kind === "code") return canonCode(p.text);
      if (p.kind === "quoted") return blankLiterals && p.text[0] === "'" ? "''" : p.text;
      return `${p.tag} ${canon(p.body, blankLiterals).trim()} ${p.tag}`;
    })
    .join("")
    .trim();
}

type Statement = { head: string; bodies: string[] };

/** The top-level statements: each with its dollar bodies as `$$` in the head. */
function statements(src: string): Statement[] {
  const result: Statement[] = [];
  let head = "";
  let bodies: string[] = [];
  for (const p of lex(src)) {
    if (p.kind === "code") {
      const parts = p.text.split(";");
      head += canonCode(parts[0]);
      for (const part of parts.slice(1)) {
        result.push({ head: head.trim(), bodies });
        head = canonCode(part);
        bodies = [];
      }
    } else if (p.kind === "quoted") {
      head += p.text;
    } else {
      head += p.tag;
      bodies.push(canon(p.body));
    }
  }
  // Nothing may follow the last semicolon but whitespace and comments.
  if (head.trim() !== "" || bodies.length > 0) {
    throw new Error(`text after the last statement: ${head.trim()}`);
  }
  return result;
}

function count(text: string, pattern: RegExp): number {
  return (text.match(pattern) || []).length;
}

const FN = "public.auth_before_user_created(jsonb)";

const STATEMENTS = [
  "begin",
  "set local lock_timeout = '5s'",
  "create or replace function public.auth_before_user_created(event jsonb) returns jsonb language sql stable security invoker set search_path = '' as $$",
  `revoke all on function ${FN} from public, anon, authenticated, service_role`,
  "grant usage on schema public to supabase_auth_admin",
  `grant execute on function ${FN} to supabase_auth_admin`,
  "do $$",
  "commit",
];

const REFUSAL_MESSAGE = "'message', 'Signups are not available through this method.'";

const FUNCTION_BODY =
  "select case" +
  " when event -> 'user' -> 'is_anonymous' is distinct from 'true'::pg_catalog.jsonb" +
  " and ( event -> 'user' -> 'app_metadata' ->> 'provider' = 'google'" +
  " or event -> 'user' -> 'app_metadata' -> 'password_unset' = 'true'::pg_catalog.jsonb )" +
  " then '{}'::pg_catalog.jsonb" +
  " else pg_catalog.jsonb_build_object( 'error', pg_catalog.jsonb_build_object(" +
  ` 'http_code', 403, ${REFUSAL_MESSAGE} ) )` +
  " end;";

/** Every sample event of the DO block: label, event (null for SQL NULL), allowed. */
const SAMPLES: [string, string | null, boolean][] = [
  ["first google sign-in", '{"user":{"is_anonymous":false,"app_metadata":{"provider":"google","providers":["google"]}}}', true],
  ["signup route creation", '{"user":{"app_metadata":{"provider":"email","providers":["email"],"password_unset":true}}}', true],
  ["email signup through the browser key", '{"user":{"is_anonymous":false,"app_metadata":{"provider":"email","providers":["email"]}}}', false],
  ["mark false", '{"user":{"app_metadata":{"provider":"email","password_unset":false}}}', false],
  ["mark as a string", '{"user":{"app_metadata":{"provider":"email","password_unset":"true"}}}', false],
  ["mark in user_metadata", '{"user":{"app_metadata":{"provider":"email"},"user_metadata":{"password_unset":true}}}', false],
  ["anonymous sign-in", '{"user":{"is_anonymous":true,"app_metadata":{"provider":"anonymous"}}}', false],
  ["anonymous with the google provider", '{"user":{"is_anonymous":true,"app_metadata":{"provider":"google"}}}', false],
  ["anonymous with the mark", '{"user":{"is_anonymous":true,"app_metadata":{"password_unset":true}}}', false],
  ["another provider", '{"user":{"app_metadata":{"provider":"github","providers":["github"]}}}', false],
  ["provider in another case", '{"user":{"app_metadata":{"provider":"Google"}}}', false],
  ["google only among providers", '{"user":{"app_metadata":{"provider":"email","providers":["email","google"]}}}', false],
  ["provider at the top level", '{"app_metadata":{"provider":"google"}}', false],
  ["empty object", "{}", false],
  ["array", "[]", false],
  ["json null", "null", false],
  ["sql null", null, false],
];

/** The DO block from its sample events to its end, whole. */
const DO_BLOCK_TAIL =
  "for v_case in select c.label, c.event, c.allowed from (values " +
  SAMPLES.map(
    ([label, event, allowed]) =>
      `('${label}', ${event === null ? "null" : `'${event}'`}::jsonb, ${allowed})`
  ).join(", ") +
  " ) as c(label, event, allowed) loop" +
  ` v_answer := ${FN.replace("(jsonb)", "(v_case.event)")};` +
  " if v_case.allowed then" +
  " if v_answer is distinct from '{}'::jsonb then" +
  " raise exception '%: % should be allowed, answered %', v_fn, v_case.label, v_answer;" +
  " end if;" +
  " elsif v_answer is distinct from v_refusal then" +
  " raise exception '%: % should be refused, answered %', v_fn, v_case.label, v_answer;" +
  " end if;" +
  " end loop;" +
  " end";

const STMTS = statements(raw);

/** The one body of the one statement with this head. */
function bodyOf(head: string): string {
  const found = STMTS.filter((s) => s.head === head);
  expect(found.length).toBe(1);
  expect(found[0].bodies.length).toBe(1);
  return found[0].bodies[0];
}

function functionBody(): string {
  return bodyOf(STATEMENTS[2]);
}

function doBlock(): string {
  return bodyOf("do $$");
}

describe("auth before user created hook migration", () => {
  it("T0 holds exactly the expected statements, in order, with nothing after commit", () => {
    expect(STMTS.map((s) => s.head)).toEqual(STATEMENTS);
    expect(STMTS.map((s) => s.bodies.length)).toEqual(
      STATEMENTS.map((head) => (head.endsWith("$$") ? 1 : 0))
    );
  });

  it("T1 allows a first Google sign-in and the signup route's marked creation, and refuses everything else", () => {
    // The one allow condition, whole: not anonymous, and Google or the mark.
    expect(functionBody()).toBe(FUNCTION_BODY);
    // The DO block's sample events, every one by name, with its expected answer.
    expect(doBlock().endsWith(DO_BLOCK_TAIL)).toBe(true);
    expect(count(doBlock(), /\bfor v_case in\b/g)).toBe(1);
    expect(SAMPLES.filter(([, , allowed]) => allowed).map(([label]) => label)).toEqual([
      "first google sign-in",
      "signup route creation",
    ]);
  });

  it("T2 revokes EXECUTE from PUBLIC and the client and server roles, and grants it to supabase_auth_admin only", () => {
    // Keywords outside quoted text, in any case, across the whole file: the
    // two grants and the revoke of the statement list, and no other
    // privilege or definition change, the DO block included.
    const bare = canon(raw, true);
    expect(count(bare, /\bgrant\b/g)).toBe(2);
    expect(count(bare, /\brevoke\b/g)).toBe(1);
    expect(count(bare, /\bexecute\b/g)).toBe(1);
    expect(count(bare, /\bcreate\b/g)).toBe(1);
    expect(count(bare, /\b(alter|drop|reset|perform|definer)\b/g)).toBe(0);

    const block = doBlock();
    expect(block).toContain("if v_proacl is null then");
    expect(block).toContain("and coalesce(r.rolname, '') <> 'supabase_auth_admin';");
    expect(block).toMatch(/if v_extra_grantees is not null then raise exception/);
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
    expect(block).toContain(
      "if not has_function_privilege('supabase_auth_admin', v_fn, 'EXECUTE') then"
    );
  });

  it("T3 never names the auth users table and is not SECURITY DEFINER, so the lookup file's closing check keeps holding", () => {
    expect(raw).not.toMatch(/\bauth"?\s*\.\s*"?users\b/i);
    const bare = canon(raw, true);
    expect(count(bare, /\bsecurity\b/g)).toBe(1);
    expect(count(bare, /\bsecurity invoker\b/g)).toBe(1);
    const block = doBlock();
    expect(block).toContain("if v_prosecdef is distinct from false then");
    expect(block).toContain("if v_src ~* '\"?\\mauth\"?\\s*\\.\\s*\"?users\\M' then");
  });

  it("T4 pins an empty search_path and returns one jsonb value", () => {
    const bare = canon(raw, true);
    expect(count(bare, /\bsearch_path\b/g)).toBe(1);
    expect(count(bare, /\bset\b/g)).toBe(2);
    const block = doBlock();
    expect(block).toContain(`'search_path=""' = any(v_proconfig)`);
    expect(block).toContain(
      "if v_rettype <> 'jsonb'::regtype or v_retset is distinct from false then"
    );
  });

  it("T5 grants the Auth server's role USAGE on schema public, and the DO block checks it", () => {
    expect(STMTS.map((s) => s.head)).toContain(
      "grant usage on schema public to supabase_auth_admin"
    );
    expect(doBlock()).toContain(
      "if not has_schema_privilege('supabase_auth_admin', 'public', 'USAGE') then"
    );
  });

  it("T6 runs in one transaction whose DO block calls the function and fails on any unexpected answer", () => {
    const block = doBlock();
    expect(block).toContain(`v_fn regprocedure := '${FN}'::regprocedure;`);
    expect(block).toContain(
      `v_refusal jsonb := jsonb_build_object( 'error', jsonb_build_object( 'http_code', 403, ${REFUSAL_MESSAGE} ) );`
    );
    // The loop calls the function and raises on a wrong answer, and nothing
    // follows the loop (held whole in DO_BLOCK_TAIL).
    expect(block.endsWith(DO_BLOCK_TAIL)).toBe(true);
    // The refusal the DO block expects is the one the function answers.
    const text = canon(raw);
    expect(text.split(REFUSAL_MESSAGE).length - 1).toBe(2);
    expect(text.toLowerCase().split(REFUSAL_MESSAGE.toLowerCase()).length - 1).toBe(2);
  });

  it("T7 the header states that the hook is registered after this file and unregistered before the drop", () => {
    const headerLines: string[] = [];
    for (const line of raw.split("\n")) {
      if (!/^\s*(--|$)/.test(line)) break;
      headerLines.push(line.replace(/^\s*--/, ""));
    }
    const header = headerLines.join(" ").replace(/\s+/g, " ").toLowerCase();
    expect(header).toContain(
      "this file is applied before the hook is registered, and the hook is unregistered before the function is dropped."
    );
    expect(header).toContain("drop function if exists public.auth_before_user_created(jsonb);");
  });
});
