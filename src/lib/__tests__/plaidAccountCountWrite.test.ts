import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * setPlaidConnectionAccountCount, executed against a faked service-role
 * client: the function it calls, its arguments, and how each answer is read.
 * The SQL does not run here; the migration probe holds its text.
 *
 * Mutations and the test each one turns red:
 *   an argument renamed, or another id passed                  -> W1
 *   an unknown answer read as one of the three words           -> W2
 *   an error or a throw escaping instead of kind `error`       -> W3
 *   a line written by the helper itself                        -> W3
 */

const state = {
  rpc: vi.fn(),
  clientThrows: false,
};

vi.mock("../supabase", () => ({
  createServerClient: () => {
    if (state.clientThrows) throw new Error("service-role key is not configured");
    return { rpc: state.rpc };
  },
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

import {
  accountCountWriteFromRpc,
  setPlaidConnectionAccountCount,
  UNEXPECTED_COUNT_ANSWER,
} from "../plaidApiUtils";

const USER = "0b7e5a1c-1111-4222-8333-944455556666";

beforeEach(() => {
  state.rpc = vi.fn();
  state.clientThrows = false;
});

describe("setPlaidConnectionAccountCount", () => {
  it("W1 calls the count function with the caller's id, item and count", async () => {
    state.rpc.mockResolvedValue({ data: "updated", error: null });
    expect(await setPlaidConnectionAccountCount(USER, "item-1", 2)).toEqual({ kind: "updated" });
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("plaid_connection_account_count_set", {
      p_user_id: USER,
      p_item_id: "item-1",
      p_account_count: 2,
    });
  });

  it("W2 reads only the three exact words as answers", async () => {
    for (const word of ["updated", "unchanged", "not_found"] as const) {
      expect(accountCountWriteFromRpc(word, null)).toEqual({ kind: word });
    }
    for (const data of [null, undefined, 1, "UPDATED", " updated", "", ["updated"], { r: "updated" }]) {
      expect(accountCountWriteFromRpc(data, null)).toEqual({
        kind: "error",
        code: UNEXPECTED_COUNT_ANSWER,
      });
    }
    expect(accountCountWriteFromRpc("updated", { code: "42501" })).toEqual({
      kind: "error",
      code: "42501",
    });
  });

  it("W3 an error, a rejected call or a client that cannot be made is kind error, with no line written", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {})
    );
    try {
      state.rpc.mockResolvedValue({ data: null, error: { code: "55P03", message: "lock timeout" } });
      expect(await setPlaidConnectionAccountCount(USER, "item-1", 1)).toEqual({
        kind: "error",
        code: "55P03",
      });
      state.rpc.mockRejectedValue(new Error("network"));
      expect(await setPlaidConnectionAccountCount(USER, "item-1", 1)).toEqual({
        kind: "error",
        code: null,
      });
      state.clientThrows = true;
      expect(await setPlaidConnectionAccountCount(USER, "item-1", 1)).toEqual({
        kind: "error",
        code: null,
      });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
