import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  accountCountChanges,
  reconcileAccountCounts,
  storedAccountCount,
  type StoredCountRow,
} from "../plaidAccountCounts";
import type { AccountCountWrite } from "../plaidApiUtils";
import { ACCOUNT_LIMIT } from "../plaidExchange";

/**
 * The account counts the finance summary writes back after its bank read, and
 * the one line that records a person going over the account limit.
 *
 * Mutations and the test each one turns red:
 *   the status check removed (an unread bank written as zero)        -> C22
 *   the comparison with the stored count removed (every row written) -> C23
 *   the over-limit comparison changed from > to >=                   -> C24
 *   a line carrying a bank, account or item name                     -> C24
 *   a failed or throwing write escaping as a throw                   -> C25a
 *   the count write made for any id but the one passed in            -> C26a
 */

type Read = Parameters<typeof accountCountChanges>[0];

function read(
  connections: Array<[string, "ok" | "login_required" | "failed" | "syncing"]>,
  accounts: Array<[string, string]>
): Read {
  return {
    connections: connections.map(([itemId, status]) => ({
      itemId,
      institutionName: `Bank of ${itemId}`,
      status,
    })),
    accounts: accounts.map(([accountId, itemId]) => ({ accountId, itemId, name: `Acct ${accountId}` })),
  } as unknown as Read;
}

/** `n` accounts of one item, ids `<prefix>1` … `<prefix>n`. */
function accts(prefix: string, itemId: string, n: number): Array<[string, string]> {
  return Array.from({ length: n }, (_, i) => [`${prefix}${i + 1}`, itemId] as [string, string]);
}

function rows(entries: Array<[string, unknown]>): StoredCountRow[] {
  return entries.map(([item_id, account_count]) => ({ item_id, account_count }));
}

describe("storedAccountCount", () => {
  it("reads only a non-negative integer as a count", () => {
    expect(storedAccountCount(0)).toBe(0);
    expect(storedAccountCount(3)).toBe(3);
    for (const bad of [null, undefined, -1, 1.5, Number.NaN, "2", {}, Infinity]) {
      expect(storedAccountCount(bad)).toBeNull();
    }
  });
});

describe("accountCountChanges", () => {
  it("C22 a connection not read in full is left out, whatever its stored count", () => {
    const changes = accountCountChanges(
      read(
        [
          ["item-a", "login_required"],
          ["item-b", "failed"],
          ["item-c", "syncing"],
        ],
        []
      ),
      rows([
        ["item-a", 2],
        ["item-b", null],
        ["item-c", 1],
      ])
    );
    expect(changes).toEqual([]);
  });

  it("C23 a connection whose count equals the stored one is not written", () => {
    const changes = accountCountChanges(
      read(
        [
          ["item-a", "ok"],
          ["item-b", "ok"],
        ],
        [
          ["a1", "item-a"],
          ["a2", "item-a"],
          ["b1", "item-b"],
        ]
      ),
      rows([
        ["item-a", 2],
        ["item-b", 3],
      ])
    );
    expect(changes).toEqual([{ itemId: "item-b", count: 1 }]);
  });

  it("an unknown stored count is written, a read with no accounts is a count of zero, and a row not stored is skipped", () => {
    const changes = accountCountChanges(
      read(
        [
          ["item-a", "ok"],
          ["item-b", "ok"],
          ["item-z", "ok"],
        ],
        [["a1", "item-a"]]
      ),
      rows([
        ["item-a", null],
        ["item-b", 2],
      ])
    );
    expect(changes).toEqual([
      { itemId: "item-a", count: 1 },
      { itemId: "item-b", count: 0 },
    ]);
  });
});

describe("reconcileAccountCounts", () => {
  let lines: string[];
  let writes: Array<[string, string, number]>;
  let answer: (itemId: string) => AccountCountWrite | Promise<AccountCountWrite>;

  beforeEach(() => {
    lines = [];
    writes = [];
    answer = () => ({ kind: "updated" });
  });

  const deps = () => ({
    write: async (userId: string, itemId: string, count: number) => {
      writes.push([userId, itemId, count]);
      return answer(itemId);
    },
    log: (line: string) => lines.push(line),
  });

  it("C24 a sum above the limit after a write logs one line; a sum at the limit logs none", async () => {
    expect(ACCOUNT_LIMIT).toBe(8);
    // 1 (unchanged row) + 8 (written) = 9: one over the limit.
    await reconcileAccountCounts(
      "user-1",
      read(
        [
          ["item-a", "ok"],
          ["item-b", "ok"],
        ],
        [["a1", "item-a"] as [string, string]].concat(accts("b", "item-b", 8))
      ),
      rows([
        ["item-a", 1],
        ["item-b", 1],
      ]),
      deps()
    );
    expect(lines).toEqual(["[plaid-account-cap] user_id=user-1 accounts=9 limit=8 over=true"]);
    expect(lines.join("\n")).not.toMatch(/item-|Bank of|Acct|a1|b1/);

    lines = [];
    // 1 + 7 = 8: at the limit, not over it.
    await reconcileAccountCounts(
      "user-1",
      read(
        [
          ["item-a", "ok"],
          ["item-b", "ok"],
        ],
        [["a1", "item-a"] as [string, string]].concat(accts("b", "item-b", 7))
      ),
      rows([
        ["item-a", 1],
        ["item-b", 1],
      ]),
      deps()
    );
    expect(lines).toEqual([]);
  });

  it("counts every stored row whatever its status, and an unknown row adds nothing", async () => {
    // item-c was not read (not in the read at all) but its stored 7 counts:
    // 2 + 7 = 9, one over the limit.
    await reconcileAccountCounts(
      "user-1",
      read([["item-a", "ok"]], [
        ["a1", "item-a"],
        ["a2", "item-a"],
      ]),
      rows([
        ["item-a", 0],
        ["item-c", 7],
        ["item-d", null],
      ]),
      deps()
    );
    expect(lines).toEqual(["[plaid-account-cap] user_id=user-1 accounts=9 limit=8 over=true"]);
  });

  it("no line when nothing was written, even above the limit", async () => {
    answer = () => ({ kind: "unchanged" });
    await reconcileAccountCounts(
      "user-1",
      read([["item-a", "ok"]], [
        ["a1", "item-a"],
        ["a2", "item-a"],
      ]),
      rows([
        ["item-a", null],
        ["item-c", 9],
      ]),
      deps()
    );
    expect(lines).toEqual([]);
  });

  it("C25a a failed or throwing write logs one line with its code and does not throw; the next write still runs", async () => {
    answer = (itemId) => {
      if (itemId === "item-a") return { kind: "error", code: "55P03" };
      if (itemId === "item-b") throw new Error("boom item-b");
      return { kind: "updated" };
    };
    await expect(
      reconcileAccountCounts(
        "user-1",
        read(
          [
            ["item-a", "ok"],
            ["item-b", "ok"],
            ["item-c", "ok"],
          ],
          [["c1", "item-c"]]
        ),
        rows([
          ["item-a", 5],
          ["item-b", 5],
          ["item-c", null],
        ]),
        deps()
      )
    ).resolves.toBeUndefined();
    expect(writes.map((w) => w[1])).toEqual(["item-a", "item-b", "item-c"]);
    expect(lines).toEqual([
      "[plaid-account-cap] user_id=user-1 write_failed code=55P03",
      "[plaid-account-cap] user_id=user-1 write_failed code=none",
      // The failed rows keep their stored 5 each: 5 + 5 + 1.
      "[plaid-account-cap] user_id=user-1 accounts=11 limit=8 over=true",
    ]);
    expect(lines.join("\n")).not.toContain("boom");
  });

  it("a row gone by the time it is written no longer counts", async () => {
    answer = (itemId) => (itemId === "item-a" ? { kind: "not_found" } : { kind: "updated" });
    await reconcileAccountCounts(
      "user-1",
      read(
        [
          ["item-a", "ok"],
          ["item-b", "ok"],
        ],
        [
          ["a1", "item-a"],
          ["a2", "item-a"],
          ["a3", "item-a"],
          ["b1", "item-b"],
        ]
      ),
      rows([
        ["item-a", null],
        ["item-b", null],
      ]),
      deps()
    );
    expect(lines).toEqual([]);
  });

  it("C26a every write is made for the id passed in, with the count found", async () => {
    await reconcileAccountCounts(
      "verified-user",
      read([["item-a", "ok"]], [
        ["a1", "item-a"],
        ["a2", "item-a"],
      ]),
      rows([["item-a", 1]]),
      deps()
    );
    expect(writes).toEqual([["verified-user", "item-a", 2]]);
  });

  it("defaults to console.warn for its lines", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await reconcileAccountCounts(
        "user-1",
        read([["item-a", "ok"]], [["a1", "item-a"]]),
        rows([["item-a", 0]]),
        { write: async () => ({ kind: "error", code: null }) }
      );
      expect(warn).toHaveBeenCalledWith("[plaid-account-cap] user_id=user-1 write_failed code=none");
    } finally {
      warn.mockRestore();
    }
  });
});
