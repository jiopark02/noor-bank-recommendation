import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  AccountSubtype,
  AccountType,
  ItemUpdateTypeEnum,
  PersonalFinanceCategoryVersion,
  RecurringTransactionFrequency,
  TransactionPaymentChannelEnum,
  TransactionStreamStatus,
  type AccountBalance,
  type AccountBase,
  type AccountsGetResponse,
  type Item,
  type ItemGetResponse,
  type Transaction,
  type TransactionStream,
  type TransactionsGetResponse,
  type TransactionsRecurringGetResponse,
} from "plaid";
import {
  MAX_TRANSACTION_PAGES,
  READ_WINDOW_DAYS,
  TRANSACTIONS_PAGE_SIZE,
  bankWindow,
  displayTransactions,
  isUsableTransaction,
  readBankData,
  resolveToday,
  instantInZone,
  isEngineInstant,
  safeToSpendHiddenLogLine,
  collapsedAccountIds,
  summaryConnections,
  toDisplayTransaction,
  toPackageInput,
  type EngineInputDates,
  type BankAdapterDeps,
  type PlaidReadCalls,
  type StoredConnectionRow,
} from "../plaidEngineAdapter";
import { analyzeCashFlow, evaluateAccounts, type AcctInput } from "@sungwon0162/cf-engine";
import { PlaidTokenCryptoError } from "../plaidTokenCrypto";

/**
 * Plaid -> engine adapter, executed against a fake Plaid client.
 *
 * Every fake Plaid object below is built as the SDK's own type (AccountBase,
 * Transaction, TransactionStream and the three responses), so a fixture cannot
 * carry a field the SDK does not declare. Test files are outside the build's
 * type-check; type-check this file directly when changing a fixture.
 *
 * Mutations that turn this file red:
 *   - amounts converted by truncation, or passed through as dollars -> cents
 *   - a missing balance read as 0 (`?? 0`, `|| 0`)                 -> null balances
 *   - the app's collapsed type mapping reused ("checking")         -> account types
 *   - the page loop removed, or its cap removed / truncation unset -> paging
 *   - the empty-page stop removed                                  -> empty page
 *   - the PFC version option dropped from either call              -> version
 *   - recurring frequency or status normalized                     -> streams
 *   - an expired login skipped without a status                    -> login required
 *   - a failed bank's partial data kept                            -> failed
 *   - some rows failing to decrypt thrown for the whole read       -> decrypt, some rows
 *   - a row that would not decrypt sent to Plaid, or reported ok   -> decrypt, some rows
 *   - the throw when every row fails to decrypt removed            -> decrypt, every row
 *   - the decrypt log line carrying the message or stored value    -> decrypt log
 *   - the decrypt log line indistinguishable from a Plaid failure  -> decrypt log
 *   - recurring failure or an empty stream list sent as streams    -> recurring
 *   - PRODUCT_NOT_READY reported as failed                         -> syncing
 *   - the account-currency fill for a stream with no code removed  -> stream currency
 *   - the fill applied over a code Plaid sent                      -> stream currency
 *   - a stream currency shape miscounted in the log                -> stream currency log
 *   - any usability condition dropped (a numeric-string or null
 *     amount accepted included)                                    -> transaction filter
 *   - a field read before the element is known to be an object     -> transaction filter
 *   - a later copy of a transaction id kept, or the repeat check
 *     made per connection                                          -> transaction filter
 *   - the same id on another account counted as a duplicate        -> transaction filter
 *   - counts moved between connections, or logged with an id       -> transaction filter
 *   - the earliest date taken before the repeat check              -> transaction filter
 *   - the page offset advanced by the elements kept                -> transaction filter
 */

const RANGE = { start: "2026-08-14", end: "2026-11-11" };
const DATES: EngineInputDates = {
  nowIso: "2026-11-11T12:00:00Z",
  today: "2026-11-11",
  dateBasis: "utc",
  readWindow: RANGE,
  period: RANGE,
};
const ALL ={ accounts: true, transactions: true, recurring: true };
const USER = "user-1";

/** The engine package's whole answer for a read, with DATES. */
function packageAnswer(read: Awaited<ReturnType<typeof readBankData>>): any {
  return analyzeCashFlow(toPackageInput(read, DATES), {});
}

/** How complete the engine finds a read, from its connections. */
function readCompleteness(read: Awaited<ReturnType<typeof readBankData>>) {
  return packageAnswer(read).period.completeness;
}

/** The engine's recurring answer for a read, with DATES. */
function engineRecurringOf(read: Awaited<ReturnType<typeof readBankData>>) {
  return packageAnswer(read).recurring;
}

function row(n: number): StoredConnectionRow {
  return { access_token: `CIPHER_${n}`, item_id: `item-${n}`, institution_name: `Bank ${n}` };
}

function plaidError(code: string): Error {
  const e = new Error("Request failed with status code 400") as Error & {
    response: unknown;
    isAxiosError: boolean;
  };
  e.isAxiosError = true;
  e.response = { status: 400, data: { error_code: code, error_type: "ITEM_ERROR" } };
  return e;
}

const ITEM: Item = {
  item_id: "item-x",
  webhook: null,
  error: null,
  available_products: [],
  billed_products: [],
  consent_expiration_time: null,
  update_type: ItemUpdateTypeEnum.Background,
};

function account(over: Partial<AccountBase> = {}, balances: Partial<AccountBalance> = {}): AccountBase {
  return {
    account_id: "acc-1",
    name: "Checking",
    official_name: null,
    mask: "0000",
    type: AccountType.Depository,
    subtype: AccountSubtype.Checking,
    balances: {
      current: 100.5,
      available: 90.25,
      limit: null,
      iso_currency_code: "USD",
      unofficial_currency_code: null,
      ...balances,
    },
    ...over,
  };
}

function txn(id: string, over: Partial<Transaction> = {}): Transaction {
  return {
    transaction_id: id,
    account_id: "acc-1",
    amount: 12.34,
    iso_currency_code: "USD",
    unofficial_currency_code: null,
    date: "2026-11-01",
    pending: false,
    pending_transaction_id: null,
    account_owner: null,
    name: "Coffee",
    merchant_name: "Cafe",
    logo_url: null,
    category: ["Food and Drink"],
    personal_finance_category: {
      primary: "FOOD_AND_DRINK",
      detailed: "FOOD_AND_DRINK_COFFEE",
      version: PersonalFinanceCategoryVersion.V2,
    },
    location: {
      address: null,
      city: null,
      region: null,
      postal_code: null,
      country: null,
      lat: null,
      lon: null,
      store_number: null,
    },
    payment_meta: {
      reference_number: null,
      ppd_id: null,
      payee: null,
      by_order_of: null,
      payer: null,
      payment_method: null,
      payment_processor: null,
      reason: null,
    },
    authorized_date: null,
    authorized_datetime: null,
    datetime: null,
    payment_channel: TransactionPaymentChannelEnum.InStore,
    transaction_code: null,
    ...over,
  };
}

function stream(id: string, over: Partial<TransactionStream> = {}): TransactionStream {
  return {
    stream_id: id,
    account_id: "acc-1",
    category: null,
    category_id: null,
    description: "NETFLIX",
    merchant_name: "Netflix",
    first_date: "2026-08-20",
    last_date: "2026-10-20",
    predicted_next_date: "2026-11-20",
    frequency: RecurringTransactionFrequency.Monthly,
    transaction_ids: [],
    average_amount: { amount: 15.49, iso_currency_code: "USD", unofficial_currency_code: null },
    last_amount: { amount: 15.49, iso_currency_code: "USD", unofficial_currency_code: null },
    is_active: true,
    status: TransactionStreamStatus.Mature,
    is_user_modified: false,
    ...over,
  };
}

type Script = {
  accounts?: AccountBase[] | Error;
  /** One entry per page call, in order; the last repeats. */
  pages?: Array<{ transactions: Transaction[]; total: number } | Error>;
  streams?: TransactionStream[] | Error;
  inflow?: TransactionStream[];
  /** /item/get: the last successful update, an error, or "throw" to fail before the call. */
  item?: { lastSuccessfulUpdate: string | null } | Error | "throw";
};

function fakePlaid(scripts: Record<string, Script>) {
  const calls = {
    accounts: [] as unknown[],
    transactions: [] as any[],
    recurring: [] as any[],
    item: [] as any[],
  };
  const pageIndex: Record<string, number> = {};
  const plaid: PlaidReadCalls = {
    itemGet(req) {
      calls.item.push(req);
      const s = scripts[req.access_token] ?? {};
      if (s.item === "throw") throw new Error("thrown before the call");
      if (s.item instanceof Error) return Promise.reject(s.item);
      const last = s.item ? s.item.lastSuccessfulUpdate : "2026-11-11T03:00:00Z";
      const data: ItemGetResponse = {
        item: { ...ITEM, available_products: [], billed_products: [] },
        status: { transactions: { last_successful_update: last, last_failed_update: null } },
        request_id: "req",
      };
      return Promise.resolve({ data });
    },
    async accountsGet(req) {
      calls.accounts.push(req);
      const s = scripts[req.access_token] ?? {};
      if (s.accounts instanceof Error) throw s.accounts;
      const data: AccountsGetResponse = {
        accounts: s.accounts ?? [account()],
        item: ITEM,
        request_id: "req",
      };
      return { data };
    },
    async transactionsGet(req, options) {
      calls.transactions.push({ req, options });
      const s = scripts[req.access_token] ?? {};
      const pages = s.pages ?? [{ transactions: [txn("t1")], total: 1 }];
      const i = pageIndex[req.access_token] ?? 0;
      pageIndex[req.access_token] = i + 1;
      const page = pages[Math.min(i, pages.length - 1)];
      if (page instanceof Error) throw page;
      const data: TransactionsGetResponse = {
        accounts: [],
        transactions: page.transactions,
        total_transactions: page.total,
        item: ITEM,
        request_id: "req",
      };
      return { data };
    },
    async transactionsRecurringGet(req) {
      calls.recurring.push(req);
      const s = scripts[req.access_token] ?? {};
      if (s.streams instanceof Error) throw s.streams;
      const data: TransactionsRecurringGetResponse = {
        inflow_streams: s.inflow ?? [],
        outflow_streams: s.streams ?? [stream("s1")],
        updated_datetime: "2026-11-11T00:00:00Z",
        request_id: "req",
      };
      return { data };
    },
  };
  return { plaid, calls };
}

function deps(plaid: PlaidReadCalls): BankAdapterDeps {
  return {
    plaid,
    decrypt: (stored) => {
      if (!stored.startsWith("CIPHER_")) throw new Error("decrypt failed");
      return stored.replace("CIPHER_", "TOKEN_");
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("bankWindow", () => {
  it("ends on the given day and spans the given days, inclusive of both ends", () => {
    expect(bankWindow("2026-11-11", 90)).toEqual({ start: "2026-08-14", end: "2026-11-11" });
    expect(bankWindow("2026-11-11", READ_WINDOW_DAYS)).toEqual({
      start: "2025-10-11",
      end: "2026-11-11",
    });
    expect(bankWindow("2026-11-11", 1)).toEqual({ start: "2026-11-11", end: "2026-11-11" });
    expect(READ_WINDOW_DAYS).toBe(397);
  });

  it("crosses a leap day", () => {
    expect(bankWindow("2028-03-01", 2)).toEqual({ start: "2028-02-29", end: "2028-03-01" });
  });

  it("refuses an invalid day or length (caller bug)", () => {
    expect(() => bankWindow("2026-11-31", 90)).toThrow(/invalid today/);
    expect(() => bankWindow("2026-11-11", 0)).toThrow(/invalid days/);
    expect(() => bankWindow("2026-11-11", 1.5)).toThrow(/invalid days/);
  });
});

/*
 * The user's today from the time zone the client sent.
 *
 * Mutations that turn this block red:
 *   - the character check skipped (an offset like "+05:30" is a valid zone
 *     for the platform)                                -> "refuses …"
 *   - today taken in UTC whatever the zone             -> "takes the date …"
 *   - a refused value answered as user_time_zone       -> "refuses …"
 */
describe("resolveToday", () => {
  const AT_0500Z = new Date("2026-11-11T05:00:00Z");

  it("takes the date in the given zone", () => {
    expect(resolveToday("America/Los_Angeles", AT_0500Z)).toEqual({
      today: "2026-11-10",
      dateBasis: "user_time_zone",
      timeZone: "America/Los_Angeles",
    });
    expect(resolveToday("Asia/Seoul", AT_0500Z)).toEqual({
      today: "2026-11-11",
      dateBasis: "user_time_zone",
      timeZone: "Asia/Seoul",
    });
    expect(resolveToday("Pacific/Kiritimati", new Date("2026-11-11T12:00:00Z"))).toEqual({
      today: "2026-11-12",
      dateBasis: "user_time_zone",
      timeZone: "Pacific/Kiritimati",
    });
  });

  it("accepts aliases and any letter case, as the platform does", () => {
    for (const zone of ["america/los_angeles", "US/Pacific", "UTC", "Etc/UTC"]) {
      expect(resolveToday(zone, AT_0500Z).dateBasis, zone).toBe("user_time_zone");
    }
    expect(resolveToday("US/Pacific", AT_0500Z).today).toBe("2026-11-10");
  });

  // Red if: the zone is passed on as the client wrote it instead of the
  // name the platform resolved it to.
  it("passes on the zone as the platform names it, not as the client wrote it", () => {
    expect(resolveToday("america/los_angeles", AT_0500Z).timeZone).toBe("America/Los_Angeles");
  });

  it("refuses anything else and falls back to the UTC date", () => {
    const refused: unknown[] = [
      undefined,
      null,
      123,
      {},
      "",
      " ",
      "Etc/Unknown",
      "Mars/Base",
      "+05:30",
      "America/Los Angeles",
      "America/Los_Angeles\n",
      "A".repeat(65),
    ];
    for (const raw of refused) {
      expect(resolveToday(raw, AT_0500Z), JSON.stringify(raw)).toEqual({
        today: "2026-11-11",
        dateBasis: "utc",
        timeZone: null,
      });
    }
  });
});

describe("account mapping", () => {
  it("converts dollars to rounded integer cents", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { accounts: [account({}, { current: 15.49, available: -0.5 })] },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.accounts[0].currentCents).toBe(1549);
    expect(read.accounts[0].availableCents).toBe(-50);
  });

  it("keeps a missing balance null rather than 0", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { accounts: [account({}, { current: null, available: null, limit: null })] },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.accounts[0].currentCents).toBeNull();
    expect(read.accounts[0].availableCents).toBeNull();
    expect(read.accounts[0].limitCents).toBeNull();
  });

  it("keeps Plaid's own account type", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        accounts: [
          account({ account_id: "a", type: AccountType.Depository }),
          account({ account_id: "b", type: AccountType.Brokerage }),
          account({ account_id: "c", type: AccountType.Credit }),
          // Deliberately outside the SDK's enum: a type a later API version adds.
          account({ account_id: "d", type: "something-new" as unknown as AccountType }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.accounts.map((a) => a.type)).toEqual([
      "depository",
      "brokerage",
      "credit",
      "other",
    ]);
  });
});

describe("transaction paging", () => {
  it("reads every page up to total_transactions", async () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => txn(`t${from + i}`));
    const { plaid, calls } = fakePlaid({
      TOKEN_1: {
        pages: [
          { transactions: page(0, 500), total: 1200 },
          { transactions: page(500, 500), total: 1200 },
          { transactions: page(1000, 200), total: 1200 },
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(calls.transactions.map((c) => c.req.options.offset)).toEqual([0, 500, 1000]);
    expect(calls.transactions.every((c) => c.req.options.count === TRANSACTIONS_PAGE_SIZE)).toBe(true);
    expect(read.transactions).toHaveLength(1200);
    expect(read.engineConnections[0].transactionsTruncated).toBe(false);
    expect(readCompleteness(read)).toBe("complete");
  });

  it("stops at the page cap and reports the window as possibly truncated", async () => {
    const full = Array.from({ length: 500 }, (_, i) => txn(`t${i}`));
    const { plaid, calls } = fakePlaid({
      TOKEN_1: { pages: [{ transactions: full, total: 99_999 }] },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(calls.transactions).toHaveLength(MAX_TRANSACTION_PAGES);
    expect(read.engineConnections[0].transactionsTruncated).toBe(true);
    expect(readCompleteness(read)).toBe("possibly_truncated");
  });

  it("stops on an empty page that should not be empty, and reports truncation", async () => {
    const { plaid, calls } = fakePlaid({
      TOKEN_1: {
        pages: [
          { transactions: [txn("a"), txn("b")], total: 1000 },
          { transactions: [], total: 1000 },
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(calls.transactions).toHaveLength(2);
    expect(read.engineConnections[0].transactionsTruncated).toBe(true);
    expect(readCompleteness(read)).toBe("possibly_truncated");
  });

  it("asks both Plaid calls for PFC v2 and carries PFC on each transaction", async () => {
    const { plaid, calls } = fakePlaid({});
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(calls.transactions[0].req.options.personal_finance_category_version).toBe("v2");
    expect(calls.recurring[0].options.personal_finance_category_version).toBe("v2");
    expect(calls.transactions[0].options).toEqual({ timeout: 10_000 });
    expect(calls.transactions[0].req.start_date).toBe(RANGE.start);
    expect(calls.transactions[0].req.end_date).toBe(RANGE.end);
    expect(read.transactions[0]).toMatchObject({
      amountCents: 1234,
      pfcPrimary: "FOOD_AND_DRINK",
      pfcDetailed: "FOOD_AND_DRINK_COFFEE",
      category: ["Food and Drink"],
    });
  });
});

describe("recurring streams", () => {
  it("keeps frequency, status, is_active and last_amount as Plaid sent them", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [
          stream("bi", { frequency: RecurringTransactionFrequency.Biweekly }),
          stream("semi", { frequency: RecurringTransactionFrequency.SemiMonthly }),
          stream("gone", {
            is_active: false,
            status: TransactionStreamStatus.Tombstoned,
            last_amount: { amount: 9.99, iso_currency_code: "USD", unofficial_currency_code: null },
          }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.engineConnections[0].recurringRead).toBe("ok");
    expect(engineRecurringOf(read).source).toBe("plaid_streams");
    const streams = read.streams;
    expect(streams.map((s) => s.frequency)).toEqual(["BIWEEKLY", "SEMI_MONTHLY", "MONTHLY"]);
    expect(streams[2]).toMatchObject({ isActive: false, status: "TOMBSTONED", lastAmountCents: 999, averageAmountCents: 1549 });
  });

  it("a failed recurring call leaves the bank read but recurring unknown", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { streams: plaidError("INTERNAL_SERVER_ERROR") } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("ok");
    expect(read.engineConnections[0]).toMatchObject({ state: "ok", recurringRead: "failed" });
    expect(read.streams).toEqual([]);
    expect(engineRecurringOf(read)).toMatchObject({ source: "unavailable", totalMonthlyCents: null });
  });

  it("an empty stream list is unknown, not zero", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { streams: [] } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.engineConnections[0].recurringRead).toBe("empty");
    expect(engineRecurringOf(read)).toMatchObject({ source: "unavailable", totalMonthlyCents: null });
  });

  it("is not called when not requested", async () => {
    const { plaid, calls } = fakePlaid({});
    await readBankData(USER, [row(1)], { accounts: false, transactions: true, recurring: false }, RANGE, deps(plaid));
    expect(calls.recurring).toHaveLength(0);
    expect(calls.accounts).toHaveLength(0);
  });
});

describe("stream currency", () => {
  // A shape the SDK allows: iso_currency_code is `string | null` on both amounts.
  const noCode = (amount: number) => ({
    amount,
    iso_currency_code: null,
    unofficial_currency_code: null,
  });
  const iso = (amount: number, code: string) => ({
    amount,
    iso_currency_code: code,
    unofficial_currency_code: null,
  });
  const unofficial = (amount: number, code: string) => ({
    amount,
    iso_currency_code: null,
    unofficial_currency_code: code,
  });
  const streamsOf = (read: Awaited<ReturnType<typeof readBankData>>) => read.streams;
  const engineRecurring = (read: Awaited<ReturnType<typeof readBankData>>) =>
    packageAnswer(read).recurring;
  const bankReadLine = (spy: unknown) =>
    (spy as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith("[bank-read]"));

  beforeEach(() => {
    vi.mocked(console.log).mockClear();
    vi.mocked(console.warn).mockClear();
  });

  it("a USD account's stream with no currency on either amount is counted as a USD charge", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [stream("s-none", { average_amount: noCode(15.49), last_amount: noCode(15.49) })],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(streamsOf(read)[0].currency).toBe("USD");
    const recurring = engineRecurring(read);
    expect(recurring.items.map((i: any) => [i.streamId, i.monthlyCents])).toEqual([["s-none", 1549]]);
    expect(recurring.totalMonthlyCents).toBe(1549);
  });

  it("stays without a currency when its account is missing or has no ISO code", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        accounts: [
          account(),
          account({ account_id: "acc-btc" }, { iso_currency_code: null, unofficial_currency_code: "BTC" }),
        ],
        streams: [
          stream("s-orphan", { account_id: "acc-elsewhere", average_amount: noCode(5), last_amount: noCode(5) }),
          stream("s-btc", { account_id: "acc-btc", average_amount: noCode(5), last_amount: noCode(5) }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(streamsOf(read).map((s) => s.currency)).toEqual([null, null]);
    // A stream not in US dollars has no amount the engine can use, so the
    // monthly total is unknown rather than counted without it.
    const recurring = engineRecurring(read);
    expect(recurring.items.map((i: any) => [i.streamId, i.monthlyCents])).toEqual([
      ["s-btc", null],
      ["s-orphan", null],
    ]);
    expect(recurring.totalMonthlyCents).toBeNull();
  });

  it("does not take a currency from another connection's account", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [stream("s-cross", { account_id: "acc-2", average_amount: noCode(5), last_amount: noCode(5) })],
      },
      TOKEN_2: { accounts: [account({ account_id: "acc-2" })], streams: [] },
    });
    const read = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    expect(streamsOf(read).map((s) => [s.streamId, s.currency])).toEqual([["s-cross", null]]);
  });

  it("keeps a code Plaid sent: an unofficial or differently cased code stays excluded", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [
          stream("s-btc", { average_amount: unofficial(5, "BTC"), last_amount: unofficial(5, "BTC") }),
          stream("s-lower", { average_amount: iso(5, "usd"), last_amount: iso(5, "usd") }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(streamsOf(read).map((s) => s.currency)).toEqual([null, "usd"]);
    const recurring = engineRecurring(read);
    expect(recurring.items.map((i: any) => [i.streamId, i.monthlyCents])).toEqual([
      ["s-btc", null],
      ["s-lower", null],
    ]);
    expect(recurring.totalMonthlyCents).toBeNull();
  });

  it("logs a count per currency shape, judged by the first amount that carries a code", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [
          stream("a"),
          stream("b", { average_amount: noCode(5), last_amount: iso(5, "USD") }),
          stream("c", { average_amount: iso(5, "EUR"), last_amount: iso(5, "EUR") }),
          stream("d", { average_amount: iso(5, "usd"), last_amount: iso(5, "usd") }),
          stream("e", { average_amount: unofficial(5, "BTC"), last_amount: unofficial(5, "BTC") }),
          stream("f", { average_amount: noCode(5), last_amount: noCode(5) }),
          stream("g", { average_amount: unofficial(5, "BTC"), last_amount: iso(5, "USD") }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const lines = bankReadLine(console.log);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("streams=7 stream_ccy=usd:2,other_iso:2,unofficial:2,none:1");
    expect(lines[0]).not.toMatch(/acc-1|Netflix|NETFLIX|EUR|BTC|15\.49/);
    // The mapping follows the same rule as the count.
    expect(streamsOf(read).map((s) => s.currency)).toEqual(["USD", "USD", "EUR", "usd", null, "USD", null]);
  });

  it("logs zero counts when recurring was not read", async () => {
    const failed = fakePlaid({ TOKEN_1: { streams: plaidError("INTERNAL_SERVER_ERROR") } });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(failed.plaid));
    const down = fakePlaid({ TOKEN_2: { accounts: plaidError("INSTITUTION_DOWN") } });
    await readBankData(USER, [row(2)], ALL, RANGE, deps(down.plaid));
    const zero = "stream_ccy=usd:0,other_iso:0,unofficial:0,none:0";
    expect(bankReadLine(console.log)).toEqual([expect.stringContaining(`recurring=failed streams=0 ${zero}`)]);
    expect(bankReadLine(console.warn)).toEqual([expect.stringContaining(`recurring=skipped streams=0 ${zero}`)]);
  });
});

describe("connection status", () => {
  /** console.error silenced for one test, starting with no recorded calls. */
  function silenceErrors() {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    spy.mockClear();
    return spy;
  }

  afterEach(() => {
    if (vi.isMockFunction(console.error)) vi.mocked(console.error).mockRestore();
  });

  it("an expired login is reported with its item id, and other banks still count", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { accounts: plaidError("ITEM_LOGIN_REQUIRED") },
      TOKEN_2: { accounts: [account({ account_id: "acc-2" })] },
    });
    const read = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    expect(read.connections).toEqual([
      { itemId: "item-1", institutionName: "Bank 1", status: "login_required" },
      { itemId: "item-2", institutionName: "Bank 2", status: "ok" },
    ]);
    expect(read.accounts.map((a) => a.accountId)).toEqual(["acc-2"]);
    expect(read.engineConnections.map((c) => [c.state, c.recurringRead])).toEqual([
      ["login_required", null],
      ["ok", "ok"],
    ]);
    expect(readCompleteness(read)).toBe("unknown");
    expect(engineRecurringOf(read).source).toBe("unavailable");
  });

  it("INVALID_ACCESS_TOKEN is a login problem too", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { accounts: plaidError("INVALID_ACCESS_TOKEN") } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("login_required");
  });

  it("any other failure is failed, and the bank's partial data is dropped", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { pages: [plaidError("INSTITUTION_DOWN")] },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("failed");
    expect(read.accounts).toEqual([]);
    expect(read.transactions).toEqual([]);
    expect(read.streams).toEqual([]);
    expect(readCompleteness(read)).toBe("unknown");
  });

  it("an error with no Plaid code (a timeout) is failed", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { accounts: new Error("timeout of 10000ms exceeded") } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("failed");
  });

  it("PRODUCT_NOT_READY is syncing, not failed", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { pages: [plaidError("PRODUCT_NOT_READY")] } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("syncing");
    expect(read.engineConnections[0].state).toBe("syncing");
    expect(readCompleteness(read)).toBe("unknown");
  });

  it("decrypt, some rows: that connection is failed with no data, the others are read", async () => {
    silenceErrors();
    const { plaid, calls } = fakePlaid({
      TOKEN_1: { accounts: [account({ account_id: "acc-1" })] },
      TOKEN_3: { accounts: [account({ account_id: "acc-3" })] },
    });
    const bad = { ...row(2), access_token: "garbage" };
    const read = await readBankData(USER, [row(1), bad, row(3)], ALL, RANGE, deps(plaid));

    expect(read.connections).toEqual([
      { itemId: "item-1", institutionName: "Bank 1", status: "ok" },
      { itemId: "item-2", institutionName: "Bank 2", status: "failed" },
      { itemId: "item-3", institutionName: "Bank 3", status: "ok" },
    ]);
    expect(read.engineConnections[1]).toEqual({
      connectionKey: "c1",
      state: "failed",
      lastSuccessfulUpdate: null,
      recurringRead: null,
      transactionsTruncated: false,
      earliestTransactionDate: null,
      invalidTransactions: { duplicate: 0, invalid: 0 },
    });
    expect(read.engineConnections.map((c) => c.connectionKey)).toEqual(["c0", "c1", "c2"]);
    expect(read.accounts.map((a) => a.accountId)).toEqual(["acc-1", "acc-3"]);
    expect(read.accounts.every((a) => a.itemId !== "item-2")).toBe(true);

    // No Plaid call of any kind was made for the row that would not decrypt.
    const tokensSent = [
      ...calls.accounts,
      ...calls.item,
      ...calls.recurring,
      ...calls.transactions.map((c: { req: unknown }) => c.req),
    ].map((req) => (req as { access_token: string }).access_token);
    expect(new Set(tokensSent)).toEqual(new Set(["TOKEN_1", "TOKEN_3"]));

    // One connection not read keeps the figures from looking complete.
    expect(readCompleteness(read)).toBe("unknown");
  });

  it("decrypt, every row: throws before any Plaid call, for one row and for several", async () => {
    silenceErrors();
    const { plaid, calls } = fakePlaid({});
    const bad = (n: number) => ({ ...row(n), access_token: `garbage-${n}` });

    await expect(readBankData(USER, [bad(1)], ALL, RANGE, deps(plaid))).rejects.toThrow(
      "decrypt failed"
    );
    await expect(readBankData(USER, [bad(1), bad(2)], ALL, RANGE, deps(plaid))).rejects.toThrow(
      "decrypt failed"
    );
    expect(calls.accounts).toHaveLength(0);
    expect(calls.transactions).toHaveLength(0);
    expect(calls.recurring).toHaveLength(0);
    expect(calls.item).toHaveLength(0);
  });

  it("decrypt log: the crypto reason only, never the message, stored value, token or item id", async () => {
    const errors = silenceErrors();
    const { plaid } = fakePlaid({});
    const SENTINEL_MESSAGE = "SENTINEL_MESSAGE_decrypt_5be1";
    const SENTINEL_STORED = "SENTINEL_STORED_decrypt_90ac";
    const SENTINEL_PLAIN_MESSAGE = "SENTINEL_PLAIN_decrypt_2f7d";
    const rows: StoredConnectionRow[] = [
      row(1),
      { access_token: SENTINEL_STORED, item_id: "item-crypto", institution_name: "Bank 2" },
      { access_token: "PLAIN_FAIL", item_id: "item-plain", institution_name: "Bank 3" },
    ];
    await readBankData(USER, rows, ALL, RANGE, {
      plaid,
      decrypt: (stored) => {
        if (stored === SENTINEL_STORED) {
          throw new PlaidTokenCryptoError("auth_failed", `${SENTINEL_MESSAGE} ${stored}`);
        }
        if (stored === "PLAIN_FAIL") throw new Error(SENTINEL_PLAIN_MESSAGE);
        return stored.replace("CIPHER_", "TOKEN_");
      },
    });

    const lines = errors.mock.calls.map((c) => c.map(String).join(" "));
    expect(lines).toEqual([
      "[bank-read] idx=1 status=failed cause=decrypt reason=auth_failed",
      "[bank-read] idx=2 status=failed cause=decrypt reason=unknown",
    ]);
    const all = lines.join("\n");
    for (const forbidden of [
      SENTINEL_MESSAGE,
      SENTINEL_STORED,
      SENTINEL_PLAIN_MESSAGE,
      "PLAIN_FAIL",
      "TOKEN_",
      "item-crypto",
      "item-plain",
    ]) {
      expect(all).not.toContain(forbidden);
    }
  });

  it("decrypt log: a Plaid failure's line never reads as a decrypt failure", async () => {
    const errors = silenceErrors();
    vi.mocked(console.warn).mockClear();
    const { plaid } = fakePlaid({ TOKEN_1: { accounts: plaidError("INSTITUTION_DOWN") } });
    const bad = { ...row(2), access_token: "garbage" };
    const read = await readBankData(USER, [row(1), bad], ALL, RANGE, deps(plaid));

    expect(read.connections.map((c) => c.status)).toEqual(["failed", "failed"]);
    const plaidLines = vi
      .mocked(console.warn)
      .mock.calls.map((c) => String(c[0]))
      .filter((l) => l.startsWith("[bank-read] idx=0 "));
    expect(plaidLines).toHaveLength(1);
    expect(plaidLines[0]).toContain("status=failed code=INSTITUTION_DOWN");
    expect(plaidLines[0]).not.toContain("cause=decrypt");
    const decryptLines = errors.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes("cause=decrypt"));
    expect(decryptLines).toEqual(["[bank-read] idx=1 status=failed cause=decrypt reason=unknown"]);
  });

  it("decrypts with the caller's user id unmodified", async () => {
    const { plaid } = fakePlaid({});
    const seen: string[] = [];
    await readBankData("User-ABC ", [row(1)], ALL, RANGE, {
      plaid,
      decrypt: (stored, userId) => {
        seen.push(userId);
        return stored.replace("CIPHER_", "TOKEN_");
      },
    });
    expect(seen).toEqual(["User-ABC "]);
  });
});

/*
 * What the engine now receives beyond balances and transactions.
 *
 * Mutations that turn this block red:
 *   - inflow streams dropped or mixed into the outflow list  -> "inflow streams …"
 *   - a stream's category, account or transaction ids dropped -> "a stream carries …"
 *   - merchant_entity_id dropped                             -> "a transaction carries …"
 *   - an /item/get failure read as an unchanged bank         -> "the Item's last update …"
 *   - a duplicate key built from part of the description     -> "the duplicate key …"
 *   - the duplicate key built from readable text             -> "the duplicate key …"
 *   - the recurring-without-accounts guard removed           -> "refuses recurring without accounts …"
 */
describe("engine input fields", () => {
  const withCategory = {
    personal_finance_category: {
      primary: "ENTERTAINMENT",
      detailed: "ENTERTAINMENT_TV_AND_MOVIES",
      version: PersonalFinanceCategoryVersion.V2,
    },
  };

  it("inflow streams arrive as a separate income list", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [stream("out")],
        inflow: [
          stream("pay", {
            merchant_name: null,
            description: "PAYROLL",
            average_amount: { amount: -2500, iso_currency_code: "USD", unofficial_currency_code: null },
            last_amount: { amount: -2500, iso_currency_code: "USD", unofficial_currency_code: null },
          }),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.streams.map((s) => s.streamId)).toEqual(["out"]);
    expect(read.incomeStreams.map((s) => [s.streamId, s.averageAmountCents])).toEqual([["pay", -250000]]);
    const input = toPackageInput(read, DATES);
    expect(input.recurring.incomeStreams.map((s: any) => s.streamId)).toEqual(["pay"]);
    // Income streams are not charges.
    expect(packageAnswer(read).recurring.items.map((i: any) => i.streamId)).toEqual(["out"]);
  });

  it("a stream carries its category, account and transaction ids", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        streams: [
          stream("s", { ...withCategory, category: ["Service", "Subscription"], transaction_ids: ["t-a", "t-b"] }),
          stream("bare"),
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.streams[0]).toMatchObject({
      accountId: "acc-1",
      pfcPrimary: "ENTERTAINMENT",
      pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
      legacyCategory: ["Service", "Subscription"],
      transactionIds: ["t-a", "t-b"],
    });
    expect(read.streams[1]).toMatchObject({
      pfcPrimary: null,
      pfcDetailed: null,
      legacyCategory: [],
      transactionIds: [],
    });
  });

  it("a transaction carries Plaid's merchant id to the engine, not to the screens", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { pages: [{ transactions: [txn("t1", { merchant_entity_id: "m-1" }), txn("t2")], total: 2 }] },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(toPackageInput(read, DATES).transactions.map((t: any) => t.merchantEntityId)).toEqual(["m-1", null]);
    expect(toDisplayTransaction(read.transactions[0])).not.toHaveProperty("merchantEntityId");
  });

  it("the Item's last update is carried, and its failure fails the connection with no data", async () => {
    const ok = fakePlaid({ TOKEN_1: { item: { lastSuccessfulUpdate: "2026-11-11T03:00:00Z" } } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(ok.plaid));
    expect(ok.calls.item).toEqual([{ access_token: "TOKEN_1" }, { access_token: "TOKEN_1" }]);
    expect(read.engineConnections[0]).toMatchObject({
      state: "ok",
      lastSuccessfulUpdate: "2026-11-11T03:00:00Z",
    });

    for (const item of [plaidError("INTERNAL_SERVER_ERROR"), "throw" as const]) {
      const failing = fakePlaid({ TOKEN_1: { item } });
      const r = await readBankData(USER, [row(1)], ALL, RANGE, deps(failing.plaid));
      expect(r.connections[0].status).toBe("failed");
      expect(r.engineConnections[0]).toMatchObject({ state: "failed", lastSuccessfulUpdate: null });
      expect(r.transactions).toHaveLength(0);
    }
  });

  it("the last update goes only into the summary's connections; a read's own statuses keep three fields", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { item: { lastSuccessfulUpdate: "2026-11-11T03:00:00Z" } },
      TOKEN_2: { item: { lastSuccessfulUpdate: "2026-11-09T03:00:00Z" }, accounts: plaidError("ITEM_LOGIN_REQUIRED") },
    });
    const read = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    // Every other reader of a bank read (the chat, the household's shared
    // accounts) gets these objects: no update time travels with them.
    for (const c of read.connections) {
      expect(Object.keys(c).sort()).toEqual(["institutionName", "itemId", "status"]);
    }
    expect(summaryConnections(read)).toEqual([
      { ...read.connections[0], lastSuccessfulUpdate: "2026-11-11T03:00:00Z" },
      { ...read.connections[1], lastSuccessfulUpdate: null },
    ]);
  });

  it("pairs a status with the engine connection of its own key, and gives null rather than a neighbour's value", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: { item: { lastSuccessfulUpdate: "2026-11-21T03:00:00Z" } },
      TOKEN_2: { item: { lastSuccessfulUpdate: "2026-11-22T03:00:00Z" } },
      TOKEN_3: { item: { lastSuccessfulUpdate: "2026-11-23T03:00:00Z" } },
    });
    const read = await readBankData(USER, [row(1), row(2), row(3)], ALL, RANGE, deps(plaid));
    const updates = (r: typeof read) => summaryConnections(r).map((c) => c.lastSuccessfulUpdate);
    expect(updates(read)).toEqual([
      "2026-11-21T03:00:00Z",
      "2026-11-22T03:00:00Z",
      "2026-11-23T03:00:00Z",
    ]);

    // The engine list in another order: each still finds its own.
    const reordered = { ...read, engineConnections: read.engineConnections.slice().reverse() };
    expect(updates(reordered)).toEqual(updates(read));

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    errors.mockClear();
    // One engine connection missing: nothing is shifted onto another bank.
    const missing = { ...read, engineConnections: read.engineConnections.slice(1) };
    expect(updates(missing)).toEqual([null, null, null]);
    // The same length, but a key that names no status: that bank only is null.
    const rekeyed = {
      ...read,
      engineConnections: read.engineConnections.map((c, i) => (i === 1 ? { ...c, connectionKey: "c9" } : c)),
    };
    expect(updates(rekeyed)).toEqual(["2026-11-21T03:00:00Z", null, "2026-11-23T03:00:00Z"]);
    const lines = errors.mock.calls.map((call) => String(call[0]));
    expect(lines).toEqual([
      "[finance-summary] last_update_unpaired=3 connections=3 engine_connections=2",
      "[finance-summary] last_update_unpaired=1 connections=3 engine_connections=3",
    ]);
    errors.mockRestore();
  });

  it("the Item is not read when accounts are not", async () => {
    const { plaid, calls } = fakePlaid({});
    await readBankData(USER, [row(1)], { accounts: false, transactions: true, recurring: false }, RANGE, deps(plaid));
    expect(calls.item).toHaveLength(0);
  });

  it("records the earliest transaction date received, per connection", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        pages: [{ transactions: [txn("a", { date: "2026-10-02" }), txn("b", { date: "2026-09-15" })], total: 2 }],
      },
      TOKEN_2: { pages: [{ transactions: [], total: 0 }] },
    });
    const read = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    expect(read.engineConnections.map((c) => c.earliestTransactionDate)).toEqual(["2026-09-15", null]);
  });

  it("the duplicate key matches the same account across connections and nothing less", async () => {
    const same = account({ account_id: "a" });
    const { plaid } = fakePlaid({
      TOKEN_1: { accounts: [same, account({ account_id: "nomask", mask: null })] },
      TOKEN_2: { accounts: [{ ...same, account_id: "b" }, account({ account_id: "other", name: "Savings" })] },
    });
    const rows = [row(1), { ...row(2), institution_name: "Bank 1" }];
    const read = await readBankData(USER, rows, ALL, RANGE, deps(plaid));
    const key = (id: string) => read.accounts.find((a) => a.accountId === id)?.duplicateKey;
    expect(key("a")).toMatch(/^[0-9a-f]{64}$/);
    expect(key("b")).toBe(key("a"));
    expect(key("other")).not.toBe(key("a"));
    expect(key("nomask")).toBeNull();
    // A connection without an institution name gives no key at all.
    const unnamed = await readBankData(USER, [{ ...row(1), institution_name: null }], ALL, RANGE, deps(plaid));
    expect(unnamed.accounts.every((a) => a.duplicateKey === null)).toBe(true);
    // Opaque: no part of the description is readable in it.
    expect(key("a")).not.toMatch(/Bank|Checking|checking|0000|depository/);
    expect(read.accounts.map((a) => a.connectionKey)).toEqual(["c0", "c0", "c1", "c1"]);
  });

  // Red if: the subtype is left out of the key, or a missing subtype still
  // gives one.
  it("the duplicate key includes the account subtype", async () => {
    const same = account({ account_id: "a" });
    const { plaid } = fakePlaid({
      TOKEN_1: { accounts: [same, account({ account_id: "nosub", subtype: null })] },
      TOKEN_2: { accounts: [{ ...same, account_id: "savings", subtype: AccountSubtype.Savings }] },
    });
    const rows = [row(1), { ...row(2), institution_name: "Bank 1" }];
    const read = await readBankData(USER, rows, ALL, RANGE, deps(plaid));
    const key = (id: string) => read.accounts.find((a) => a.accountId === id)?.duplicateKey;
    expect(key("a")).toMatch(/^[0-9a-f]{64}$/);
    expect(key("savings")).toMatch(/^[0-9a-f]{64}$/);
    expect(key("savings")).not.toBe(key("a"));
    expect(key("nosub")).toBeNull();
  });

  // Red if: the version tag or the order of the hashed parts changes.
  it("the duplicate key is the hash of the versioned description", async () => {
    const { plaid } = fakePlaid({ TOKEN_1: { accounts: [account()] } });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const expected = createHash("sha256")
      .update(JSON.stringify(["v2", "Bank 1", "depository", "checking", "0000", "Checking"]))
      .digest("hex");
    expect(read.accounts[0].duplicateKey).toBe(expected);
  });

  // Red if: the kept copy of an account reached through two connections
  // depends on which connection was read first.
  it("keeps the same copy of a duplicated account whatever order the connections are read in", async () => {
    const { plaid } = fakePlaid({
      // The account ids sort the other way, so only the connections' last
      // updates can decide.
      TOKEN_1: {
        accounts: [account({ account_id: "z-fresh" })],
        item: { lastSuccessfulUpdate: "2026-11-11T03:00:00Z" },
      },
      TOKEN_2: {
        accounts: [account({ account_id: "a-stale" })],
        item: { lastSuccessfulUpdate: "2026-11-09T03:00:00Z" },
      },
    });
    const one = row(1);
    const two = { ...row(2), institution_name: "Bank 1" };
    const keptAfter = async (rows: StoredConnectionRow[]) => {
      const read = await readBankData(USER, rows, ALL, RANGE, deps(plaid));
      // The accounts the engine keeps: those it did not leave out as copies.
      const dropped = collapsedAccountIds(packageAnswer(read)) as Set<string>;
      return read.accounts.map((a) => a.accountId).filter((id) => !dropped.has(id));
    };
    expect(await keptAfter([one, two])).toEqual(["z-fresh"]);
    expect(await keptAfter([two, one])).toEqual(["z-fresh"]);
  });

  it("refuses recurring without accounts before decrypting or calling Plaid", async () => {
    const { plaid, calls } = fakePlaid({});
    let decrypted = 0;
    await expect(
      readBankData(USER, [row(1)], { accounts: false, transactions: true, recurring: true }, RANGE, {
        plaid,
        decrypt: (stored) => {
          decrypted += 1;
          return stored;
        },
      })
    ).rejects.toThrow(/recurring needs accounts/);
    expect(decrypted).toBe(0);
    expect(calls.accounts.length + calls.transactions.length + calls.recurring.length + calls.item.length).toBe(0);
  });

  // Red if: the card-payment axis is dropped, or counts a stream under the
  // wrong account type.
  it("logs card-payment streams by the type of the account they name", async () => {
    vi.mocked(console.log).mockClear();
    const cardPayment = {
      personal_finance_category: {
        primary: "LOAN_PAYMENTS",
        detailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
        version: PersonalFinanceCategoryVersion.V2,
      },
    };
    const { plaid } = fakePlaid({
      TOKEN_1: {
        accounts: [
          account(),
          account({ account_id: "acc-card", type: AccountType.Credit, subtype: AccountSubtype.CreditCard }),
          account({ account_id: "acc-loan", type: AccountType.Loan, subtype: AccountSubtype.Student }),
        ],
        streams: [
          stream("from-cash", cardPayment),
          stream("legacy-from-cash", { category: ["Payment", "Credit Card"] }),
          stream("on-card", { ...cardPayment, account_id: "acc-card" }),
          stream("on-loan", { ...cardPayment, account_id: "acc-loan" }),
          stream("nowhere", { ...cardPayment, account_id: "acc-gone" }),
          stream("ordinary"),
        ],
        inflow: [stream("into-card", { ...cardPayment, account_id: "acc-card" })],
      },
    });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const line = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith("[bank-read]"))[0];
    expect(line).toContain("card_pay_out=depository:2,credit:1,other:1,none:1");
    expect(line).toContain("card_pay_in=depository:0,credit:1,other:0,none:0");
    expect(line).not.toMatch(/acc-|15\.49|Netflix/);
  });

  it("logs the new read axes as counts, never values", async () => {
    vi.mocked(console.log).mockClear();
    const { plaid } = fakePlaid({
      TOKEN_1: {
        item: { lastSuccessfulUpdate: "2026-11-11T03:00:00Z" },
        streams: [stream("a", withCategory), stream("b")],
        inflow: [stream("pay", withCategory)],
        pages: [{ transactions: [txn("t", { date: "2026-08-20" })], total: 1 }],
      },
    });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const line = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith("[bank-read]"))[0];
    // From the earliest transaction to the window's end, both ends counted.
    expect(line).toContain("item=ok last_update=present inflow_streams=1 stream_pfc=2 history_days=84");
    expect(line).not.toMatch(/2026-|ENTERTAINMENT|Netflix|TOKEN|item-1|acc-1/);
  });

  // Red if: one end of the range is not counted, or the length is counted
  // from the window's start instead of from the earliest transaction.
  it("logs history_days as the days from the earliest transaction to today, inclusive", async () => {
    const bankReadLine = () =>
      (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.startsWith("[bank-read]"))[0];

    vi.mocked(console.log).mockClear();
    const today = fakePlaid({
      TOKEN_1: { pages: [{ transactions: [txn("t", { date: RANGE.end })], total: 1 }] },
    });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(today.plaid));
    expect(bankReadLine()).toMatch(/ history_days=1 /);

    vi.mocked(console.log).mockClear();
    const none = fakePlaid({ TOKEN_1: { pages: [{ transactions: [], total: 0 }] } });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(none.plaid));
    expect(bankReadLine()).toMatch(/ history_days=none /);
  });
});

// Red if: the screen's list is built from the whole read window, or keeps a
// field only the engine reads.
describe("displayTransactions", () => {
  it("keeps only the transactions dated inside the window, inclusive, in read order", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: {
        pages: [
          {
            transactions: [
              txn("today", { date: "2026-11-11" }),
              txn("first-day", { date: "2026-08-14" }),
              txn("day-before", { date: "2026-08-13" }),
              txn("last-year", { date: "2025-11-20", merchant_entity_id: "m-1" }),
              txn("bad", { date: "11/01/2026" }),
            ],
            total: 5,
          },
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, { start: "2025-10-11", end: "2026-11-11" }, deps(plaid));
    const list = displayTransactions(read, { start: "2026-08-14", end: "2026-11-11" });
    expect(list.map((t) => t.transactionId)).toEqual(["today", "first-day"]);
    expect(list.every((t) => !("merchantEntityId" in t))).toBe(true);
  });
});

describe("engine input", () => {
  it("carries no bank name, item id or account name into the engine, and the account's last digits", async () => {
    const { plaid } = fakePlaid({});
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const input = toPackageInput(read, DATES);
    const text = JSON.stringify(input);
    expect(text).not.toContain("Bank 1");
    expect(text).not.toContain("item-1");
    expect(text).not.toContain("Checking");
    expect(input.accounts[0].mask).toBe("0000");
    expect(input.period).toEqual(RANGE);
    expect(input.readWindow).toEqual(RANGE);
    expect(input.connections).toEqual(read.engineConnections);
    expect(input.currency).toBe("USD");
  });
});

describe("transaction filter", () => {
  /** An element as Plaid might send it when it breaks the SDK's own types. */
  function raw(value: unknown): Transaction {
    return value as Transaction;
  }

  function onePage(transactions: Transaction[]): Script {
    return { pages: [{ transactions, total: transactions.length }] };
  }

  /** The same fake, with one token's transaction pages answered after a delay. */
  function slowTransactions(plaid: PlaidReadCalls, token: string, ms: number): PlaidReadCalls {
    return {
      ...plaid,
      transactionsGet: (req, options) =>
        req.access_token === token
          ? new Promise((resolve, reject) =>
              setTimeout(() => plaid.transactionsGet(req, options).then(resolve, reject), ms)
            )
          : plaid.transactionsGet(req, options),
    };
  }

  function filterLines(): string[] {
    return (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith("[bank-filter]"));
  }

  const withoutId: Partial<Transaction> = { ...txn("x") };
  delete withoutId.transaction_id;
  const CASES: Array<[string, unknown]> = [
    ["null element", null],
    ["undefined element", undefined],
    ["number element", 5],
    ["string element", "x"],
    ["missing transaction_id", withoutId],
    ["empty transaction_id", txn("")],
    ["numeric transaction_id", { ...txn("x"), transaction_id: 7 }],
    ["empty account_id", txn("x", { account_id: "" })],
    ["null account_id", { ...txn("x"), account_id: null }],
    ["numeric account_id", { ...txn("x"), account_id: 7 }],
    ["null amount", { ...txn("x"), amount: null }],
    ["missing amount", { ...txn("x"), amount: undefined }],
    ["numeric-string amount", { ...txn("x"), amount: "12.34" }],
    ["NaN amount", txn("x", { amount: Number.NaN })],
    ["Infinity amount", txn("x", { amount: Number.POSITIVE_INFINITY })],
    ["amount beyond safe cents", txn("x", { amount: 1e17 })],
    ["slash date", txn("x", { date: "11/01/2026" })],
    ["impossible date", txn("x", { date: "2026-02-30" })],
    ["null date", { ...txn("x"), date: null }],
    ["null pending", { ...txn("x"), pending: null }],
    ["string pending", { ...txn("x"), pending: "false" }],
    ["numeric pending", { ...txn("x"), pending: 0 }],
  ];

  it.each(CASES)("%s is counted invalid and left out; its neighbour is kept", async (_label, bad) => {
    expect(isUsableTransaction(bad)).toBe(false);
    const { plaid } = fakePlaid({ TOKEN_1: onePage([raw(bad), txn("ok")]) });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("ok");
    expect(read.transactions.map((t) => t.transactionId)).toEqual(["ok"]);
    expect(read.engineConnections[0].invalidTransactions).toEqual({ duplicate: 0, invalid: 1 });
  });

  it("a well-formed transaction is usable", () => {
    expect(isUsableTransaction(txn("x"))).toBe(true);
    expect(isUsableTransaction(txn("x", { amount: -0.01, pending: true }))).toBe(true);
  });

  it("an element that is not an object does not fail its connection", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([raw(null), txn("a"), raw(undefined)]),
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.connections[0].status).toBe("ok");
    expect(read.engineConnections[0].state).toBe("ok");
    expect(read.accounts.map((a) => a.accountId)).toEqual(["acc-1"]);
    expect(read.transactions.map((t) => t.transactionId)).toEqual(["a"]);
    expect(read.engineConnections[0].invalidTransactions).toEqual({ duplicate: 0, invalid: 2 });
  });

  it("a null amount is invalid, never 0 cents", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([raw({ ...txn("nil"), amount: null, date: "2026-08-20" }), txn("a")]),
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.transactions.some((t) => t.transactionId === "nil")).toBe(false);
    expect(read.transactions.some((t) => t.amountCents === 0)).toBe(false);
    expect(read.engineConnections[0].invalidTransactions).toEqual({ duplicate: 0, invalid: 1 });
    // Its date is not the connection's earliest either.
    expect(read.engineConnections[0].earliestTransactionDate).toBe("2026-11-01");
  });

  it("a repeated transaction keeps the first copy, on one page and across pages", async () => {
    const samePage = fakePlaid({
      TOKEN_1: onePage([txn("d", { amount: 1 }), txn("d", { amount: 2 }), txn("e")]),
    });
    const a = await readBankData(USER, [row(1)], ALL, RANGE, deps(samePage.plaid));
    expect(a.transactions.map((t) => [t.transactionId, t.amountCents])).toEqual([
      ["d", 100],
      ["e", 1234],
    ]);
    expect(a.engineConnections[0].invalidTransactions).toEqual({ duplicate: 1, invalid: 0 });

    const twoPages = fakePlaid({
      TOKEN_1: {
        pages: [
          { transactions: [txn("d", { amount: 1 })], total: 2 },
          { transactions: [txn("d", { amount: 2 })], total: 2 },
        ],
      },
    });
    const b = await readBankData(USER, [row(1)], ALL, RANGE, deps(twoPages.plaid));
    expect(b.transactions.map((t) => t.amountCents)).toEqual([100]);
    expect(b.engineConnections[0].invalidTransactions).toEqual({ duplicate: 1, invalid: 0 });
  });

  it("a repeat on a later connection is counted there, whichever bank answers first", async () => {
    for (const slow of ["TOKEN_1", "TOKEN_2"]) {
      const { plaid } = fakePlaid({
        TOKEN_1: onePage([txn("d", { amount: 1 })]),
        TOKEN_2: onePage([txn("d", { amount: 2 }), txn("f")]),
      });
      const read = await readBankData(
        USER,
        [row(1), row(2)],
        ALL,
        RANGE,
        deps(slowTransactions(plaid, slow, 20))
      );
      expect(read.transactions.map((t) => [t.transactionId, t.amountCents])).toEqual([
        ["d", 100],
        ["f", 1234],
      ]);
      expect(read.engineConnections.map((c) => c.invalidTransactions)).toEqual([
        { duplicate: 0, invalid: 0 },
        { duplicate: 1, invalid: 0 },
      ]);
    }
  });

  it("the same id on another account keeps the first and counts the later one invalid", async () => {
    const oneConnection = fakePlaid({
      TOKEN_1: onePage([txn("d", { account_id: "acc-1" }), txn("d", { account_id: "acc-2" })]),
    });
    const a = await readBankData(USER, [row(1)], ALL, RANGE, deps(oneConnection.plaid));
    expect(a.transactions.map((t) => [t.transactionId, t.accountId])).toEqual([["d", "acc-1"]]);
    expect(a.engineConnections[0].invalidTransactions).toEqual({ duplicate: 0, invalid: 1 });

    const twoConnections = fakePlaid({
      TOKEN_1: onePage([txn("d", { account_id: "acc-1" })]),
      TOKEN_2: onePage([txn("d", { account_id: "acc-2" })]),
    });
    const b = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(twoConnections.plaid));
    expect(b.transactions.map((t) => [t.transactionId, t.accountId])).toEqual([["d", "acc-1"]]);
    expect(b.engineConnections.map((c) => c.invalidTransactions)).toEqual([
      { duplicate: 0, invalid: 0 },
      { duplicate: 0, invalid: 1 },
    ]);
    const list = displayTransactions(b, RANGE);
    expect(list.filter((t) => t.transactionId === "d")).toHaveLength(1);
  });

  it("counts belong to their own connection, and a connection not read counts none", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([raw(null), txn("a"), txn("a")]),
      TOKEN_2: onePage([txn("b"), raw({ ...txn("c"), pending: null }), raw({ ...txn("e"), amount: "1" })]),
      TOKEN_3: {
        pages: [
          { transactions: [raw(null), txn("g")], total: 4 },
          plaidError("INTERNAL_SERVER_ERROR"),
        ],
      },
    });
    const read = await readBankData(USER, [row(1), row(2), row(3)], ALL, RANGE, deps(plaid));
    expect(read.connections.map((c) => c.status)).toEqual(["ok", "ok", "failed"]);
    expect(read.engineConnections.map((c) => c.invalidTransactions)).toEqual([
      { duplicate: 1, invalid: 1 },
      { duplicate: 0, invalid: 2 },
      { duplicate: 0, invalid: 0 },
    ]);
  });

  it("the earliest date is taken from the transactions kept", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([
        txn("d", { date: "2026-09-10" }),
        txn("d", { date: "2026-08-20" }),
        raw({ ...txn("p"), date: "2026-08-15", pending: null }),
      ]),
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(read.engineConnections[0].earliestTransactionDate).toBe("2026-09-10");
  });

  it("pages by every element Plaid sent, kept or not", async () => {
    const { plaid, calls } = fakePlaid({
      TOKEN_1: {
        pages: [
          { transactions: [raw(null), txn("a"), txn("a")], total: 3 },
          { transactions: [txn("late")], total: 3 },
        ],
      },
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    expect(calls.transactions).toHaveLength(1);
    expect(read.engineConnections[0].transactionsTruncated).toBe(false);
    expect(read.transactions.map((t) => t.transactionId)).toEqual(["a"]);
  });

  it("logs counts per connection only, and nothing when none were left out", async () => {
    vi.mocked(console.log).mockClear();
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([txn("clean")]),
      TOKEN_2: onePage([raw({ ...txn("secret-id"), amount: null }), txn("dup"), txn("dup")]),
    });
    await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    expect(filterLines()).toEqual(["[bank-filter] idx=1 invalid=1 duplicate=1"]);

    vi.mocked(console.log).mockClear();
    const clean = fakePlaid({ TOKEN_1: onePage([txn("a"), txn("b")]) });
    await readBankData(USER, [row(1)], ALL, RANGE, deps(clean.plaid));
    expect(filterLines()).toEqual([]);
  });

  it("the screens' list leaves out what the engine is not given, with unique row keys", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([
        txn("a"),
        txn("a"),
        raw({ ...txn("nil"), amount: null }),
        raw({ ...txn("str"), amount: "12.34" }),
        raw(null),
        txn("b"),
      ]),
      TOKEN_2: onePage([txn("b"), txn("c")]),
    });
    const read = await readBankData(USER, [row(1), row(2)], ALL, RANGE, deps(plaid));
    const list = displayTransactions(read, RANGE);
    expect(list.map((t) => t.transactionId)).toEqual(["a", "b", "c"]);
    const keys = list.map((t) => t.accountId + ":" + t.transactionId);
    expect(new Set(keys).size).toBe(keys.length);
    expect(list.map((t) => t.transactionId)).toEqual(
      toPackageInput(read, DATES).transactions.map((t: any) => t.transactionId)
    );
  });

  it("the engine's invalid count is what the adapter left out, and its figures use the rest", async () => {
    const { plaid } = fakePlaid({
      TOKEN_1: onePage([
        txn("a"),
        txn("a"),
        raw({ ...txn("str"), amount: "12.34" }),
        raw(null),
        txn("b", { amount: 5 }),
      ]),
    });
    const read = await readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
    const summary = packageAnswer(read);
    expect(summary.cashFlow.excluded.invalid.count).toBe(3);

    const clean = fakePlaid({ TOKEN_1: onePage([txn("a"), txn("b", { amount: 5 })]) });
    const cleanRead = await readBankData(USER, [row(1)], ALL, RANGE, deps(clean.plaid));
    const cleanSummary = packageAnswer(cleanRead);
    expect(summary.cashFlow.spendingNetCents).toBe(cleanSummary.cashFlow.spendingNetCents);
    expect(summary.cashFlow.spendingNetCents).toBe(1234 + 500);
    expect(cleanSummary.cashFlow.excluded.invalid.count).toBe(0);
  });
});

// ---- read options ---------------------------------------------------------------
//
// The summary route calls readBankData with no options. These hold that its
// reads are then made in full: the Item read before and after the data,
// request options of exactly { timeout } on every call, and no origin on any
// log line. Each option is then shown to do what it says, on its own and
// together.

type RecordedCall = { method: string; token: string; options: unknown };

/** Wraps a fake so every call's method, token and request options are kept. */
function recordingPlaid(inner: PlaidReadCalls) {
  const recorded: RecordedCall[] = [];
  const plaid: PlaidReadCalls = {
    itemGet(req, options) {
      recorded.push({ method: "itemGet", token: req.access_token, options });
      return inner.itemGet(req, options);
    },
    accountsGet(req, options) {
      recorded.push({ method: "accountsGet", token: req.access_token, options });
      return inner.accountsGet(req, options);
    },
    transactionsGet(req, options) {
      recorded.push({ method: "transactionsGet", token: req.access_token, options });
      return inner.transactionsGet(req, options);
    },
    transactionsRecurringGet(req, options) {
      recorded.push({ method: "transactionsRecurringGet", token: req.access_token, options });
      return inner.transactionsRecurringGet(req, options);
    },
  };
  return { plaid, recorded };
}

/** Every line the read wrote to console.log, warn and error, in that order. */
function bankLogLines(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "warn", "error"] as const) {
    const spy = console[method] as unknown as { mock: { calls: unknown[][] } };
    for (const call of spy.mock.calls) lines.push(call.map(String).join(" "));
  }
  return lines.filter((l) => l.startsWith("[bank-"));
}

// Row 1 reads, row 2 needs a new login, row 3 does not decrypt.
const OPTION_ROWS: StoredConnectionRow[] = [row(1), row(2), { ...row(3), access_token: "BROKEN" }];
const OPTION_SCRIPTS: Record<string, Script> = {
  TOKEN_2: { accounts: plaidError("ITEM_LOGIN_REQUIRED") },
};

describe("read options", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("without options: the Item is read, every call takes exactly { timeout }, no line names an origin", async () => {
    const { plaid, recorded } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);

    await readBankData(USER, OPTION_ROWS, ALL, RANGE, deps(plaid));

    expect(recorded.filter((c) => c.method === "itemGet").map((c) => c.token).sort()).toEqual([
      "TOKEN_1",
      "TOKEN_1",
      "TOKEN_2",
    ]);
    expect(recorded.length).toBeGreaterThan(2);
    for (const call of recorded) {
      expect(call.options).toStrictEqual({ timeout: 10_000 });
    }
    const lines = bankLogLines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain("origin=");
  });

  it("an empty options object reads exactly as no options", async () => {
    const without = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);
    await readBankData(USER, OPTION_ROWS, ALL, RANGE, deps(without.plaid));
    const withoutLines = bankLogLines();
    vi.restoreAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    const empty = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);
    await readBankData(USER, OPTION_ROWS, ALL, RANGE, deps(empty.plaid), {});

    expect(empty.recorded).toStrictEqual(without.recorded);
    expect(bankLogLines()).toEqual(withoutLines);
  });

  it("itemStatus false: no Item read, and nothing else changes", async () => {
    const { plaid, recorded } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);

    const read = await readBankData(
      USER,
      OPTION_ROWS,
      { accounts: true, transactions: false, recurring: false },
      RANGE,
      deps(plaid),
      { itemStatus: false }
    );

    expect(recorded.map((c) => c.method)).toEqual(["accountsGet", "accountsGet"]);
    for (const call of recorded) expect(call.options).toStrictEqual({ timeout: 10_000 });
    expect(read.connections.map((c) => c.status)).toEqual(["ok", "login_required", "failed"]);
    expect(read.engineConnections.map((c) => c.lastSuccessfulUpdate)).toEqual([null, null, null]);
    for (const line of bankLogLines()) expect(line).not.toContain("origin=");
  });

  it("signal: every call takes it next to the timeout", async () => {
    const { plaid, recorded } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);
    const { signal } = new AbortController();

    await readBankData(USER, OPTION_ROWS, ALL, RANGE, deps(plaid), { signal });

    expect(new Set(recorded.map((c) => c.method))).toEqual(
      new Set(["itemGet", "accountsGet", "transactionsGet", "transactionsRecurringGet"])
    );
    for (const call of recorded) {
      expect(call.options).toStrictEqual({ timeout: 10_000, signal });
    }
  });

  it("logOrigin: every log line of the read ends with the origin, the decrypt line included", async () => {
    const { plaid } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);

    await readBankData(USER, OPTION_ROWS, ALL, RANGE, deps(plaid), { logOrigin: "chat" });

    const lines = bankLogLines();
    expect(lines.some((l) => l.startsWith("[bank-read] idx=0 status=ok"))).toBe(true);
    expect(lines.some((l) => l.startsWith("[bank-read] idx=1 status=login_required"))).toBe(true);
    expect(lines.some((l) => l.startsWith("[bank-read] idx=2 status=failed cause=decrypt"))).toBe(true);
    expect(lines.some((l) => l.startsWith("[bank-contract]"))).toBe(true);
    for (const line of lines) expect(line.endsWith(" origin=chat")).toBe(true);
  });

  it("the three together, accounts only: one accounts call per readable row, with the signal", async () => {
    const { plaid, recorded } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);
    const { signal } = new AbortController();

    const read = await readBankData(
      USER,
      OPTION_ROWS,
      { accounts: true, transactions: false, recurring: false },
      RANGE,
      deps(plaid),
      { itemStatus: false, signal, logOrigin: "chat" }
    );

    expect(recorded).toStrictEqual([
      { method: "accountsGet", token: "TOKEN_1", options: { timeout: 10_000, signal } },
      { method: "accountsGet", token: "TOKEN_2", options: { timeout: 10_000, signal } },
    ]);
    expect(read.connections.map((c) => c.status)).toEqual(["ok", "login_required", "failed"]);
    for (const line of bankLogLines()) expect(line.endsWith(" origin=chat")).toBe(true);
  });
});

describe("an accounts-only read and its window", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The chat reads accounts only and passes a one-day window ending today in
  // UTC. Red if a later change lets the window reach the answer or the log of
  // such a read: the chat would then need the user's own calendar date.
  it("gives the same answer and the same log lines whatever the window", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const want = { accounts: true, transactions: false, recurring: false };
    const runWith = async (range: { start: string; end: string }) => {
      vi.mocked(console.log).mockClear();
      vi.mocked(console.warn).mockClear();
      vi.mocked(console.error).mockClear();
      const { plaid, recorded } = recordingPlaid(fakePlaid(OPTION_SCRIPTS).plaid);
      const read = await readBankData(USER, OPTION_ROWS, want, range, deps(plaid), {
        itemStatus: false,
        logOrigin: "chat",
      });
      // fetchedAt is the clock at the read, not the window.
      const accounts = read.accounts.map((a) => ({ ...a, fetchedAt: "" }));
      return { read: { ...read, accounts }, recorded, lines: bankLogLines() };
    };

    const a = await runWith({ start: "2026-11-11", end: "2026-11-11" });
    const b = await runWith({ start: "2025-01-01", end: "2025-12-31" });

    expect(b).toStrictEqual(a);
    expect(a.lines.some((l) => l.includes("history_days=none"))).toBe(true);
  });
});

// Red if: a character outside [a-z0-9_] reaches the line, the code is not cut
// to 64 characters, an empty or non-string reason is written as anything but
// "other", or a branch is reordered or dropped.
describe("the safe-to-spend hidden log line", () => {
  const PREFIX = "[finance-engine] safe_to_spend=hidden reason=";
  const unavailable = (reason: unknown) => ({ status: "unavailable", reason });
  const computed = { status: "computed", reason: null };

  it("an engine reason is written as given when it is already a plain code", () => {
    expect(safeToSpendHiddenLogLine(unavailable("stale_balance"), true, false)).toBe(
      `${PREFIX}stale_balance`
    );
    expect(safeToSpendHiddenLogLine(unavailable("no_income_cycle"), true, false)).toBe(
      `${PREFIX}no_income_cycle`
    );
  });

  it("only [a-z0-9_] reaches the line, so the reason cannot break or forge a line", () => {
    expect(safeToSpendHiddenLogLine(unavailable("a\nb [x] reason=1"), true, false)).toBe(
      `${PREFIX}abxreason1`
    );
    expect(safeToSpendHiddenLogLine(unavailable("Stale_Balance\r\n"), true, false)).toBe(
      `${PREFIX}tale_alance`
    );
  });

  it("the code is cut to 64 characters", () => {
    expect(safeToSpendHiddenLogLine(unavailable("x".repeat(65)), true, false)).toBe(
      `${PREFIX}${"x".repeat(64)}`
    );
    expect(safeToSpendHiddenLogLine(unavailable("x".repeat(64)), true, false)).toBe(
      `${PREFIX}${"x".repeat(64)}`
    );
  });

  it("a reason that is empty after cleaning, or not a string, is other", () => {
    for (const reason of ["", "!!!", "ABC", null, 42, undefined, {}]) {
      expect(safeToSpendHiddenLogLine(unavailable(reason), true, false), String(reason)).toBe(
        `${PREFIX}other`
      );
    }
  });

  it("the engine's own reason comes first, then the engine's coverage, then the app's decision", () => {
    expect(safeToSpendHiddenLogLine(unavailable("recurring_empty_unknown"), false, true)).toBe(
      `${PREFIX}recurring_empty_unknown`
    );
    expect(safeToSpendHiddenLogLine(computed, false, true)).toBe(`${PREFIX}engine_not_showable`);
    expect(safeToSpendHiddenLogLine(computed, false, false)).toBe(`${PREFIX}engine_not_showable`);
    expect(safeToSpendHiddenLogLine(computed, true, true)).toBe(`${PREFIX}app_recurring_all_empty`);
  });

  it("a computed figure the engine and the app both let through writes no line", () => {
    expect(safeToSpendHiddenLogLine(computed, true, false)).toBeNull();
  });
});

// Red if: the offset is changed without moving the clock time (or the clock
// time without the offset), the offset is taken for today instead of for the
// instant itself, the fraction is dropped or rounded, or a result the engine
// would refuse is returned instead of null.
describe("an instant written in the user's time zone", () => {
  const cases: Array<[string, string, string, string]> = [
    ["a Z instant, standard time", "2026-11-11T03:00:00Z", "America/Los_Angeles", "2026-11-10T19:00:00-08:00"],
    ["the same instant written with another offset", "2026-11-10T22:00:00-05:00", "America/Los_Angeles", "2026-11-10T19:00:00-08:00"],
    ["daylight saving time", "2026-07-01T03:00:00Z", "America/Los_Angeles", "2026-06-30T20:00:00-07:00"],
    ["before the clocks go back, on that day", "2026-11-01T08:30:00Z", "America/Los_Angeles", "2026-11-01T01:30:00-07:00"],
    ["after the clocks go back, on that day", "2026-11-01T09:30:00Z", "America/Los_Angeles", "2026-11-01T01:30:00-08:00"],
    ["a half-hour offset", "2026-11-11T03:00:00Z", "Asia/Kolkata", "2026-11-11T08:30:00+05:30"],
    ["a fourteen-hour offset", "2026-11-11T12:00:00Z", "Pacific/Kiritimati", "2026-11-12T02:00:00+14:00"],
    ["a fraction kept as written", "2026-11-11T03:00:00.123456Z", "America/Los_Angeles", "2026-11-10T19:00:00.123456-08:00"],
    ["UTC itself", "2026-11-11T03:00:00-08:00", "UTC", "2026-11-11T11:00:00+00:00"],
  ];

  it.each(cases)("%s", (_label, value, zone, expected) => {
    const written = instantInZone(value, zone);
    expect(written).toBe(expected);
    expect(isEngineInstant(written)).toBe(true);
    expect(Date.parse(written as string)).toBe(Date.parse(value));
  });

  it("a value the engine would refuse, before or after, is null", () => {
    expect(instantInZone("2026-11-11T03:00Z", "America/Los_Angeles")).toBeNull();
    expect(instantInZone("", "America/Los_Angeles")).toBeNull();
    // The local date would fall after the last date the engine accepts.
    expect(instantInZone("9998-12-31T23:00:00Z", "Pacific/Kiritimati")).toBeNull();
  });
});

// Red if: the instants are rewritten when today was taken in UTC (a zone
// string given beside it included), are not rewritten when it was taken in
// the user's zone, or a value that cannot be rewritten reaches the engine
// instead of null.
describe("the instants the engine is given", () => {
  function readWithInstants(balanceAsOf: string | null, lastSuccessfulUpdate: string | null) {
    return {
      connections: [{ itemId: "item-1", institutionName: "Bank", status: "ok" }],
      engineConnections: [
        {
          connectionKey: "c0",
          state: "ok",
          lastSuccessfulUpdate,
          recurringRead: "empty",
          transactionsTruncated: false,
          earliestTransactionDate: null,
        },
      ],
      accounts: [
        {
          accountId: "chk",
          type: "depository",
          subtype: "checking",
          currentCents: 100000,
          availableCents: 90000,
          limitCents: null,
          currency: "USD",
          balanceAsOf,
          fetchedAt: "2026-11-11T12:00:00.000Z",
          duplicateKey: null,
          connectionKey: "c0",
        },
      ],
      transactions: [],
      streams: [],
      incomeStreams: [],
    } as unknown as Awaited<ReturnType<typeof readBankData>>;
  }

  const AS_OF = "2026-11-11T03:00:00Z";
  const LAST = "2026-11-10T22:00:00-05:00";

  it("with today taken in UTC, the instants are given as the bank sent them", () => {
    const input = toPackageInput(readWithInstants(AS_OF, LAST), DATES);
    expect(input.accounts[0].balanceAsOf).toBe(AS_OF);
    expect(input.connections[0].lastSuccessfulUpdate).toBe(LAST);
  });

  it("with today taken in UTC, a zone string beside it does not rewrite the instants", () => {
    // TodayBasis pairs "utc" with a null zone; the cast builds the pairing the
    // guard must still refuse to act on.
    const utcWithZone = {
      ...DATES,
      dateBasis: "utc",
      timeZone: "America/Los_Angeles",
    } as unknown as EngineInputDates;
    const input = toPackageInput(readWithInstants(AS_OF, LAST), utcWithZone);
    expect(input.accounts[0].balanceAsOf).toBe(AS_OF);
    expect(input.connections[0].lastSuccessfulUpdate).toBe(LAST);
  });

  it("with today taken in the user's zone, the instants are written in that zone", () => {
    const zoned: EngineInputDates = {
      ...DATES,
      today: "2026-11-10",
      dateBasis: "user_time_zone",
      timeZone: "America/Los_Angeles",
    };
    const read = readWithInstants(AS_OF, LAST);
    const input = toPackageInput(read, zoned);
    expect(input.accounts[0].balanceAsOf).toBe("2026-11-10T19:00:00-08:00");
    expect(input.connections[0].lastSuccessfulUpdate).toBe("2026-11-10T19:00:00-08:00");
    // The read itself is not changed.
    expect(read.accounts[0].balanceAsOf).toBe(AS_OF);
    expect(read.engineConnections[0].lastSuccessfulUpdate).toBe(LAST);
  });

  it("a value that cannot be written in the zone is given as null, and counted in one line", () => {
    vi.mocked(console.warn).mockClear();
    const zoned: EngineInputDates = {
      ...DATES,
      dateBasis: "user_time_zone",
      timeZone: "Pacific/Kiritimati",
    };
    const input = toPackageInput(readWithInstants("9998-12-31T23:00:00Z", null), zoned);
    expect(input.accounts[0].balanceAsOf).toBeNull();
    expect(input.connections[0].lastSuccessfulUpdate).toBeNull();
    expect(vi.mocked(console.warn).mock.calls).toEqual([["[finance-engine] instant_rewrite_nulled=1"]]);
  });
});

/*
 * A transaction's payment channel, given to the deposit account evaluator.
 *
 * Mutations that turn this block red:
 *   - a value outside the evaluator's list passed on, or a casing
 *     folded                                                  -> "maps each …"
 *   - Plaid's null or a missing value given as a channel      -> "maps each …"
 *   - the key added to an input built without the option, or
 *     with the option set to false                            -> "without the option …"
 *   - the key sent to the screens                             -> "without the option …"
 *   - a console.log/warn/error/info line, written while the
 *     transactions are read or the input is built, whose
 *     text names "channel" or carries the value "in store"
 *     or "online" in a string                                 -> "maps each …"
 *     Each argument is read through String(), so a
 *     transaction or other object passed as an argument
 *     reads "[object Object]" and is not seen; "other" is
 *     not looked for, being a common word.
 *
 * The last test guards the evaluator's side, not the mapping: it turns red
 * when the installed evaluator throws on an input whose transactions carry
 * every value the mapping can give, or rejects the test's product for it.
 * The evaluator does not refuse a value outside its list either (tried by
 * running it, not read from its source), so that test cannot show a wrong
 * value being refused. A change to the mapping turns it red only through its
 * first check, that the input carries exactly the listed values and null;
 * the mapping itself is held by "maps each …".
 */
describe("payment channel", () => {
  const CASES: Array<[string, unknown, string | null]> = [
    ["online", TransactionPaymentChannelEnum.Online, "online"],
    ["in store", TransactionPaymentChannelEnum.InStore, "in store"],
    ["other", TransactionPaymentChannelEnum.Other, "other"],
    ["null", null, null],
    ["missing", undefined, null],
    ["upper case", "ONLINE", null],
    ["underscore", "in_store", null],
    ["unlisted value", "atm", null],
    ["not a string", 1, null],
  ];

  /** One transaction per case, in CASES order, payment_channel set (or left out) as given. */
  async function readCases() {
    const transactions = CASES.map(([label, value], i) => {
      const t: Record<string, unknown> = { ...txn(`t${i}-${label}`) };
      if (value === undefined) delete t.payment_channel;
      else t.payment_channel = value;
      return t as unknown as Transaction;
    });
    const { plaid } = fakePlaid({
      TOKEN_1: { pages: [{ transactions, total: transactions.length }] },
    });
    return readBankData(USER, [row(1)], ALL, RANGE, deps(plaid));
  }

  it("maps each Plaid value, null and a missing one to the evaluator's value, and logs none", async () => {
    vi.mocked(console.log).mockClear();
    vi.mocked(console.warn).mockClear();
    // console.error and console.info are not mocked for the whole file; here
    // they are, so a line of any of the four whose text carries "channel",
    // "in store" or "online" in a string is seen. Arguments are read through
    // String(): an object passed as an argument (a transaction, say) reads
    // "[object Object]" and is not seen by this check.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const read = await readCases();
      const input = toPackageInput(read, DATES, { paymentChannel: true });
      expect(input.transactions).toHaveLength(CASES.length);
      expect(input.transactions.map((t) => [t.transactionId, t.paymentChannel])).toEqual(
        CASES.map(([label, , expected], i) => [`t${i}-${label}`, expected])
      );
      for (const t of input.transactions) expect(t).toHaveProperty("paymentChannel");
      const lines = [vi.mocked(console.log), vi.mocked(console.warn), error, info]
        .flatMap((spy) => spy.mock.calls)
        .map((args) => args.map(String).join(" "))
        .join("\n");
      expect(lines).not.toMatch(/channel|in store|online/i);
    } finally {
      error.mockRestore();
      info.mockRestore();
    }
  });

  it("without the option the input is the same as before the field, and the screens never get it", async () => {
    const read = await readCases();
    const plain = toPackageInput(read, DATES);
    for (const t of plain.transactions) {
      expect(Object.keys(t).sort()).toEqual([
        "accountId",
        "amountCents",
        "currency",
        "date",
        "legacyCategory",
        "merchantEntityId",
        "pending",
        "pfcDetailed",
        "pfcPrimary",
        "transactionId",
      ]);
    }
    const withChannel = toPackageInput(read, DATES, { paymentChannel: false });
    expect(withChannel).toEqual(plain);
    const asked = toPackageInput(read, DATES, { paymentChannel: true });
    expect(
      asked.transactions.map((t) => {
        const { paymentChannel: _dropped, ...rest } = t;
        return rest;
      })
    ).toEqual(plain.transactions);
    expect({ ...asked, transactions: plain.transactions }).toEqual(plain);
    for (const t of read.transactions) expect(toDisplayTransaction(t)).not.toHaveProperty("paymentChannel");
    for (const t of displayTransactions(read, RANGE)) expect(t).not.toHaveProperty("paymentChannel");
  });

  it("the installed evaluator evaluates, without throwing or rejecting, an input carrying every value the mapping can give", async () => {
    const read = await readCases();
    // A product made up for the test, of the catalog's form, so the
    // evaluator has a product to replay the transactions against.
    const product = {
      schemaVersion: "acct-catalog-0",
      productId: "p-1",
      productType: "checking",
      productName: "Probe",
      institution: { name: "Probe Bank", charter: "bank", insurer: "FDIC", certId: "0" },
      deposit: { passThrough: { isPassThrough: false, partnerBank: null } },
      availability: { states: "nationwide", online: true, branchRequired: false },
      eligibility: [],
      openingDeposit: 0,
      fees: [],
      overdraftProgram: null,
      atmRebate: null,
      interest: null,
      cd: null,
      provenance: {
        sources: [{ url: "u", docType: "d", retrievedAt: "2026-11-01T00:00:00Z", sha256: "x", pages: null }],
        asOf: "2026-11-01",
        fieldSources: { eligibility: 0 },
        collection: { method: "human", checkedBy: null, checkedAt: null },
        status: "verified",
      },
    };
    const input: AcctInput = {
      schemaVersion: 1,
      cf: toPackageInput(read, DATES, { paymentChannel: true }),
      residence: { state: "CA" },
      catalog: [product] as unknown as AcctInput["catalog"],
    };
    // Every value the mapping can give is in the input this test hands over.
    const given = new Set(input.cf.transactions.map((t) => t.paymentChannel));
    expect(given).toEqual(new Set(["online", "in store", "other", null]));
    const out = evaluateAccounts(input) as unknown as { rejected: unknown[]; groups: unknown[] };
    expect(out.rejected).toEqual([]);
    expect(out.groups.length).toBeGreaterThan(0);
  });
});
