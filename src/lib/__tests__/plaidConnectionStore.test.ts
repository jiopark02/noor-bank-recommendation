import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * storePlaidConnection, executed against a faked service-role client.
 *
 * The row is written through the database function plaid_connection_store,
 * which answers a text. This file holds:
 *   - the call itself: the function's name and every argument, the limit
 *     among them, taken unchanged from the caller;
 *   - how each answer is read: only the exact text `stored` is success, only
 *     the exact text `limit_reached` is the limit, and every other answer is
 *     an ambiguous failure that the exchange answers by reading the row
 *     again, never success;
 *   - an error from the call decided as an insert's error was (23505 apart).
 *
 * The SQL itself does not run here; the migration probe holds its text and
 * a database holds its behaviour.
 *
 * Mutations and the test each one turns red:
 *   the limit argument dropped, or replaced by a literal          -> C1
 *   an argument renamed, or the plaintext token sent              -> C1
 *   an unknown answer read as success                             -> C2, C3
 *   `limit_reached` read as anything but kind `limit`             -> C2
 *   an rpc error read as success                                  -> C4
 */

const state = {
  rpc: vi.fn(),
};

vi.mock("../supabase", () => ({
  createServerClient: () => ({ rpc: state.rpc }),
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("../plaidTokenCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plaidTokenCrypto")>()),
  encryptPlaidAccessToken: (plaintext: string, userId: string) =>
    `cipher(${userId})`,
}));

import {
  storePlaidConnection,
  storeResultFromRpc,
  UNEXPECTED_STORE_ANSWER,
  type PlaidConnectionStore,
} from "../plaidApiUtils";
import {
  CONNECTION_LIMIT,
  exchangeForUser,
  type ExchangeDeps,
} from "../plaidExchange";

const USER = "0b7e5a1c-1111-4222-8333-944455556666";
const PLAINTEXT = "access-sandbox-SENTINEL_plaintext_never_sent_3c9d";

beforeEach(() => {
  state.rpc = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

async function store(maxConnections: number): Promise<PlaidConnectionStore> {
  return storePlaidConnection(
    USER,
    PLAINTEXT,
    "item-1",
    "Server Bank",
    "ins_1",
    maxConnections
  );
}

describe("storePlaidConnection calls the store function", () => {
  it("C1 passes every value, the limit included, as the function's arguments", async () => {
    state.rpc.mockResolvedValue({ data: "stored", error: null });
    await storePlaidConnection(
      USER,
      PLAINTEXT,
      "item-1",
      "Server Bank",
      "ins_1",
      CONNECTION_LIMIT,
      2,
      8,
      true
    );
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("plaid_connection_store_counted", {
      p_user_id: USER,
      p_access_token: `cipher(${USER})`,
      p_item_id: "item-1",
      p_institution_name: "Server Bank",
      p_institution_id: "ins_1",
      p_max_connections: CONNECTION_LIMIT,
      p_account_count: 2,
      p_max_accounts: 8,
      p_enforce_account_limit: true,
    });
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain(PLAINTEXT);
  });

  it("C1 forwards the caller's limit unchanged, so the value has one source", async () => {
    state.rpc.mockResolvedValue({ data: "stored", error: null });
    await store(3);
    expect(state.rpc.mock.calls[0][1].p_max_connections).toBe(3);
  });

  it("C2 reads `stored` as success and `limit_reached` as the limit", async () => {
    state.rpc.mockResolvedValue({ data: "stored", error: null });
    expect(await store(CONNECTION_LIMIT)).toEqual({ ok: true });
    state.rpc.mockResolvedValue({ data: "limit_reached", error: null });
    expect(await store(CONNECTION_LIMIT)).toEqual({
      ok: false,
      kind: "limit",
      dbErrorCode: null,
    });
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a number", 1],
    ["true", true],
    ["another case", "STORED"],
    ["padded", " stored"],
    ["an empty text", ""],
    ["an array", ["stored"]],
    ["an object", { result: "stored" }],
  ])("C2 reads %s as an ambiguous failure, never success", async (_n, data) => {
    state.rpc.mockResolvedValue({ data, error: null });
    expect(await store(CONNECTION_LIMIT)).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: UNEXPECTED_STORE_ANSWER,
    });
  });

  it("C4 decides an error as before: 23505 is unique_violation, others db, a throw db", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "dup" } });
    expect(await store(CONNECTION_LIMIT)).toEqual({
      ok: false,
      kind: "unique_violation",
      dbErrorCode: "23505",
    });
    state.rpc.mockResolvedValue({ data: "stored", error: { code: "55P03" } });
    expect(await store(CONNECTION_LIMIT)).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: "55P03",
    });
    state.rpc.mockRejectedValue(new Error("network"));
    expect(await store(CONNECTION_LIMIT)).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: null,
    });
  });

  it("C2 storeResultFromRpc: an error wins over any data", () => {
    expect(storeResultFromRpc("stored", { code: "PGRST202" })).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: "PGRST202",
    });
  });
});

describe("an unknown answer goes down the exchange's ambiguous path", () => {
  function deps(
    stored: PlaidConnectionStore,
    rowAfter: Record<string, unknown> | null
  ): ExchangeDeps & {
    findOwnItem: ReturnType<typeof vi.fn>;
    itemRemove: ReturnType<typeof vi.fn>;
    lines: string[];
  } {
    const lines: string[] = [];
    const findOwnItem = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockResolvedValue({ ok: true, connection: rowAfter });
    return {
      countConnections: async () => 0,
      accountLimitMode: "enforce" as const,
      readAccountUsage: async () => ({ ok: true as const, accounts: 1 }),
      countItemAccounts: async () => 2,
      findActiveByInstitution: async () => ({ ok: true, connection: null }),
      exchange: async () => ({ accessToken: PLAINTEXT, itemId: "item-1" }),
      itemGet: async () => ({ institutionId: "ins_1", institutionName: "Server Bank" }),
      findOwnItem,
      store: async () => stored,
      itemRemove: vi.fn(async () => "req_fake"),
      plaidEnvironment: "sandbox",
      log: (line: string) => {
        lines.push(line);
      },
      lines,
    };
  }

  it("C3 re-reads the row; no row means revoke and 500, never 200", async () => {
    // MUTATION: storeResultFromRpc returning { ok: true } for an unknown answer.
    state.rpc.mockResolvedValue({ data: 42, error: null });
    const stored = await store(CONNECTION_LIMIT);
    const d = deps(stored, null);
    const out = await exchangeForUser(USER, { publicToken: "public-x" }, d);
    expect(out.kind).toBe("response");
    if (out.kind !== "response") return;
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(d.findOwnItem).toHaveBeenCalledTimes(2);
    expect(d.itemRemove).toHaveBeenCalledTimes(1);
    expect(d.lines.some((l) => l.includes("store_failed db_error=UNEXPECTED_ANSWER"))).toBe(true);
    expect(d.lines.some((l) => l.includes("resolved=stored"))).toBe(false);
  });

  it("C3 re-reads the row; a row means connected, without revoking", async () => {
    state.rpc.mockResolvedValue({ data: null, error: null });
    const stored = await store(CONNECTION_LIMIT);
    const d = deps(stored, { institution_id: "ins_1", institution_name: "Server Bank" });
    const out = await exchangeForUser(USER, { publicToken: "public-x" }, d);
    expect(out.kind).toBe("response");
    if (out.kind !== "response") return;
    expect(out.status).toBe(200);
    expect(d.findOwnItem).toHaveBeenCalledTimes(2);
    expect(d.itemRemove).not.toHaveBeenCalled();
    expect(d.lines.some((l) => l.includes("resolved=already_stored stage=recheck"))).toBe(true);
  });
});
