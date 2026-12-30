import type { BankRead } from "./plaidEngineAdapter";
import type { AccountCountWrite } from "./plaidApiUtils";

/**
 * Keeping each connection's recorded account count in step with what its bank
 * sends, and recording when a person's linked accounts go over ACCOUNT_LIMIT.
 *
 * The exchange of a new connection records the count Plaid reported then. A
 * connection's accounts can change afterwards without the server being told
 * (a re-link that shares more accounts, say), and a row stored before counts
 * were recorded has none. The finance summary already reads every active
 * connection's accounts, so after that read the count of each connection it
 * read is written back when it differs from the stored one.
 *
 * Only a connection read in full (status "ok") is counted: a connection that
 * was not read keeps the count it has, so a bank that needs attention never
 * has its count overwritten with zero. The count is the number of the read's
 * accounts that carry the connection's itemId. The read keeps one copy of an
 * account id seen under two Items, so the later Item is counted without it.
 *
 * Nothing here refuses anything or changes the summary's answer: going over
 * the limit this way is recorded, by the stored counts and by one log line,
 * and stops only the next new connection. A failed write leaves the stored
 * count as it was and logs one line; it never throws.
 *
 * The log lines carry the user id, counts and an error code: never an account,
 * bank or institution name, an amount or an item id.
 */

/**
 * The most accounts one person may link, summed over the account counts
 * recorded on the plaid_connections rows they stored themselves. The one
 * value of this limit: whatever compares against it imports it from here, or
 * from plaidExchange, which exports it again.
 *
 * It is defined here, in a module that imports types only, so that the finance
 * summary can compare against it without loading the exchange's modules.
 */
export const ACCOUNT_LIMIT = 8;

export type AccountLimitMode = "enforce" | "off";

/**
 * Maps ACCOUNT_LIMIT_MODE to a mode, with the polarity of the other limit
 * switches: only the exact string "off" stops enforcing, with no trimming and
 * no case folding. Unset, empty and "enforce" enforce silently; any other value
 * enforces and logs one line, without the value.
 */
export function resolveAccountLimitMode(raw: string | undefined): AccountLimitMode {
  if (raw === "off") return "off";
  if (raw !== undefined && raw !== "" && raw !== "enforce") {
    console.error("[plaid-account-cap] unrecognized ACCOUNT_LIMIT_MODE; enforcing");
  }
  return "enforce";
}

/** The subset of a stored connection row this module reads. */
export type StoredCountRow = {
  item_id: unknown;
  account_count?: unknown;
};

export type AccountCountChange = { itemId: string; count: number };

export type AccountCountDeps = {
  /** Writes one count; reports every outcome by kind (setPlaidConnectionAccountCount). */
  write: (userId: string, itemId: string, count: number) => Promise<AccountCountWrite>;
  /** Defaults to console.warn. Injected so tests can read the lines. */
  log?: (line: string) => void;
};

/** A stored count as a number, or null when it is absent, NULL or not a count. */
export function storedAccountCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}

/**
 * How many accounts one Item's /accounts/get answer holds: each account id
 * once, and an account without a usable id makes the whole answer uncountable.
 * The summary's read treats ids the same way (it keeps one copy of an id, and
 * fails a connection with an account that has none). Throws when it cannot
 * count.
 *
 * The two rules differ in one place: the summary's read also fails a
 * connection with an account that has no balances object, while only
 * account_id is looked at here. Such an Item is counted and stored at the
 * exchange, but the summary never reads it as "ok", so its count is not
 * rewritten and the number stored at the exchange stays.
 */
export function countDistinctAccounts(accounts: unknown): number {
  if (!Array.isArray(accounts)) {
    throw new Error("accounts answer is not a list");
  }
  const ids = new Set<string>();
  for (let i = 0; i < accounts.length; i++) {
    const account: unknown = accounts[i];
    const id =
      typeof account === "object" && account !== null
        ? (account as Record<string, unknown>).account_id
        : undefined;
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error("account without a usable id");
    }
    ids.add(id);
  }
  return ids.size;
}

/**
 * Pure: the connections whose count, as this read found it, differs from the
 * stored one. A connection not read in full, or with no stored row, is left
 * out.
 */
export function accountCountChanges(
  read: Pick<BankRead, "connections" | "accounts">,
  storedRows: readonly StoredCountRow[]
): AccountCountChange[] {
  const counted = new Map<string, number>();
  for (let i = 0; i < read.accounts.length; i++) {
    const itemId = read.accounts[i].itemId;
    counted.set(itemId, (counted.get(itemId) ?? 0) + 1);
  }
  const changes: AccountCountChange[] = [];
  for (let i = 0; i < read.connections.length; i++) {
    const connection = read.connections[i];
    if (connection.status !== "ok") continue;
    const row = storedRows.find((r) => r.item_id === connection.itemId);
    if (!row) continue;
    const count = counted.get(connection.itemId) ?? 0;
    if (storedAccountCount(row.account_count) !== count) {
      changes.push({ itemId: connection.itemId, count });
    }
  }
  return changes;
}

/**
 * Writes every changed count, one after another, each awaited; then, when any
 * count was written, sums the counts now known over every stored row of the
 * user (whatever its status, as the store counts them) and logs one warning
 * when that sum is above ACCOUNT_LIMIT. A row whose count is still unknown
 * adds nothing to the sum.
 *
 * `userId` must be the verified token's id: it is the id every write is made
 * for.
 */
export async function reconcileAccountCounts(
  userId: string,
  read: Pick<BankRead, "connections" | "accounts">,
  storedRows: readonly StoredCountRow[],
  deps: AccountCountDeps
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.warn(line));
  const changes = accountCountChanges(read, storedRows);
  if (changes.length === 0) return;

  const known = new Map<string, number | null>();
  for (let i = 0; i < storedRows.length; i++) {
    const row = storedRows[i];
    if (typeof row.item_id === "string") {
      known.set(row.item_id, storedAccountCount(row.account_count));
    }
  }

  let written = false;
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    let result: AccountCountWrite;
    try {
      result = await deps.write(userId, change.itemId, change.count);
    } catch {
      result = { kind: "error", code: null };
    }
    if (result.kind === "updated" || result.kind === "unchanged") {
      known.set(change.itemId, change.count);
      if (result.kind === "updated") written = true;
    } else if (result.kind === "not_found") {
      // The row went away after it was read; it no longer counts.
      known.delete(change.itemId);
    } else if (result.kind === "error") {
      log(`[plaid-account-cap] user_id=${userId} write_failed code=${result.code ?? "none"}`);
    }
  }

  if (!written) return;
  let total = 0;
  known.forEach((count) => {
    if (count !== null) total += count;
  });
  if (total > ACCOUNT_LIMIT) {
    log(
      `[plaid-account-cap] user_id=${userId} accounts=${total} limit=${ACCOUNT_LIMIT} over=true`
    );
  }
}
