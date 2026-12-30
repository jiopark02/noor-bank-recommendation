import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { AuthApiError } from "@supabase/supabase-js";
import { withAcceptedConsent } from "./consentStub";

/**
 * GET and PUT /api/finance/tax-answer, executed. Faked: the Supabase client,
 * which verifies two tokens, applies the filter of a read and records every
 * rpc.
 *
 * Mutations and the test each one turns red:
 *   X1  a refusal answered another way, or work done before the token
 *   X2  the deadline list not checked
 *   X3  two choices stored as one
 *   X4  an amount accepted beside another choice, or left out beside "amount"
 *   X5  a fraction, zero or a negative amount accepted
 *   X6  the user's id taken from the body, or the read not filtered
 *   X7  the moment of the answer, or the first-use date, read from the body
 *   X8  an answer, an id or an error's text logged or sent back
 *   X9  a failed write answered as saved, a failed read as no answers
 *   X11 a kind or a confirmation read from the body, or an answer of the other
 *       kind or a confirmation sent to the browser
 *   X10 the body read without its limit, or no-store left off an answer
 */

const SECRET = "SECRET-DETAIL-91c";

const state = {
  keyConfigured: true,
  rows: [] as Array<Record<string, unknown>>,
  readError: null as unknown,
  rpcAnswer: { data: "saved", error: null } as { data: unknown; error: unknown },
  rpcCalls: [] as Array<[string, Record<string, unknown>]>,
  reads: 0,
};

const TOKENS: Record<string, string> = { "tok-a": "user-a", "tok-b": "user-b" };

function client() {
  if (!state.keyConfigured) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
  return {
    auth: {
      getUser: async (token: string) =>
        TOKENS[token]
          ? { data: { user: { id: TOKENS[token] } }, error: null }
          : { data: { user: null }, error: new AuthApiError("bad", 403, "bad_jwt") },
    },
    from: withAcceptedConsent((table) => {
      if (table !== "user_tax_answers") throw new Error(`must not touch ${table}`);
      state.reads += 1;
      const all = async () =>
        state.readError ? { data: null, error: state.readError } : { data: state.rows, error: null };
      return {
        select: () => ({
          eq: async (column: string, value: unknown) => {
            const answer = await all();
            return answer.data
              ? { data: answer.data.filter((r) => r[column] === value), error: null }
              : answer;
          },
          // A read awaited without a filter returns everyone's rows.
          then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => all().then(ok, no),
        }),
      };
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push([fn, args]);
      return state.rpcAnswer;
    },
  };
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => client(),
  createAdminClient: () => client(),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.keyConfigured,
}));

import { GET, PUT } from "../../app/api/finance/tax-answer/route";
import { TAX_ANSWER_BODY_MAX_BYTES } from "../taxAnswer";
import { TAX_DEADLINES } from "../taxDeadlines";

async function send(method: "GET" | "PUT", body?: unknown, token: string | null = "tok-a") {
  const handler = method === "GET" ? GET : PUT;
  const res = await handler(
    new Request("https://noor.test/api/finance/tax-answer?userId=user-b", {
      method,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }) as unknown as NextRequest
  );
  const text = await res.text();
  return {
    status: res.status,
    text,
    json: JSON.parse(text),
    cache: res.headers.get("cache-control"),
  };
}

function saved(): Array<Record<string, unknown>> {
  return state.rpcCalls.map(([, args]) => args);
}

let lines: Array<[string, string]> = [];

beforeEach(() => {
  state.keyConfigured = true;
  state.rows = [];
  state.readError = null;
  state.rpcAnswer = { data: "saved", error: null };
  state.rpcCalls = [];
  state.reads = 0;
  lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push([method, args.map(String).join(" ")]);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const AMOUNT = { dueDate: "2027-04-15", choice: "amount", amountCents: 123457 };

function row(over: Record<string, unknown> = {}) {
  return {
    user_id: "user-a",
    due_date: "2027-04-15",
    kind: "tax_due",
    choice: "amount",
    amount_cents: 123457,
    answered_at: "2027-01-02T03:04:05+00:00",
    confirmed_at: null,
    ...over,
  };
}

describe("/api/finance/tax-answer", () => {
  it("X1 answers a request with no usable token 401, before any work", async () => {
    for (const token of [null, "tok-unknown"]) {
      for (const method of ["GET", "PUT"] as const) {
        const res = await send(method, AMOUNT, token);
        expect(res.status).toBe(401);
        expect(res.json).toEqual({ error: "Unauthorized" });
      }
    }
    state.keyConfigured = false;
    expect((await send("PUT", AMOUNT)).json.code).toBe("ADMIN_UNCONFIGURED");
    expect(state.rpcCalls).toEqual([]);
    expect(state.reads).toBe(0);
  });

  it("X2 accepts the listed deadlines and no other date", async () => {
    const others = ["2027-04-16", "2028-04-15", "2026-04-15", "20270415", " 2027-04-15", null, 5];
    for (const dueDate of others) {
      const res = await send("PUT", { ...AMOUNT, dueDate });
      expect(res.status, String(dueDate)).toBe(400);
      expect(res.json.code).toBe("TAX_ANSWER_INVALID_REQUEST");
    }
    expect(state.rpcCalls).toEqual([]);
    for (const dueDate of TAX_DEADLINES) {
      expect((await send("PUT", { ...AMOUNT, dueDate })).status, dueDate).toBe(200);
    }
    expect(saved().map((a) => a.p_due_date)).toEqual(TAX_DEADLINES);
  });

  it("X3 stores each choice as the user gave it", async () => {
    const choices = ["none", "refund", "paid", "unsure"];
    for (const choice of choices) {
      expect((await send("PUT", { dueDate: "2027-04-15", choice })).status).toBe(200);
    }
    expect(saved().map((a) => a.p_choice)).toEqual(choices);
    expect(saved().every((a) => a.p_amount_cents === null)).toBe(true);
    for (const choice of ["Amount", "", null, "toString", ["none"]]) {
      expect((await send("PUT", { dueDate: "2027-04-15", choice })).status).toBe(400);
    }
  });

  it("X4 X5 takes whole cents with amount, and an amount with nothing else", async () => {
    for (const choice of ["none", "refund", "paid", "unsure"]) {
      expect((await send("PUT", { ...AMOUNT, choice })).status, choice).toBe(400);
      expect((await send("PUT", { ...AMOUNT, choice, amountCents: 0 })).status, choice).toBe(400);
    }
    for (const amountCents of [undefined, null, 0, -1, 1.5, 1_000_000_001, "5", [5], true]) {
      expect((await send("PUT", { ...AMOUNT, amountCents })).status, String(amountCents)).toBe(400);
    }
    for (const body of ["{", "", "null", "[]", '"amount"']) {
      expect((await send("PUT", body)).status, body).toBe(400);
    }
    expect(state.rpcCalls).toEqual([]);
    for (const amountCents of [1, 1_000_000_000]) {
      expect((await send("PUT", { ...AMOUNT, amountCents })).status).toBe(200);
    }
  });

  it("X6 X7 the user is the token's and the moment the database's, whatever the body says", async () => {
    const res = await send("PUT", {
      ...AMOUNT,
      userId: "user-b",
      user_id: "user-b",
      p_user_id: "user-b",
      answeredAt: "2020-01-01T00:00:00Z",
      answered_at: "2020-01-01T00:00:00Z",
      firstUsedAt: "2020-01-01T00:00:00Z",
      firstUsedDate: "2020-01-01",
      askedOn: "2020-01-01",
    });
    expect(res.status).toBe(200);
    expect(state.rpcCalls).toEqual([
      [
        "user_tax_answer_save",
        {
          p_user_id: "user-a",
          p_due_date: "2027-04-15",
          p_kind: "tax_due",
          p_choice: "amount",
          p_amount_cents: 123457,
        },
      ],
    ]);

    state.rows = [row({ user_id: "user-b", amount_cents: 999 }), row()];
    expect((await send("GET")).json).toEqual({
      answers: [
        {
          dueDate: "2027-04-15",
          choice: "amount",
          amountCents: 123457,
          answeredAt: "2027-01-02T03:04:05+00:00",
        },
      ],
    });
  });

  it("X8 X9 a failure is never a success, and only its code is logged", async () => {
    const error = {
      code: "23514",
      message: `violates check ${SECRET}`,
      details: `Failing row contains (user-a, 2027-04-15, amount, 123457) ${SECRET}`,
      hint: SECRET,
    };
    const answers: unknown[] = [];
    state.rpcAnswer = { data: null, error };
    answers.push(await send("PUT", AMOUNT));
    state.rpcAnswer = { data: "other", error: null };
    answers.push(await send("PUT", AMOUNT));
    state.readError = error;
    answers.push(await send("GET"));
    state.readError = null;
    // One row that breaks the pair of choice and amount fails the read.
    state.rows = [row(), row({ due_date: "2028-04-18", choice: "none" })];
    answers.push(await send("GET"));
    await send("PUT", { ...AMOUNT, dueDate: "2027-04-16" });
    state.rpcAnswer = { data: "saved", error: null };
    await send("PUT", AMOUNT);
    state.rpcAnswer = { data: "unchanged", error: null };
    expect((await send("PUT", AMOUNT)).json).toEqual({ ok: true });
    state.rows = [];
    await send("GET");

    expect(answers).toMatchObject([
      { status: 500, json: { code: "SERVER_ERROR" } },
      { status: 500, json: { code: "SERVER_ERROR" } },
      { status: 503, json: { code: "TAX_ANSWER_UNAVAILABLE" } },
      { status: 503, json: { code: "TAX_ANSWER_UNAVAILABLE" } },
    ]);
    expect(lines).toEqual([
      ["error", "[tax-answer] method=PUT outcome=failed code=23514"],
      ["error", "[tax-answer] method=PUT outcome=failed code=bad_answer"],
      ["warn", "[tax-answer] method=GET outcome=read_failed code=23514"],
      ["warn", "[tax-answer] method=GET outcome=read_failed code=bad_row"],
      ["warn", "[tax-answer] method=PUT outcome=invalid"],
      ["info", "[tax-answer] method=PUT outcome=saved"],
      ["info", "[tax-answer] method=PUT outcome=unchanged"],
      ["info", "[tax-answer] method=GET outcome=read"],
    ]);
    for (const text of [JSON.stringify(answers), JSON.stringify(lines)]) {
      for (const secret of [SECRET, "123457", "user-a", "Failing row"]) {
        expect(text, secret).not.toContain(secret);
      }
    }
  });

  it("X11 answers the tax_due kind only, whatever the body names", async () => {
    const named = { kind: "tax_complete", p_kind: "tax_complete" };
    const moments = { confirmedAt: "2027-01-01T00:00:00Z", confirmed_at: "2027-01-01T00:00:00Z" };
    expect((await send("PUT", { ...AMOUNT, ...named, ...moments })).status).toBe(200);
    expect(state.rpcCalls).toEqual([
      [
        "user_tax_answer_save",
        {
          p_user_id: "user-a",
          p_due_date: "2027-04-15",
          p_kind: "tax_due",
          p_choice: "amount",
          p_amount_cents: 123457,
        },
      ],
    ]);
    const complete = { dueDate: "2027-04-15", choice: "complete" };
    expect((await send("PUT", complete)).status).toBe(400);
    expect((await send("PUT", { ...complete, ...named })).status).toBe(400);
    expect(state.rpcCalls).toHaveLength(1);

    state.rows = [
      row({ kind: "tax_complete", choice: "complete", amount_cents: null }),
      row({ confirmed_at: "2027-01-03T03:04:05+00:00" }),
    ];
    expect((await send("GET")).json).toEqual({
      answers: [
        {
          dueDate: "2027-04-15",
          choice: "amount",
          amountCents: 123457,
          answeredAt: "2027-01-02T03:04:05+00:00",
        },
      ],
    });
  });

  it("X10 refuses a body over the limit, and marks every answer private, no-store", async () => {
    const big = await send("PUT", { ...AMOUNT, pad: "x".repeat(TAX_ANSWER_BODY_MAX_BYTES) });
    expect(big.status).toBe(413);
    expect(state.rpcCalls).toEqual([]);
    const answers = [
      big,
      await send("GET"),
      await send("PUT", AMOUNT),
      await send("PUT", {}),
      await send("GET", undefined, null),
    ];
    for (const res of answers) expect(res.cache).toBe("private, no-store");
  });
});
