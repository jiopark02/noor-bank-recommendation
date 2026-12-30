import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * Every query on plaid_connections in the application source, pinned with its
 * file, enclosing function, operation and filters.
 *
 * plaid_connections holds each user's bank connections and is read through
 * the service-role client, which bypasses RLS, so the user_id filter in the
 * query is the access-control boundary. This probe fails when a query is
 * added, removed or loses a filter, so a new read of another person's
 * connections cannot arrive unnoticed. The one query without a user_id
 * filter reads by item_id for signature-verified Plaid webhooks and takes the
 * owner from the row.
 *
 * It reads source text and executes nothing. It does not prove the filter
 * value comes from a verified token; it pins the variable each query passes,
 * so a change of that variable shows up here. It reads the chain from the
 * .from() call to the first semicolon, so a filter added later through a
 * query variable (the optional .neq in getActivePlaidConnectionByInstitution)
 * is not in the record; such a filter can only narrow the query.
 *
 * The table name split so this file never matches itself.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../..");
const TABLE = ["plaid", "connections"].join("_");
const FROM = `.from("${TABLE}")`;

type Site = {
  file: string;
  fn: string;
  op: string;
  filters: string[];
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** The name of the last function declared before `index`. */
function enclosingFunction(source: string, index: number): string {
  const before = source.slice(0, index);
  const re = /(?:function\s+([A-Za-z0-9_]+)|export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+))/g;
  let name = "<none>";
  let m: RegExpExecArray | null;
  while ((m = re.exec(before)) !== null) name = m[1] ?? m[2];
  return name;
}

function sites(): Site[] {
  const out: Site[] = [];
  for (const file of walk(SRC)) {
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    let from = source.indexOf(FROM);
    while (from !== -1) {
      const end = source.indexOf(";", from);
      const chain = source.slice(from + FROM.length, end).replace(/\/\/[^\n]*/g, "");
      const op = /^\s*\.(select|insert|update|upsert|delete)\(/.exec(chain)?.[1] ?? "<unknown>";
      const filters: string[] = [];
      const eq = /\.eq\(\s*"([a-z_]+)"\s*,\s*([^)]+?)\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = eq.exec(chain)) !== null) filters.push(`${m[1]}=${m[2]}`);
      // Any other filter method is recorded by name, so it cannot slip past.
      const other = /\.(neq|in|or|filter|match|not|like|ilike|is|gt|gte|lt|lte|contains)\(/g;
      while ((m = other.exec(chain)) !== null) filters.push(`.${m[1]}()`);
      if (op === "insert") {
        const owner = /\buser_id:\s*([A-Za-z0-9_.]+)/.exec(chain);
        filters.push(`insert user_id=${owner ? owner[1] : "<missing>"}`);
      }
      out.push({
        file: path.relative(SRC, file).split(path.sep).join("/"),
        fn: enclosingFunction(source, from),
        op,
        filters,
      });
      from = source.indexOf(FROM, from + FROM.length);
    }
  }
  return out.sort((a, b) =>
    `${a.file}|${a.fn}|${a.op}|${a.filters.join(",")}`.localeCompare(
      `${b.file}|${b.fn}|${b.op}|${b.filters.join(",")}`
    )
  );
}

const EXPECTED: Site[] = [
  { file: "app/api/plaid/connections/route.ts", fn: "readConnections", op: "select", filters: ["user_id=authUserId"] },
  // The caller's own connections for the household sharing settings.
  { file: "lib/householdShareStore.ts", fn: "makeHouseholdShareStore", op: "select", filters: ["user_id=userId"] },
  { file: "lib/plaidApiUtils.ts", fn: "countPlaidConnections", op: "select", filters: ["user_id=userId"] },
  { file: "lib/plaidApiUtils.ts", fn: "deletePlaidConnection", op: "delete", filters: ["user_id=userId", "item_id=itemId"] },
  { file: "lib/plaidApiUtils.ts", fn: "getActivePlaidConnectionByInstitution", op: "select", filters: ["user_id=userId", "institution_id=institutionId", 'status="active"'] },
  { file: "lib/plaidApiUtils.ts", fn: "getAllPlaidConnections", op: "select", filters: ["user_id=userId"] },
  { file: "lib/plaidApiUtils.ts", fn: "getPlaidConnectionByItemId", op: "select", filters: ["user_id=userId", "item_id=itemId"] },
  // The one cross-user read: signature-verified webhooks, owner taken from the row.
  { file: "lib/plaidApiUtils.ts", fn: "getPlaidConnectionsByItemIdAcrossUsers", op: "select", filters: ["item_id=itemId"] },
  { file: "lib/plaidApiUtils.ts", fn: "getRevocableConnectionByItemId", op: "select", filters: ["user_id=userId", "item_id=itemId"] },
  { file: "lib/plaidApiUtils.ts", fn: "getRevocableConnections", op: "select", filters: ["user_id=userId"] },
  { file: "lib/plaidChatState.ts", fn: "getPlaidChatState", op: "select", filters: ["user_id=userId"] },
  // The same user's connections, for the chat's figures read (getOwnAggregatesForChat).
  { file: "lib/plaidChatState.ts", fn: "readAndComputeOwnAggregates", op: "select", filters: ["user_id=userId"] },
];

describe("plaid_connections queries", () => {
  it("every query is in the recorded list, with its filters", () => {
    expect(sites()).toEqual(EXPECTED);
  });

  it("every query but the webhook's item_id read filters by user_id or inserts the caller's user_id", () => {
    const crossUser = sites().filter(
      (s) =>
        !s.filters.some((f) => f.startsWith("user_id=") || f.startsWith("insert user_id="))
    );
    expect(crossUser).toEqual([
      {
        file: "lib/plaidApiUtils.ts",
        fn: "getPlaidConnectionsByItemIdAcrossUsers",
        op: "select",
        filters: ["item_id=itemId"],
      },
    ]);
  });

  it("the account export's dynamic read of the table filters by user_id", () => {
    // accountExport.ts reads every section through .from(request.table), so
    // the literal search above does not see it.
    const source = readFileSync(path.join(SRC, "lib/accountExport.ts"), "utf8");
    const line = source.split("\n").find((l) => l.includes(`key: "${TABLE}"`));
    expect(line).toBeDefined();
    expect(line).toContain(`table: "${TABLE}"`);
    expect(line).toContain('filterColumn: "user_id"');
    const dynamic = walk(SRC).filter((file) =>
      /\.from\(\s*[A-Za-z_][A-Za-z0-9_.]*\s*\)/.test(
        readFileSync(file, "utf8").replace(/(Array|Buffer|gsap)\.from\(/g, "")
      )
    );
    expect(
      dynamic.map((f) => path.relative(SRC, f).split(path.sep).join("/")).sort()
    ).toEqual([
      // Every export section; its read of this table is checked above.
      "lib/accountExport.ts",
      // readUserRows, whose table can only be one of three others; checked below.
      "lib/userValuesDb.ts",
    ]);

    const db = readFileSync(path.join(SRC, "lib/userValuesDb.ts"), "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    // The whole union: a fourth name, or a wider type such as string, fails.
    const union = /\btype UserValuesTable\s*=([^;]*);/.exec(db);
    expect(union).not.toBeNull();
    const names = union![1]
      .split("|")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    expect(names).toEqual([
      '"user_tax_answers"',
      '"user_tax_question_days"',
      '"user_planned_expenses"',
    ]);
    expect(names).not.toContain(`"${TABLE}"`);
    expect(db).toMatch(/function readUserRows<T>\([^)]*\n  table: UserValuesTable,\n/);
    // The file's one query, with the filter on the id the caller passes.
    expect(db.match(/\.from\([^;]*;/g)).toEqual([
      '.from(table).select(columns).eq("user_id", userId)) as QueryAnswer;',
    ]);
  });

  it("connection rows reached through a database function: each call site, with the id it passes", () => {
    // The literal search above sees only .from(); a function that returns
    // connection rows is called through .rpc() instead. Each such call is
    // pinned here with its file and the argument naming whose rows are read.
    const RPC = /\.rpc\(\s*"(household_shared_connections)"\s*,\s*\{([^}]*)\}/g;
    const found: Array<{ file: string; fn: string; args: string }> = [];
    for (const file of walk(SRC)) {
      const source = readFileSync(file, "utf8")
        .replace(/\r\n/g, "\n")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      let m: RegExpExecArray | null;
      while ((m = RPC.exec(source)) !== null) {
        found.push({
          file: path.relative(SRC, file).split(path.sep).join("/"),
          fn: m[1],
          args: m[2].replace(/\s+/g, " ").trim(),
        });
      }
      // The function name anywhere else (a variable, a string built at run
      // time) would escape the pattern above.
      const named = source.split("household_shared_connections").length - 1;
      const called = source.split('.rpc("household_shared_connections"').length - 1;
      expect(named, path.relative(SRC, file)).toBe(called);
    }
    expect(found).toEqual([
      // The rows another member shares with the caller; the caller's verified id only.
      {
        file: "lib/householdSharedAccountsStore.ts",
        fn: "household_shared_connections",
        args: "p_user_id: userId,",
      },
    ]);
  });

  it("no direct insert or upsert: a row is stored only through plaid_connection_store, for the verified id", () => {
    // The function holds the connection limit under a per-user lock; a
    // direct insert would bypass it. The .from() list above has no insert or
    // upsert, and this pins the one store call and the id it passes.
    expect(sites().filter((s) => s.op === "insert" || s.op === "upsert")).toEqual([]);
    const RPC = /\.rpc\(\s*"(plaid_connection_store)"\s*,\s*\{([^}]*)\}/g;
    const found: Array<{ file: string; fn: string; args: string }> = [];
    for (const file of walk(SRC)) {
      const source = readFileSync(file, "utf8")
        .replace(/\r\n/g, "\n")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      let m: RegExpExecArray | null;
      while ((m = RPC.exec(source)) !== null) {
        found.push({
          file: path.relative(SRC, file).split(path.sep).join("/"),
          fn: enclosingFunction(source, m.index),
          args: m[2].replace(/\s+/g, " ").trim(),
        });
      }
      const named = source.split("plaid_connection_store").length - 1;
      const called = source.split('.rpc("plaid_connection_store"').length - 1;
      expect(named, path.relative(SRC, file)).toBe(called);
    }
    expect(found).toEqual([
      {
        file: "lib/plaidApiUtils.ts",
        fn: "storePlaidConnection",
        args:
          "p_user_id: userId, p_access_token: encryptedAccessToken, p_item_id: itemId, " +
          "p_institution_name: institutionName, p_institution_id: institutionId, " +
          "p_max_connections: maxConnections,",
      },
    ]);
  });

  it("the save of a turn that carried shared connections: one call site, deciding for the verified id", () => {
    // chat_shared_turn_save checks, under its locks, that each connection is
    // still shared with p_user_id, through the shared-connections function.
    // Its one call passes the authenticated id as p_user_id.
    const RPC = /\.rpc\(\s*"(chat_shared_turn_save)"\s*,\s*\{([^}]*)\}/g;
    const found: Array<{ file: string; fn: string; userArg: boolean }> = [];
    for (const file of walk(SRC)) {
      const source = readFileSync(file, "utf8")
        .replace(/\r\n/g, "\n")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      let m: RegExpExecArray | null;
      while ((m = RPC.exec(source)) !== null) {
        found.push({
          file: path.relative(SRC, file).split(path.sep).join("/"),
          fn: m[1],
          userArg: m[2].replace(/\s+/g, " ").indexOf(" p_user_id: userId,") !== -1,
        });
      }
      const named = source.split("chat_shared_turn_save").length - 1;
      const called = source.split('.rpc("chat_shared_turn_save"').length - 1;
      expect(named, path.relative(SRC, file)).toBe(called);
    }
    expect(found).toEqual([
      { file: "lib/aiMemory.ts", fn: "chat_shared_turn_save", userArg: true },
    ]);
  });
});
