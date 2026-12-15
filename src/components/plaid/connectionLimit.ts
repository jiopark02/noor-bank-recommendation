// =============================================================================
// The bank connection and linked account limits as the browser shows them,
// before anything is pressed. Display only: the server holds both limits, when
// a link token is asked for and when a token is exchanged, and neither check is
// changed by what is drawn here.
//
// The limits are defined in server modules a client component cannot import as
// values (@/lib/plaidExchange). Only their types are imported here: each
// constant below is typed as that module's value, so a limit changed there
// fails to compile here until this one is changed to match. A test also holds
// the numbers, and the sentences, equal to the server's.
// =============================================================================

import type {
  ACCOUNT_LIMIT,
  CONNECTION_LIMIT,
} from "@/lib/plaidExchange";

/** The most banks one user may connect. Equal to the server's limit by type. */
export const BANK_CONNECTION_LIMIT: typeof CONNECTION_LIMIT = 5;

/** The sentence the server answers a refused attempt with, word for word. */
export const CONNECTION_LIMIT_NOTICE = `You can connect up to ${BANK_CONNECTION_LIMIT} banks. Remove one to add another.`;

/**
 * Whether the listed connections have reached the limit. The count is every
 * listed connection whatever its status, which is what the server counts.
 */
export function isAtConnectionLimit(connectionCount: number): boolean {
  return connectionCount >= BANK_CONNECTION_LIMIT;
}

/** The most accounts one user may link. Equal to the server's limit by type. */
export const LINKED_ACCOUNT_LIMIT: typeof ACCOUNT_LIMIT = 8;

/** The sentence the server answers a user at the account limit with. */
export const ACCOUNT_LIMIT_NOTICE = `You can link up to ${LINKED_ACCOUNT_LIMIT} bank accounts. Remove a bank to add another.`;

/**
 * The accounts over every listed connection whatever its status, which is what
 * the server counts; null when any connection has no count, since the sum is
 * then not known.
 */
export function linkedAccountTotal(
  connections: ReadonlyArray<{ accountCount?: number | null }>
): number | null {
  let total = 0;
  for (let i = 0; i < connections.length; i++) {
    const count = connections[i].accountCount;
    if (typeof count !== "number") return null;
    total += count;
  }
  return total;
}

export function isAtAccountLimit(total: number | null): boolean {
  return total !== null && total >= LINKED_ACCOUNT_LIMIT;
}

/**
 * The line saying how many more accounts fit, so a user can tell before the
 * bank's login how many to choose. Null when the total is not known, when
 * nothing is linked yet, and at or above the limit.
 */
export function remainingAccountsNotice(total: number | null): string | null {
  if (total === null || total <= 0 || total >= LINKED_ACCOUNT_LIMIT) return null;
  const left = LINKED_ACCOUNT_LIMIT - total;
  return `You can link ${left} more ${left === 1 ? "account" : "accounts"}.`;
}
