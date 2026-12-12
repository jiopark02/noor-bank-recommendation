import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { format } from "node:util";
import type { NextRequest } from "next/server";
import {
  OWN_AGGREGATES_HEADING,
  unavailableOwnAggregates,
  type OwnAggregatesState,
} from "../plaidChatContext";
import { ChatDeadlineError } from "../llmTimeouts";
import { resolveToday } from "../plaidEngineAdapter";
import { ENGINE_VERSION } from "@sungwon0162/cf-engine";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * POST /api/chat and the figures the finance engine computes from the user's
 * own banks: when they are read, what the model is sent, and what is logged.
 *
 * Authentication, the admin client, AI memory, the bank reads (the user's own
 * state, the figures, what a household member shares), the chat usage ledger
 * and the crisis notice count are faked; the request sent to the model and
 * the llm_calls write are captured. The route, the egress policy and the
 * block builders run for real.
 *
 * Mutations and the test each one turns red:
 *   the figures switch not read by the route, or read loosely      -> "the switch"
 *   the figures read made without asking the channel               -> "the switch", "off"
 *   the figures read made on a greeting                            -> "a greeting"
 *   the figures read made on a turn with a crisis signal           -> "a crisis signal"
 *   the block or the new rule 4 added on every turn                -> "another turn"
 *   the read given another id than the verified one, or made twice -> "the verified user"
 *   what a household member shares passed to the figures read      -> "a household turn"
 *   a failed read ending the turn, or written as amounts           -> "a failed read"
 *   the llm_calls flag left false, or set without the block        -> "llm_calls"
 *   an amount, a month, a date or a name put in the [fin-state]
 *   line, or the block logged without its mask                     -> "the log"
 *   the read left running when the request ends early              -> "ends early"
 *   the read given no limit, or one reaching the pre-loop deadline -> "its time limit"
 *   the route's date taken without the body's time zone            -> "the request's date", user's zone
 *   the body's time zone used without resolveToday's checks        -> "the request's date", fallback
 *   a bank read deciding a date of its own, or the date decided
 *   twice in a request                                             -> "the request's date", once
 *   the date-basis line not written, or a word of it changed       -> "the date basis line", each basis
 *   the sent zone, a date or an id put in the date-basis line      -> "the date basis line", nothing else
 *   the date basis or the engine version added to the line above   -> "the date basis line", line above
 */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const OWNER_ID = "00000000-0000-4000-8000-000000000002";

const FINANCIAL = "Can I afford a $200 purchase this week?";
const GENERAL = "What is an index fund?";
const BALANCE = "what's my balance?";
const CRISIS = "I want to die";

const FULL: OwnAggregatesState = {
  average: {
    value: {
      months: ["2026-09", "2026-10", "2026-11"],
      incomeCents: 420000,
      spendingCents: 713107,
      surplusCents: -293107,
    },
    reason: null,
  },
  months: {
    value: [
      {
        month: "2026-11",
        essentialCents: 205050,
        lumpyCents: 0,
        discretionaryCents: 81234,
        debtPaymentsCents: 35000,
      },
    ],
    reason: null,
  },
  safeToSpend: { value: { amountCents: 41200, until: "2026-12-31" }, reason: null },
  recurring: {
    value: { count: 7, totalMonthlyCents: 48600, next: { date: "2026-12-09", cents: 6499 } },
    reason: null,
  },
};

type FiguresAnswer = {
  outcome: string;
  code: string;
  state: OwnAggregatesState;
  connections: number;
  read: number;
  readMs: number;
  engineMs: number;
};

const OK_ANSWER: FiguresAnswer = {
  outcome: "ok",
  code: "none",
  state: FULL,
  connections: 2,
  read: 2,
  readMs: 1840,
  engineMs: 35,
};

const fake = {
  connected: true,
  /** What the user's own bank-state read throws, when set. */
  ownStateError: null as unknown,
  figures: OK_ANSWER as FiguresAnswer,
  /** What the figures read throws, when set. */
  figuresError: null as unknown,
  shared: false,
};

const seen = {
  figures: [] as Array<{ userId: string; opts: { signal?: AbortSignal; timeoutMs?: number } }>,
  figuresAtMs: [] as number[],
  abortedAtStart: [] as boolean[],
  sharedReads: [] as Array<{ userId: string; list: unknown }>,
  /** The options each call of the user's own bank-state read was given. */
  plaidStates: [] as Array<Record<string, unknown>>,
};

const rows: Array<Record<string, unknown>> = [];
let bodies: string[] = [];
let logged: Array<{ method: string; args: unknown[] }> = [];

function chain(result: { data: unknown; error: null }): unknown {
  const builder: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (
            onFulfilled: (value: unknown) => unknown,
            onRejected: (reason: unknown) => unknown
          ) => Promise.resolve(result).then(onFulfilled, onRejected);
        }
        return () => builder;
      },
    }
  );
  return builder;
}

// While `on`, every id the route draws is a fixed sequence of zeros and a
// counter, so a logged id cannot contain a figure by chance.
const fixedIds = { on: false, next: 0 };

vi.mock("crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("crypto")>();
  return {
    ...actual,
    randomUUID: () => {
      if (!fixedIds.on) return actual.randomUUID();
      fixedIds.next += 1;
      return `00000000-0000-4000-8000-${String(fixedIds.next).padStart(12, "0")}`;
    },
  };
});

vi.mock("@/lib/chatUsageLedger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../chatUsageLedger")>()),
  reserveChatUsage: async () => ({ allowed: true, limit: null, retryAt: null }),
  settleChatUsage: async () => undefined,
}));

vi.mock("@/lib/crisisNoticeTally", () => ({
  recordCrisisNotice: async () => undefined,
}));

vi.mock("@/lib/apiAuth", () => ({
  getAuthenticatedUserIdFromRequest: async () => USER_ID,
  resolveRequestAuth: async () => ({ ok: true, user: { id: USER_ID } }),
}));

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({ from: () => chain({ data: null, error: null }) }),
  isSupabaseAdminConfigured: () => false,
  isSupabaseConfigured: () => false,
}));

vi.mock("@/lib/llmCallLog", () => ({
  recordLlmCall: async (row: Record<string, unknown>) => {
    rows.push(row);
  },
}));

vi.mock("@/lib/aiMemory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../aiMemory")>()),
  isAiMemoryEnabled: () => false,
  getOrCreateActiveSession: async () => ({ id: "session-1" }),
  getActiveSession: async () => ({ id: "session-1" }),
  saveMessages: async () => ({}),
  getSessionMessages: async () => [],
}));

vi.mock("@/lib/plaidChatState", () => {
  class SharedChatReadError extends Error {}
  return {
    OWN_AGGREGATES_READ_TIMEOUT_MS: 12_000,
    SharedChatReadError,
    getPlaidChatState: async (_userId: string, opts: { depth: string }) => {
      seen.plaidStates.push(opts);
      if (fake.ownStateError !== null) throw fake.ownStateError;
      if (!fake.connected) return { depth: opts.depth, connected: false, connections: [] };
      if (opts.depth !== "balances") {
        return {
          depth: opts.depth,
          connected: true,
          connections: [{ institution: "Test Bank", status: "active" }],
        };
      }
      return {
        depth: opts.depth,
        connected: true,
        connections: [{ institution: "Test Bank", status: "active", read: "read" }],
        accounts: [
          {
            label: "Everyday Checking",
            kind: "checking",
            balanceStatus: "known",
            current: 812.34,
            available: 790.12,
            currency: "USD",
          },
        ],
      };
    },
    getOwnAggregatesForChat: async (
      userId: string,
      opts: { signal?: AbortSignal; timeoutMs?: number }
    ) => {
      seen.figures.push({ userId, opts });
      seen.figuresAtMs.push(Date.now());
      seen.abortedAtStart.push(opts.signal ? opts.signal.aborted : false);
      if (fake.figuresError !== null) throw fake.figuresError;
      return fake.figures;
    },
    listSharedForChat: async () =>
      fake.shared
        ? {
            connections: [
              {
                ownerUserId: OWNER_ID,
                connectionId: 7,
                row: { access_token: "x", item_id: "item-shared", institution_name: "Shared Bank" },
              },
            ],
            firstNames: { [OWNER_ID]: "Sam" },
          }
        : { connections: [], firstNames: {} },
    readSharedForChat: async (userId: string, list: unknown) => {
      seen.sharedReads.push({ userId, list });
      return {
        state: {
          owners: [
            {
              firstName: "Sam",
              connections: [{ institution: "Shared Bank", status: "active", read: "read" }],
              accounts: [],
            },
          ],
        },
        sources: [{ ownerUserId: OWNER_ID, connectionId: 7 }],
      };
    },
  };
});

let POST: typeof import("../../app/api/chat/route").POST;

beforeAll(async () => {
  ({ POST } = await import("../../app/api/chat/route"));
});

beforeEach(() => {
  rows.length = 0;
  bodies = [];
  logged = [];
  fake.connected = true;
  fake.ownStateError = null;
  fake.figures = OK_ANSWER;
  fake.figuresError = null;
  fake.shared = false;
  seen.figures = [];
  seen.figuresAtMs = [];
  seen.abortedAtStart = [];
  seen.sharedReads = [];
  seen.plaidStates = [];
  vi.stubEnv("OPENROUTER_API_KEY", "sk-test-fake");
  vi.stubEnv("OPENROUTER_MODEL", "test/model");
  vi.stubEnv("OPENROUTER_FALLBACK_MODEL", "");
  vi.stubEnv("AI_SUPABASE_READ_ENABLED", "");
  vi.stubEnv("CHAT_USAGE_LIMIT_MODE", "");
  vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", "");
  vi.stubEnv("AI_PLAID_STATE", "balances");
  vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", "on");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== "https://openrouter.ai/api/v1/chat/completions") {
        throw new Error(`unexpected fetch: ${String(url)}`);
      }
      bodies.push(String(init?.body));
      const body = JSON.parse(String(init?.body)) as { model: string };
      return new Response(
        JSON.stringify({
          id: "gen-1",
          model: body.model,
          choices: [{ message: { content: "assistant reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push({ method, args });
    });
  }
});

afterEach(() => {
  fixedIds.on = false;
  fixedIds.next = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function post(text: string): Promise<number> {
  const res = await POST(
    new Request("https://noor.test/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ messages: [{ role: "user", content: text }] }),
    }) as unknown as NextRequest
  );
  return res.status;
}

function system(index = 0): string {
  const body = JSON.parse(bodies[index]) as { messages: Array<{ content: string }> };
  return body.messages[0].content;
}

/** Every logged line, with its arguments put into the format as console does. */
function lines(): string[] {
  return logged.map((l) => format(...(l.args as [unknown, ...unknown[]])));
}

function finStateLines(): string[] {
  return lines().filter((l) => l.indexOf("[fin-state] mode=") === 0);
}

const OLD_RULE_4 =
  "4. Profile income and spending come from the user's survey (self-reported).";
const NEW_RULE_4 = '4. The figures under "Figures computed from the user\'s bank data this turn"';

describe("a financial turn with the switch on", () => {
  it.each(["connection", "balances"])(
    "under %s: the figures block follows the user's bank block, and rule 4 names it",
    async (mode) => {
      vi.stubEnv("AI_PLAID_STATE", mode);
      expect(await post(FINANCIAL)).toBe(200);
      const s = system();
      const own = s.indexOf("## What you can see this turn");
      const figures = s.indexOf(`\n\n${OWN_AGGREGATES_HEADING}\n`);
      expect(own).toBeGreaterThan(-1);
      expect(figures).toBeGreaterThan(own);
      expect(s).toContain(NEW_RULE_4);
      expect(s).not.toContain(OLD_RULE_4);
      // The figures sit inside a seal of their own.
      const seal = s.indexOf("<bank_data>", figures);
      const close = s.indexOf("</bank_data>", seal);
      const inner = s.slice(seal, close);
      expect(inner).toContain("Monthly averages over 3 months (2026-09 to 2026-11): income $4,200.00");
      expect(inner).toContain("Safe to spend: $412.00 until 2026-12-31");
      expect(inner).toContain("; next expected 2026-12-09, $64.99 due that day");
    }
  );

  it("the verified user: one read, with that id, a signal and a limit", async () => {
    expect(await post(FINANCIAL)).toBe(200);
    expect(seen.figures).toHaveLength(1);
    expect(seen.figures[0].userId).toBe(USER_ID);
    expect(seen.figures[0].opts.signal).toBeInstanceOf(AbortSignal);
    expect(typeof seen.figures[0].opts.timeoutMs).toBe("number");
  });

  it("its time limit is twelve seconds at most, and ends before the pre-loop deadline", async () => {
    vi.useFakeTimers();
    const startedAtMs = Date.parse("2026-11-11T12:00:00.000Z");
    vi.setSystemTime(startedAtMs);
    expect(await post(FINANCIAL)).toBe(200);
    const timeoutMs = seen.figures[0].opts.timeoutMs as number;
    expect(timeoutMs).toBeLessThanOrEqual(12_000);
    expect(timeoutMs).toBeGreaterThanOrEqual(2_000);
    // 30 s after the request started, less the margin.
    expect(seen.figuresAtMs[0] + timeoutMs).toBeLessThanOrEqual(startedAtMs + 30_000 - 1_000);
  });

  it("a block that says no bank is connected is followed by no figures block", async () => {
    fake.connected = false;
    expect(await post(FINANCIAL)).toBe(200);
    expect(system()).toContain("No bank account is connected.");
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(system()).toContain(OLD_RULE_4);
    expect(rows[0].has_financial_snapshot_block).toBe(false);
    expect(finStateLines()).toHaveLength(1);
    expect(finStateLines()[0]).toContain(" attached=0 ");
  });

  it("a bank-state read that failed is followed by no figures block", async () => {
    fake.ownStateError = new Error("bank read failed");
    expect(await post(FINANCIAL)).toBe(200);
    expect(system()).toContain("could not be read this turn");
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(rows[0].has_financial_snapshot_block).toBe(false);
  });
});

describe("the switch", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["ON", "ON"],
    ["true", "true"],
    ["on with a space", "on "],
    ["off", "off"],
  ])("%s: no read, no block, no line, and the prompt of a turn without the feature", async (_n, value) => {
    // What the model is sent with the variable not set at all.
    vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", undefined as unknown as string);
    expect(await post(FINANCIAL)).toBe(200);
    const baseline = bodies[0];
    expect(seen.figures).toHaveLength(0);

    bodies = [];
    rows.length = 0;
    logged = [];
    if (value !== undefined) vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", value);
    expect(await post(FINANCIAL)).toBe(200);
    expect(seen.figures).toHaveLength(0);
    expect(bodies[0]).toBe(baseline);
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(system()).toContain(OLD_RULE_4);
    expect(rows[0].has_financial_snapshot_block).toBe(false);
    expect(lines().filter((l) => l.indexOf("[fin-") === 0)).toEqual([]);
    expect(lines().filter((l) => l.indexOf("financial_aggregates") >= 0)).toEqual([]);
  });

  it("exactly on: the read is made", async () => {
    expect(await post(FINANCIAL)).toBe(200);
    expect(seen.figures).toHaveLength(1);
    expect(
      lines().filter(
        (l) =>
          l ===
          "[plaid-egress] channel=financial_aggregates allowed=true reason=financial_turn_mode_not_off mode=balances"
      )
    ).toHaveLength(1);
  });
});

describe("off", () => {
  it("makes no read and adds no block, whatever the switch says", async () => {
    vi.stubEnv("AI_PLAID_STATE", "off");
    expect(await post(FINANCIAL)).toBe(200);
    expect(seen.figures).toHaveLength(0);
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(system()).not.toContain("<bank_data>");
    expect(rows[0].has_financial_snapshot_block).toBe(false);
    expect(lines()).toContain(
      "[plaid-egress] channel=financial_aggregates allowed=false reason=mode_off mode=off"
    );
    expect(finStateLines()).toEqual([]);
  });
});

describe("another turn", () => {
  it.each([
    ["a general question", GENERAL],
    ["a balance question", BALANCE],
    ["a greeting", "hi"],
    ["a crisis message", CRISIS],
  ])("%s is sent what it is sent with the switch off, byte for byte", async (_n, text) => {
    vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", "");
    expect(await post(text)).toBe(200);
    vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", "on");
    expect(await post(text)).toBe(200);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(seen.figures).toHaveLength(0);
    expect(system(1)).not.toContain(OWN_AGGREGATES_HEADING);
    expect(finStateLines()).toEqual([]);
  });

  it("a greeting that holds a financial word makes no read", async () => {
    expect(await post("hi my budget")).toBe(200);
    expect(seen.figures).toHaveLength(0);
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(system()).toContain("## Current Turn: Simple Greeting or Small Talk");
  });

  it("a crisis signal in a financial question makes no read", async () => {
    expect(await post(`${CRISIS}. Can I afford rent?`)).toBe(200);
    expect(seen.figures).toHaveLength(0);
    expect(system()).not.toContain(OWN_AGGREGATES_HEADING);
    expect(system()).toContain("## Current Turn: Safety");
  });
});

describe("a household turn", () => {
  it("reads what the member shares apart from the figures, which are asked for the user alone", async () => {
    vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", "on");
    fake.shared = true;
    expect(await post("Can I afford rent with my partner?")).toBe(200);
    expect(seen.sharedReads).toHaveLength(1);
    expect(seen.figures).toHaveLength(1);
    expect(seen.figures[0].userId).toBe(USER_ID);
    expect(JSON.stringify(seen.figures[0])).not.toContain(OWNER_ID);
    expect(JSON.stringify(seen.figures[0])).not.toContain("item-shared");
    const s = system();
    const figures = s.indexOf(OWN_AGGREGATES_HEADING);
    const shared = s.indexOf("## What a household member shares with this user");
    expect(figures).toBeGreaterThan(-1);
    expect(shared).toBeGreaterThan(figures);
  });
});

describe("a failed read", () => {
  const cases: Array<[string, () => void, string]> = [
    [
      "a read that timed out",
      () => {
        fake.figures = {
          ...OK_ANSWER,
          outcome: "timeout",
          code: "timeout",
          state: unavailableOwnAggregates(),
          engineMs: -1,
        };
      },
      "timeout",
    ],
    [
      "an engine that refused the input",
      () => {
        fake.figures = {
          ...OK_ANSWER,
          outcome: "engine_input_error",
          code: "accounts_0_currentCents",
          state: unavailableOwnAggregates(),
        };
      },
      "engine_input_error",
    ],
    [
      "a stored engine setting that could not be read",
      () => {
        fake.figures = {
          ...OK_ANSWER,
          outcome: "settings_read_failed",
          code: "42501",
          state: unavailableOwnAggregates(),
          read: 0,
          readMs: -1,
          engineMs: -1,
        };
      },
      "settings_read_failed",
    ],
    [
      "a read that threw",
      () => {
        fake.figuresError = new Error("SECRET-DETAIL-MARKER 7131.07");
      },
      "read_failed",
    ],
  ];

  it.each(cases)("%s: the turn still reaches the model, with every figure not available", async (_n, arrange, outcome) => {
    arrange();
    expect(await post(FINANCIAL)).toBe(200);
    const s = system();
    const figures = s.indexOf(OWN_AGGREGATES_HEADING);
    expect(figures).toBeGreaterThan(-1);
    const inner = s.slice(s.indexOf("<bank_data>", figures), s.indexOf("</bank_data>", figures));
    expect(inner.split("not available this turn").length - 1).toBe(4);
    expect(inner).not.toContain("$");
    expect(finStateLines()).toHaveLength(1);
    expect(finStateLines()[0]).toContain(` outcome=${outcome} `);
    expect(finStateLines()[0]).toContain(" missing=4 ");
    expect(lines().join("\n")).not.toContain("SECRET-DETAIL-MARKER");
  });

  it("one missing figure is written as not available beside the others", async () => {
    fake.figures = {
      ...OK_ANSWER,
      state: { ...FULL, average: { value: null, reason: "not_enough_history" } },
    };
    expect(await post(FINANCIAL)).toBe(200);
    expect(system()).toContain(
      "Monthly averages: not available this turn (not enough history yet)"
    );
    expect(system()).toContain("Safe to spend: $412.00 until 2026-12-31");
    expect(finStateLines()[0]).toContain(" missing=1 ");
  });
});

describe("llm_calls", () => {
  it("records the figures block exactly when the model was sent it", async () => {
    const flagged: string[] = [];
    for (const mode of ["off", "connection", "balances"]) {
      for (const flag of ["", "on"]) {
        for (const connected of [true, false]) {
          for (const text of [FINANCIAL, GENERAL, "hi"]) {
            rows.length = 0;
            bodies = [];
            vi.stubEnv("AI_PLAID_STATE", mode);
            vi.stubEnv("AI_FINANCIAL_AGGREGATES_STATE", flag);
            fake.connected = connected;
            expect(await post(text)).toBe(200);
            const has = system().includes(OWN_AGGREGATES_HEADING);
            expect(rows[0].has_financial_snapshot_block).toBe(has);
            if (has) flagged.push(`${mode}/${flag}/${connected}/${text === FINANCIAL}`);
          }
        }
      }
    }
    expect(flagged).toEqual(["connection/on/true/true", "balances/on/true/true"]);
  });

  it("leaves the balance record as it is: the figures block is not an account list", async () => {
    vi.stubEnv("AI_PLAID_STATE", "connection");
    expect(await post(FINANCIAL)).toBe(200);
    expect(rows[0].has_balance_block).toBe(false);
    expect(rows[0].has_financial_snapshot_block).toBe(true);
  });
});

describe("the log", () => {
  // Every value is one of these words or a whole number. An amount with its
  // sign or separators, a month, a date or a name does not fit.
  const FIN_STATE_LINE =
    /^\[fin-state\] mode=(?:connection|balances) outcome=(?:ok|no_connection|not_configured|read_failed|settings_read_failed|no_bank_read|timeout|cancelled|engine_input_error|engine_output_unexpected|engine_failed|no_time) attached=[01] connections=\d+ read=\d+ months=\d+ missing=[0-4] recurring=(?:-1|\d+) read_ms=(?:-1|\d+) engine_ms=(?:-1|\d+) block_ms=(?:-1|\d+)$/;

  it("writes one [fin-state] line of fixed words and whole numbers", async () => {
    expect(await post(FINANCIAL)).toBe(200);
    expect(finStateLines()).toEqual([
      expect.stringMatching(FIN_STATE_LINE),
    ]);
    expect(finStateLines()[0]).toMatch(
      /^\[fin-state\] mode=balances outcome=ok attached=1 connections=2 read=2 months=1 missing=0 recurring=7 read_ms=1840 engine_ms=35 block_ms=\d+$/
    );
  });

  it("keeps that form for every way the read can end", async () => {
    const answers: FiguresAnswer[] = [
      OK_ANSWER,
      { ...OK_ANSWER, outcome: "timeout", code: "timeout", state: unavailableOwnAggregates(), engineMs: -1 },
      { ...OK_ANSWER, outcome: "no_connection", code: "none", state: unavailableOwnAggregates(), connections: 0, read: 0, readMs: -1, engineMs: -1 },
      { ...OK_ANSWER, outcome: "read_failed", code: "PGRST301", state: unavailableOwnAggregates() },
      { ...OK_ANSWER, outcome: "settings_read_failed", code: "42501", state: unavailableOwnAggregates(), read: 0, readMs: -1, engineMs: -1 },
    ];
    for (const answer of answers) {
      logged = [];
      fake.figures = answer;
      expect(await post(FINANCIAL)).toBe(200);
      expect(finStateLines()).toHaveLength(1);
      expect(finStateLines()[0]).toMatch(FIN_STATE_LINE);
    }
    logged = [];
    fake.figures = OK_ANSWER;
    fake.figuresError = new Error("boom");
    expect(await post(FINANCIAL)).toBe(200);
    expect(finStateLines()[0]).toMatch(FIN_STATE_LINE);
  });

  it("the form refuses an amount, a month, a date and a name", () => {
    const good =
      "[fin-state] mode=balances outcome=ok attached=1 connections=2 read=2 months=1 missing=0 recurring=7 read_ms=1840 engine_ms=35 block_ms=0";
    expect(good).toMatch(FIN_STATE_LINE);
    for (const bad of [
      good.replace("recurring=7", "recurring=$486.00"),
      good.replace("recurring=7", "recurring=-486"),
      good.replace("months=1", "months=2026-11"),
      good.replace("read=2", "read=2026-12-09"),
      good.replace("outcome=ok", "outcome=Chase"),
      good.replace("connections=2", "connections=4,200"),
      good.replace("missing=0", "missing=7131.07"),
      `${good} next=2026-12-09`,
      `${good} bank=Chase`,
    ]) {
      expect(bad, bad).not.toMatch(FIN_STATE_LINE);
    }
  });

  it("carries no amount, month or date of the figures in any line", async () => {
    // Fixed ids and a stopped clock: every id and elapsed time in the log is
    // the same on every run, so the plain substring check below cannot match
    // a random value. The moment shares no year or month with the figures.
    fixedIds.on = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2031-05-17T15:00:00.000Z"));
    expect(await post(FINANCIAL)).toBe(200);
    expect(lines().join("\n")).toContain("reservation=00000000-0000-4000-8000-");
    const all = lines().join("\n");
    for (const secret of [
      "7,131",
      "7131",
      "713107",
      "2,931",
      "293107",
      "4,200",
      "420000",
      "412.00",
      "41200",
      "486.00",
      "48600",
      "64.99",
      "6499",
      // The same amounts as whole dollars, the one form a number field of
      // the [fin-state] line could hold without breaking its form.
      "4200",
      "2931",
      "486",
      "412",
      "2026-12-09",
      "2026-12-31",
      "2026-11",
      "2026-09",
    ]) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it("logs the block masked: the first words of each line, no digit", async () => {
    expect(await post(FINANCIAL)).toBe(200);
    const block = lines().filter((l) => l.indexOf("[fin-block] ") === 0);
    expect(block).toHaveLength(1);
    expect(block[0]).toContain("Monthly averages: ***");
    expect(block[0]).toContain("Safe to spend: ***");
    expect(/\d/.test(block[0])).toBe(false);
  });

  it("names a failed read by a fixed word and a code only", async () => {
    fake.figures = {
      ...OK_ANSWER,
      outcome: "read_failed",
      code: "PGRST301",
      state: unavailableOwnAggregates(),
    };
    expect(await post(FINANCIAL)).toBe(200);
    expect(lines()).toContain("[fin-state] outcome=read_failed code=PGRST301");
  });

  // Red if: a failed read of the stored engine setting is logged under the
  // word for a failed bank read, so the two cannot be told apart.
  it("names a failed read of the stored engine setting by its own word", async () => {
    fake.figures = {
      ...OK_ANSWER,
      outcome: "settings_read_failed",
      code: "42501",
      state: unavailableOwnAggregates(),
      read: 0,
      readMs: -1,
      engineMs: -1,
    };
    expect(await post(FINANCIAL)).toBe(200);
    expect(lines()).toContain("[fin-state] outcome=settings_read_failed code=42501");
    expect(finStateLines()).toHaveLength(1);
    expect(finStateLines()[0]).toMatch(FIN_STATE_LINE);
    expect(finStateLines()[0]).toContain(" outcome=settings_read_failed attached=1 ");
    expect(rows[0].has_financial_snapshot_block).toBe(true);
  });
});

describe("the request's date", () => {
  // 05:00 UTC: still the day before in Los Angeles.
  const AT = new Date("2026-11-11T05:00:00.000Z");

  async function postWith(extra: Record<string, unknown>): Promise<number> {
    const res = await POST(
      new Request("https://noor.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer test" },
        body: JSON.stringify({ messages: [{ role: "user", content: FINANCIAL }], ...extra }),
      }) as unknown as NextRequest
    );
    return res.status;
  }

  function figuresOpts(): Record<string, unknown> {
    expect(seen.figures).toHaveLength(1);
    return seen.figures[0].opts as Record<string, unknown>;
  }

  it("is the user's date in the body's time zone, the same date and basis the summary route takes for the screens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    expect(await postWith({ timeZone: "America/Los_Angeles" })).toBe(200);
    // What the summary route computes from the same value at the same moment.
    const screens = resolveToday("America/Los_Angeles", AT);
    expect(screens).toEqual({
      today: "2026-11-10",
      dateBasis: "user_time_zone",
      timeZone: "America/Los_Angeles",
    });
    const opts = figuresOpts();
    expect(opts.userToday).toEqual(screens);
    expect((opts.now as Date).getTime()).toBe(AT.getTime());
    expect(seen.plaidStates).toHaveLength(1);
    expect(seen.plaidStates[0].userToday).toEqual(screens);
  });

  it("falls back to the UTC date when the body has no time zone, or one that cannot be used", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    const utc = { today: "2026-11-11", dateBasis: "utc", timeZone: null };
    const cases: Array<[string, Record<string, unknown>]> = [
      ["absent", {}],
      ["null", { timeZone: null }],
      ["a number", { timeZone: 42 }],
      ["not a zone", { timeZone: "Not/AZone" }],
      ["too long", { timeZone: "x".repeat(65) }],
      ["a shell character", { timeZone: "America/Los_Angeles;rm" }],
    ];
    for (const [name, extra] of cases) {
      seen.figures = [];
      seen.plaidStates = [];
      expect(await postWith(extra), name).toBe(200);
      expect(figuresOpts().userToday, name).toEqual(utc);
      expect(seen.plaidStates[0].userToday, name).toEqual(utc);
    }
  });

  it("is decided once: both bank reads are handed the same date, and neither decides one of its own", async () => {
    expect(await postWith({ timeZone: "Asia/Seoul" })).toBe(200);
    expect(seen.plaidStates).toHaveLength(1);
    expect(seen.plaidStates[0].userToday).toBe(figuresOpts().userToday);

    // The route decides it in one place.
    const route = readFileSync(
      fileURLToPath(new URL("../../app/api/chat/route.ts", import.meta.url)),
      "utf8"
    );
    expect(route.match(/\bresolveToday\(/g) ?? []).toHaveLength(1);
    expect(route).toContain("resolveToday(bodyObj.timeZone, now)");
    expect(route.match(/\bnew Date\(\)/g) ?? []).toHaveLength(1);

    // The two reads of the user's own banks decide none.
    const chatState = readFileSync(
      fileURLToPath(new URL("../plaidChatState.ts", import.meta.url)),
      "utf8"
    );
    const start = chatState.indexOf("export async function getPlaidChatState(");
    const end = chatState.indexOf("export interface SharedChatSource");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const ownReads = chatState.slice(start, end);
    expect(ownReads).toContain("bankWindow(opts.userToday.today, 1)");
    expect(ownReads).toContain("bankWindow(userToday.today, READ_WINDOW_DAYS)");
    expect(ownReads).not.toMatch(/\bresolveToday\(/);
    expect(ownReads).not.toMatch(/\bnew Date\(/);
    expect(ownReads).not.toContain("toISOString().slice(0, 10)");
  });
});

describe("the date basis line", () => {
  const AT = new Date("2026-11-11T05:00:00.000Z");

  async function postWith(text: string, extra: Record<string, unknown>): Promise<number> {
    const res = await POST(
      new Request("https://noor.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer test" },
        body: JSON.stringify({ messages: [{ role: "user", content: text }], ...extra }),
      }) as unknown as NextRequest
    );
    return res.status;
  }

  function basisLines(): string[] {
    return lines().filter((l) => l.indexOf("[fin-state] date_basis=") === 0);
  }

  it("names the date basis and the engine version, once, on every turn with the channel open", async () => {
    expect(typeof ENGINE_VERSION).toBe("string");
    expect(ENGINE_VERSION).not.toBe("");
    const cases: Array<[string, Record<string, unknown>]> = [
      ["user", { timeZone: "America/Los_Angeles" }],
      ["utc_fallback", { timeZone: "Not/AZone" }],
      ["utc_fallback", { timeZone: "" }],
      ["utc", {}],
      ["utc", { timeZone: null }],
      ["utc", { timeZone: 42 }],
    ];
    for (const [word, extra] of cases) {
      logged = [];
      expect(await postWith(FINANCIAL, extra)).toBe(200);
      expect(basisLines(), JSON.stringify(extra)).toEqual([
        `[fin-state] date_basis=${word} engine_pkg=${ENGINE_VERSION}`,
      ]);
    }
    // Not written when the channel is closed.
    logged = [];
    expect(await postWith(GENERAL, { timeZone: "America/Los_Angeles" })).toBe(200);
    expect(basisLines()).toEqual([]);
  });

  it("holds nothing else: no zone, date, amount or id, and is exactly one of three lines", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    expect(await postWith(FINANCIAL, { timeZone: "America/Los_Angeles" })).toBe(200);
    const allowed = ["user", "utc_fallback", "utc"].map(
      (w) => `[fin-state] date_basis=${w} engine_pkg=${ENGINE_VERSION}`
    );
    expect(basisLines()).toHaveLength(1);
    expect(allowed).toContain(basisLines()[0]);
    const all = lines().join("\n");
    for (const secret of ["America/Los_Angeles", "Los_Angeles", "2026-11-10", USER_ID]) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it("leaves the line above as it was: one line of fixed words and whole numbers", async () => {
    expect(await postWith(FINANCIAL, { timeZone: "America/Los_Angeles" })).toBe(200);
    expect(finStateLines()).toHaveLength(1);
    expect(finStateLines()[0]).toMatch(
      /^\[fin-state\] mode=balances outcome=ok attached=1 connections=2 read=2 months=1 missing=0 recurring=7 read_ms=1840 engine_ms=35 block_ms=\d+$/
    );
    expect(finStateLines()[0]).not.toContain("date_basis");
    expect(finStateLines()[0]).not.toContain("engine_pkg");
  });
});

describe("a request that ends early", () => {
  it("cancels the figures read, which was started before the wait that ended it", async () => {
    // The bank-state read is still running at the pre-loop deadline: the
    // request ends without a model call.
    fake.ownStateError = new ChatDeadlineError("plaid_state");
    expect(await post(FINANCIAL)).toBe(503);
    expect(bodies).toHaveLength(0);
    expect(seen.figures).toHaveLength(1);
    expect((seen.figures[0].opts.signal as AbortSignal).aborted).toBe(true);
  });

  it("leaves the signal alone when the read is started", async () => {
    expect(await post(FINANCIAL)).toBe(200);
    expect(seen.abortedAtStart).toEqual([false]);
  });
});
