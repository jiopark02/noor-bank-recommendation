import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_PAGE_SIZE,
  readDepositCatalog,
  readDepositCatalogForServer,
  readResidenceState,
  readResidenceStateForUser,
} from "../depositAccountsStore";

/**
 * The deposit account evaluation's two reads, executed against a fake client
 * that applies the filters, the order, the limit and the keyset it is given,
 * and can cap every page below the limit asked for, the way a PostgREST row
 * cap does.
 *
 * Mutations and the test each one turns red:
 *   T5 a failed residence read, or a stored value of another form, answered
 *      as "no state"
 *   T6 a failed or malformed catalog page answered as an empty or shorter
 *      catalog
 *   T7 the catalog read stopped at the first page shorter than asked for
 */

type Row = Record<string, unknown>;

const fake = {
  rows: [] as Row[],
  error: null as null | { code?: string; message: string },
  errorOnPage: null as number | null,
  throws: false,
  cap: Number.POSITIVE_INFINITY,
  pages: 0,
  limits: [] as number[],
  data: undefined as unknown,
};

function client() {
  return {
    from() {
      let rows = fake.rows.slice();
      let limit = Number.POSITIVE_INFINITY;
      const b: any = {
        select: () => b,
        eq(column: string, value: unknown) {
          rows = rows.filter((r) => r[column] === value);
          return b;
        },
        order(column: string) {
          rows = rows.slice().sort((x, y) => (String(x[column]) < String(y[column]) ? -1 : 1));
          return b;
        },
        gt(column: string, value: unknown) {
          rows = rows.filter((r) => String(r[column]) > String(value));
          return b;
        },
        limit(n: number) {
          limit = n;
          fake.limits.push(n);
          return b;
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) {
          if (fake.throws) return Promise.reject(new Error("network")).then(onFulfilled, onRejected);
          fake.pages += 1;
          const error = fake.errorOnPage === null || fake.errorOnPage === fake.pages ? fake.error : null;
          const data =
            fake.data !== undefined ? fake.data : error ? null : rows.slice(0, Math.min(limit, fake.cap));
          return Promise.resolve({ data, error }).then(onFulfilled, onRejected);
        },
      };
      return b;
    },
  } as never;
}

const serverClient = { fails: false };

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    if (serverClient.fails) throw new Error("service-role key is not configured");
    return client();
  },
}));

function catalogRow(productId: string): Row {
  return { product_id: productId, record: { productId, schemaVersion: "acct-catalog-0" } };
}

beforeEach(() => {
  fake.rows = [];
  fake.error = null;
  fake.errorOnPage = null;
  fake.throws = false;
  fake.cap = Number.POSITIVE_INFINITY;
  fake.pages = 0;
  fake.limits = [];
  fake.data = undefined;
  serverClient.fails = false;
});

describe("readResidenceState", () => {
  it("T5 tells a failed read and a malformed value apart from no state", async () => {
    fake.rows = [{ id: "u1", residence_state: "CA" }, { id: "u2", residence_state: "NY" }];
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: true, state: "CA" });
    expect(await readResidenceState(client(), "u3")).toEqual({ ok: true, state: null });
    fake.rows = [{ id: "u1", residence_state: null }];
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: true, state: null });

    for (const value of ["ca", "CAL", "", "C1", "CA\n", 12]) {
      fake.rows = [{ id: "u1", residence_state: value }];
      expect(await readResidenceState(client(), "u1"), JSON.stringify(value)).toEqual({
        ok: false,
        code: "bad_value",
      });
    }

    fake.error = { code: "42501", message: "permission denied for SENTINEL" };
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "42501" });
    fake.error = { code: "bad code with spaces", message: "x" };
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "invalid" });
    fake.error = null;
    fake.throws = true;
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "throw" });
    fake.throws = false;
    fake.data = { not: "an array" };
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "bad_answer" });
    fake.data = [{ residence_state: "CA" }, { residence_state: "NY" }];
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "bad_answer" });
    fake.data = ["CA"];
    expect(await readResidenceState(client(), "u1")).toEqual({ ok: false, code: "bad_row" });

    fake.data = undefined;
    serverClient.fails = true;
    expect(await readResidenceStateForUser("u1")).toEqual({ ok: false, code: "client_unavailable" });
  });
});

describe("readDepositCatalog", () => {
  it("T6 fails the whole read on any bad page or row, never answering part of the catalog", async () => {
    fake.rows = ["a", "b", "c", "d"].map(catalogRow);
    fake.cap = 2;
    fake.error = { code: "PGRST000", message: "x" };
    fake.errorOnPage = 2;
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "PGRST000" });

    fake.error = null;
    fake.errorOnPage = null;
    fake.pages = 0;
    fake.rows = [catalogRow("a"), { product_id: "b", record: "not an object" }];
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "bad_row" });
    fake.rows = [catalogRow("a"), { product_id: "b", record: { productId: "c" } }];
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "bad_row" });
    fake.rows = [{ product_id: 7, record: { productId: 7 } }];
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "bad_row" });

    // A page that does not move past the rows already read.
    fake.rows = [];
    fake.data = [catalogRow("a")];
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "bad_answer" });
    fake.data = { not: "an array" };
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "bad_answer" });

    fake.data = undefined;
    fake.throws = true;
    expect(await readDepositCatalog(client())).toEqual({ ok: false, code: "throw" });
    fake.throws = false;
    serverClient.fails = true;
    expect(await readDepositCatalogForServer()).toEqual({ ok: false, code: "client_unavailable" });

    serverClient.fails = false;
    fake.rows = [];
    expect(await readDepositCatalogForServer()).toEqual({ ok: true, records: [] });
  });

  it("T7 reads to the first empty page, even when every page is shorter than asked for", async () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    fake.rows = ids.slice().reverse().map(catalogRow);
    fake.cap = 3;
    const capped = await readDepositCatalog(client());
    expect(capped.ok).toBe(true);
    expect(capped.ok && capped.records.map((r) => (r as Row).productId)).toEqual(ids);
    expect(fake.pages).toBe(4);
    expect(new Set(fake.limits)).toEqual(new Set([CATALOG_PAGE_SIZE]));

    // No cap: one full answer, then the empty page that ends the read.
    fake.cap = Number.POSITIVE_INFINITY;
    fake.pages = 0;
    const whole = await readDepositCatalog(client());
    expect(whole.ok && whole.records).toHaveLength(ids.length);
    expect(fake.pages).toBe(2);
  });
});
