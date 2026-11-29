import { describe, it, expect } from "vitest";
import { lookupAuthUserByEmail, type AuthUserLookupRpc } from "../authUserLookup";

/**
 * lookupAuthUserByEmail, executed with a fake rpc.
 *
 * Mutations and the test each one turns red:
 *   an error read as "no row"                       -> U2
 *   a non-array answer read as "no row"             -> U3
 *   two rows accepted (first one taken)             -> U4
 *   the uuid check dropped, or confirmed coerced     -> U5
 *   a throw escaping                                -> U6
 */

const ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";

function rpcAnswering(answer: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown]> = [];
  const rpc: AuthUserLookupRpc = async (fn, args) => {
    calls.push([fn, args]);
    return answer;
  };
  return { rpc, calls };
}

describe("lookupAuthUserByEmail", () => {
  it("U1 one well-formed row is found, and the rpc gets the function and the address", async () => {
    const { rpc, calls } = rpcAnswering({
      data: [{ user_id: ID, email_confirmed: false }],
      error: null,
    });
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({
      kind: "found",
      userId: ID,
      confirmed: false,
    });
    expect(calls).toEqual([["auth_user_lookup_by_email", { p_email: "ann@example.com" }]]);

    const confirmed = rpcAnswering({
      data: [{ user_id: ID, email_confirmed: true }],
      error: null,
    });
    expect(await lookupAuthUserByEmail(confirmed.rpc, "ann@example.com")).toEqual({
      kind: "found",
      userId: ID,
      confirmed: true,
    });
  });

  it("U1b an empty answer is none", async () => {
    const { rpc } = rpcAnswering({ data: [], error: null });
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "none" });
  });

  it("U2 an error is error even when rows came with it", async () => {
    const { rpc } = rpcAnswering({
      data: [{ user_id: ID, email_confirmed: true }],
      error: { code: "42501" },
    });
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "error" });
  });

  it.each([null, undefined, {}, "[]", true])(
    "U3 an answer that is not an array (%j) is error",
    async (data) => {
      const { rpc } = rpcAnswering({ data, error: null });
      expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "error" });
    }
  );

  it("U4 more than one row is error", async () => {
    const { rpc } = rpcAnswering({
      data: [
        { user_id: ID, email_confirmed: true },
        { user_id: ID, email_confirmed: false },
      ],
      error: null,
    });
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "error" });
  });

  it.each([
    [null],
    ["row"],
    [{ user_id: "not-a-uuid", email_confirmed: true }],
    [{ user_id: 42, email_confirmed: true }],
    [{ user_id: ID, email_confirmed: "true" }],
    [{ user_id: ID, email_confirmed: 1 }],
    [{ user_id: ID }],
  ])("U5 a row of another shape (%j) is error", async (row) => {
    const { rpc } = rpcAnswering({ data: [row], error: null });
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "error" });
  });

  it("U6 a throw is error", async () => {
    const rpc: AuthUserLookupRpc = async () => {
      throw new Error("network");
    };
    expect(await lookupAuthUserByEmail(rpc, "ann@example.com")).toEqual({ kind: "error" });
  });
});
