import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The read of a user's stored engine setting (engineSettingsStore.ts),
 * executed over a fake client that applies the filters it is given.
 *
 * Mutations and the test each one turns red:
 *   the read made without its user filter, or by another column    -> S1
 *   a column beyond the floor and its timestamp selected           -> S1
 *   a failed read, or an answer that is not a list, read as
 *   "nothing stored"                                               -> S2
 *   a row whose floor the table would refuse, or with no timestamp,
 *   read as "nothing stored" or handed on                          -> S3
 *   the error's message kept, or a code of an unexpected shape
 *   passed on as written                                           -> S2
 *   the signal not given to the query                              -> S4
 *   a client that cannot be made answered as "nothing stored"      -> S5
 */

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  serverClientFails: false,
  serverClients: 0,
}));

function makeClient(opts: {
  rows?: Row[];
  error?: unknown;
  data?: unknown;
  throws?: boolean;
}) {
  const seen = {
    tables: [] as string[],
    selects: [] as string[],
    filters: [] as Array<[string, unknown]>,
    signals: [] as unknown[],
  };
  const client = {
    from(table: string) {
      seen.tables.push(table);
      let rows = (opts.rows ?? []).slice();
      let columns: string[] = [];
      const answer = () => {
        if (opts.throws) return Promise.reject(new Error("network: SECRET-DETAIL"));
        if (opts.error !== undefined) return Promise.resolve({ data: null, error: opts.error });
        if ("data" in opts) return Promise.resolve({ data: opts.data, error: null });
        return Promise.resolve({
          data: rows.map((r) => {
            const out: Row = {};
            for (const c of columns) out[c] = r[c];
            return out;
          }),
          error: null,
        });
      };
      const builder = {
        select(list: string) {
          seen.selects.push(list);
          columns = list.split(",");
          return builder;
        },
        eq(column: string, value: unknown) {
          seen.filters.push([column, value]);
          rows = rows.filter((r) => r[column] === value);
          return builder;
        },
        abortSignal(signal: unknown) {
          seen.signals.push(signal);
          return answer();
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
          return answer().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
  return { client: client as never, seen };
}

let lastServerClient: ReturnType<typeof makeClient> | null = null;

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    state.serverClients += 1;
    if (state.serverClientFails) throw new Error("service-role key is not configured");
    lastServerClient = makeClient({
      rows: [{ user_id: "user-1", cushion_floor_cents: 50000, updated_at: "2026-12-01T00:00:00+00:00" }],
    });
    return lastServerClient.client;
  },
}));

import { readEngineSetting, readEngineSettingForUser } from "../engineSettingsStore";
import { CUSHION_FLOOR_MAX_CENTS } from "../engineSettings";

const AT = "2026-12-01T08:30:00.123456+00:00";

function row(userId: string, cents: unknown, updatedAt: unknown = AT): Row {
  return { user_id: userId, cushion_floor_cents: cents, updated_at: updatedAt, extra: "not selected" };
}

beforeEach(() => {
  state.serverClientFails = false;
  state.serverClients = 0;
  lastServerClient = null;
});

describe("the read of a stored engine setting", () => {
  it("S1 reads the user's own row by user_id, two columns of one table", async () => {
    const { client, seen } = makeClient({ rows: [row("user-2", 99900), row("user-1", 50000)] });
    expect(await readEngineSetting(client, "user-1")).toEqual({
      ok: true,
      setting: { kind: "user", cushionFloorCents: 50000, updatedAt: AT },
    });
    expect(seen.tables).toEqual(["user_engine_settings"]);
    expect(seen.selects).toEqual(["cushion_floor_cents,updated_at"]);
    expect(seen.filters).toEqual([["user_id", "user-1"]]);

    // A user with no row has stored nothing; another person's row is not theirs.
    const other = makeClient({ rows: [row("user-2", 99900)] });
    expect(await readEngineSetting(other.client, "user-1")).toEqual({
      ok: true,
      setting: { kind: "default" },
    });
    // The limits of the range are stored values like any other.
    for (const cents of [0, CUSHION_FLOOR_MAX_CENTS]) {
      const edge = makeClient({ rows: [row("user-1", cents)] });
      expect(await readEngineSetting(edge.client, "user-1")).toEqual({
        ok: true,
        setting: { kind: "user", cushionFloorCents: cents, updatedAt: AT },
      });
    }
  });

  it("S2 a failed read is a failure with a code only, never nothing stored", async () => {
    const cases: Array<[Parameters<typeof makeClient>[0], string]> = [
      [{ error: { code: "42501", message: "permission denied: SECRET-DETAIL" } }, "42501"],
      [{ error: { code: "PGRST205", message: "no such table" } }, "PGRST205"],
      [{ error: { message: "no code at all" } }, "none"],
      [{ error: { code: "42501; drop table x", message: "x" } }, "invalid"],
      [{ error: "a string" }, "none"],
      [{ data: null }, "bad_answer"],
      [{ data: { cushion_floor_cents: 50000, updated_at: AT } }, "bad_answer"],
      [{ data: [row("user-1", 50000), row("user-1", 60000)] }, "bad_answer"],
      [{ throws: true }, "throw"],
    ];
    for (const [opts, code] of cases) {
      const { client } = makeClient(opts);
      const read = await readEngineSetting(client, "user-1");
      expect(read, JSON.stringify(opts)).toEqual({ ok: false, code });
      expect(JSON.stringify(read)).not.toContain("SECRET-DETAIL");
    }
  });

  it("S3 a row that cannot be used is a failure, never nothing stored", async () => {
    const bad: unknown[] = [
      row("user-1", -1),
      row("user-1", 1.5),
      row("user-1", CUSHION_FLOOR_MAX_CENTS + 1),
      row("user-1", "50000"),
      row("user-1", null),
      row("user-1", undefined),
      row("user-1", Number.NaN),
      row("user-1", 50000, null),
      row("user-1", 50000, ""),
      row("user-1", 50000, 1764576000),
    ];
    for (const r of bad) {
      const { client } = makeClient({ rows: [r as Row] });
      expect(await readEngineSetting(client, "user-1"), JSON.stringify(r)).toEqual({
        ok: false,
        code: "bad_row",
      });
    }
    const notARow = makeClient({ data: [null] });
    expect(await readEngineSetting(notARow.client, "user-1")).toEqual({ ok: false, code: "bad_row" });
  });

  it("S4 gives the query the signal it was given, and none when it was given none", async () => {
    const controller = new AbortController();
    const withSignal = makeClient({ rows: [row("user-1", 50000)] });
    expect((await readEngineSetting(withSignal.client, "user-1", controller.signal)).ok).toBe(true);
    expect(withSignal.seen.signals).toEqual([controller.signal]);
    const without = makeClient({ rows: [row("user-1", 50000)] });
    expect((await readEngineSetting(without.client, "user-1")).ok).toBe(true);
    expect(without.seen.signals).toEqual([]);
  });

  it("S5 over the server client: the same read, and a client that cannot be made is a failure", async () => {
    expect(await readEngineSettingForUser("user-1")).toEqual({
      ok: true,
      setting: { kind: "user", cushionFloorCents: 50000, updatedAt: "2026-12-01T00:00:00+00:00" },
    });
    expect(state.serverClients).toBe(1);
    expect(lastServerClient?.seen.filters).toEqual([["user_id", "user-1"]]);

    state.serverClientFails = true;
    expect(await readEngineSettingForUser("user-1")).toEqual({
      ok: false,
      code: "client_unavailable",
    });
  });
});
