import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { accountCountChanges, countDistinctAccounts } from "../plaidAccountCounts";
import { accountUsageFromRows, storeResultFromRpc } from "../plaidApiUtils";
import { bankWindow, readBankData, type BankAdapterDeps } from "../plaidEngineAdapter";
import { linkAccountLimitRefusal, resolveAccountLimitMode } from "../plaidExchange";

/**
 * The pure parts of the account limit: the refusal before Link opens, the
 * switch, how the recorded counts are summed, the store function's two account
 * answers, and the one counting rule the exchange and the summary share.
 *
 * Mutations and the test each one turns red:
 *   the link refusal comparing with > instead of >=               -> L1
 *   a failed usage read refusing before Link                      -> L2
 *   an unknown count letting Link open                            -> L3
 *   any value but exactly "off" stopping enforcement              -> S1
 *   an unrecognized value not logged, or its text logged          -> S2
 *   a missing count read as zero                                  -> U1
 *   an account word read as stored or as the connection limit     -> R1
 *   the exchange counting accounts.length instead of distinct ids -> D1
 *   an account without an id counted                              -> D2
 *   re-link or the webhook checking the account limit             -> P1
 */

const LINK_MESSAGE = "You can link up to 8 bank accounts. Remove a bank to add another.";
const UNKNOWN_MESSAGE =
  "We couldn't confirm how many bank accounts you have linked. If a bank needs attention, re-link or remove it, then try again.";

describe("linkAccountLimitRefusal", () => {
  it("L1 refuses at the limit and above it, and not one below", () => {
    expect(linkAccountLimitRefusal({ ok: true, accounts: 7 })).toBeNull();
    expect(linkAccountLimitRefusal({ ok: true, accounts: 0 })).toBeNull();
    for (const accounts of [8, 9]) {
      expect(linkAccountLimitRefusal({ ok: true, accounts })).toEqual({
        status: 422,
        body: { error: LINK_MESSAGE, code: "ACCOUNT_LIMIT_REACHED" },
      });
    }
  });

  it("L2 lets Link open when the read failed", () => {
    expect(linkAccountLimitRefusal({ ok: false })).toBeNull();
  });

  it("L3 refuses an unknown count with 503 and its own code", () => {
    expect(linkAccountLimitRefusal({ ok: true, accounts: null })).toEqual({
      status: 503,
      body: { error: UNKNOWN_MESSAGE, code: "ACCOUNT_COUNT_UNKNOWN" },
    });
  });
});

describe("resolveAccountLimitMode", () => {
  function run(raw: string | undefined) {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return { mode: resolveAccountLimitMode(raw), lines: error.mock.calls.slice() };
    } finally {
      error.mockRestore();
    }
  }

  it("S1 only the exact text off stops enforcing", () => {
    expect(run("off").mode).toBe("off");
    for (const raw of [undefined, "", "enforce", "of", "OFF", "Off", " off", "off ", "false", "0"]) {
      expect(run(raw).mode).toBe("enforce");
    }
  });

  it("S2 unset, empty and enforce are silent; a typo logs one fixed line without the value", () => {
    for (const raw of [undefined, "", "enforce", "off"]) {
      expect(run(raw).lines).toEqual([]);
    }
    expect(run("0ff-typo").lines).toEqual([
      ["[plaid-account-cap] unrecognized ACCOUNT_LIMIT_MODE; enforcing"],
    ]);
  });
});

describe("accountUsageFromRows", () => {
  const rows = (...counts: unknown[]) => ({
    data: counts.map((account_count) => ({ account_count })),
    error: null,
  });

  it("U1 sums the counts; one unusable count makes the sum unknown", () => {
    expect(accountUsageFromRows(rows())).toEqual({ ok: true, accounts: 0 });
    expect(accountUsageFromRows(rows(3, 0, 5))).toEqual({ ok: true, accounts: 8 });
    for (const bad of [null, undefined, -1, 1.5, "2", Number.NaN]) {
      expect(accountUsageFromRows(rows(3, bad))).toEqual({ ok: true, accounts: null });
    }
  });

  it("an error or a payload that is not a list is a failed read", () => {
    expect(accountUsageFromRows({ data: [], error: { code: "42703" } })).toEqual({ ok: false });
    expect(accountUsageFromRows({ data: null, error: null })).toEqual({ ok: false });
  });
});

describe("the store function's account answers", () => {
  it("R1 reads each word as its own refusal, never as stored", () => {
    expect(storeResultFromRpc("account_limit_reached", null)).toEqual({
      ok: false,
      kind: "account_limit",
      dbErrorCode: null,
    });
    expect(storeResultFromRpc("account_count_unknown", null)).toEqual({
      ok: false,
      kind: "account_unknown",
      dbErrorCode: null,
    });
  });
});

describe("one counting rule at the exchange and in the summary", () => {
  const account = (id: string) => ({
    account_id: id,
    name: "Checking",
    type: "depository",
    subtype: "checking",
    mask: "1111",
    balances: { current: 1, available: 1, limit: null, iso_currency_code: "USD" },
  });

  it("D1 an id an Item sends twice counts once in both", async () => {
    const answer = [account("a1"), account("a2"), account("a1")];
    const deps: BankAdapterDeps = {
      plaid: {
        accountsGet: async () => ({ data: { accounts: answer } }),
      } as unknown as BankAdapterDeps["plaid"],
      decrypt: (stored: string) => stored,
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let changes;
    try {
      const read = await readBankData(
        "user-1",
        [{ item_id: "item-1", access_token: "token", institution_name: "Bank" }],
        { accounts: true, transactions: false, recurring: false },
        bankWindow("2026-11-11", 30),
        deps,
        { itemStatus: false }
      );
      changes = accountCountChanges(read, [{ item_id: "item-1", account_count: null }]);
    } finally {
      log.mockRestore();
    }
    expect(countDistinctAccounts(answer)).toBe(2);
    expect(changes).toEqual([{ itemId: "item-1", count: 2 }]);
  });

  it("D2 cannot count an answer that is not a list or holds an account without an id", () => {
    expect(countDistinctAccounts([])).toBe(0);
    for (const bad of [null, undefined, {}, [null], [{}], [account("a1"), account("  ")]]) {
      expect(() => countDistinctAccounts(bad)).toThrow();
    }
  });
});

describe("re-link and the webhook", () => {
  it("P1 name nothing of the account limit's checks", () => {
    for (const file of [
      "../../app/api/plaid/relink/route.ts",
      "../../app/api/plaid/webhook/route.ts",
      "../plaidWebhook.ts",
    ]) {
      const source = readFileSync(path.resolve(__dirname, file), "utf8");
      expect(source, file).not.toMatch(
        /readPlaidAccountUsage|linkAccountLimitRefusal|ACCOUNT_LIMIT/
      );
    }
  });
});
