import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/chat with bank data another household member shares, executed.
 *
 * The route, the prompt builder, the egress policy, the household-turn check
 * and the shared block builder run for real. Faked: authentication, the admin
 * client, the usage ledger, LLM call logging, the crisis count, OpenRouter
 * (fetch, whose request body is captured), the user's own bank read, the
 * shared list and read (plaidChatState), and the memory module's session,
 * save and lookup functions, each scripted per call. The memory module's
 * error classes are the real ones.
 *
 * Mutations and the test each one turns red:
 *   the switch not checked, or read with trimming or case folding       -> T14
 *   the one-line notice or anything else added when nothing is shared   -> T15
 *   the household-shared channel not raising the user's read to
 *     balances, or the shared block not added                           -> T16
 *   the shared data read on a turn that is not about the household      -> T17
 *   a turn that carried shared data saved through saveMessages          -> T18
 *   the sources saved other than the read's own list                    -> T19
 *   sharing that ended answered 200 with the reply, or looked up by id  -> T20
 *   the move to a new session not saving through saveSharedTurn with
 *     the same ids and sources                                          -> T21
 *   a busy save looked up by id, or answered other than SAVE_FAILED     -> T22
 *   the shared list read under AI_PLAID_STATE=off                       -> T23
 *   a greeting reading the shared data                                  -> T24
 *   a session already marked not treated as a household turn            -> T25
 *   the save's choice of saveSharedTurn made without the session's marks
 *     (on the prompt's connections, on a successful list or read, or
 *     only for a turn that is not a greeting)                           -> N1, N4, N6, N7
 *   sharing that ended answered 200 with the reply                      -> N2
 *   the marks narrowed to the connections the block still names        -> N3
 *   an unreadable mark read taken as "not marked"                       -> N5
 *   the marks read only while the shared-data switch is on              -> N8
 *   the marks read after, or alongside, the history, or not read again
 *     after it                                                          -> N9
 *   the marked session's id replaced by the session the save goes to    -> N10
 *   a marked connection also sent as added, or added ones dropped       -> N11
 *   the second read's marks not used                                    -> TR1
 *   the first read's marks replaced by the second's                     -> TR2
 *   a failed second read taken as "not marked"                          -> TR3
 *   the two reads concatenated without removing repeats                 -> TR4
 *   the household turn decided by the second read's marks               -> TR5
 *   the summary switch not checked, or read with trimming or case
 *     folding, or anything appended to the prompt while it is unset     -> U1
 *   the summaries merged into the memory block, or put before the
 *     shared block, or read for connections other than this turn's      -> U2
 *   a turn that carried a summary saved through saveMessages            -> U3
 *   the summaries read outside the branch that adds the shared block
 *     (another kind of turn, a failed shared read, memory off)          -> U4
 *   an empty block appended when nothing is stored                      -> U5
 *   a failed summary read ending the turn, or logging its message       -> U6
 *   an error's message written by the retry helper's lines              -> retry-log
 *   a fake handing the route its fixture instead of a copy              -> fixture-copy
 *
 * WHAT THIS FILE DOES NOT PROVE
 * What the database function decides (chatSharedTurnSaveMigrationProbe and
 * live checks), what the shared read returns (chatSharedState.test.ts), or
 * what saveSharedTurn sends (aiMemorySaveSharedTurn.test.ts).
 */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SHARED_HEADING = "## What a household member shares with this user";
const NOTICE_HEADING = "## Household sharing";
const OWN_HEADING = "## What you can see this turn";

const LIST = {
  connections: [
    {
      ownerUserId: OWNER,
      connectionId: 7001,
      row: { access_token: "stored", item_id: "item-1", institution_name: "Heron Bank" },
    },
  ],
  firstNames: { [OWNER]: "Alex" } as Record<string, string | null>,
};

const READ = {
  state: {
    owners: [
      {
        firstName: "Alex",
        connections: [
          { institution: "Heron Bank", status: "active" as const, read: "read" as const },
          { institution: "Quokka CU", status: "active" as const, read: "not_read" as const },
        ],
        accounts: [
          {
            label: "Joint Checking",
            kind: "checking",
            balanceStatus: "known" as const,
            current: 1500,
            currency: "USD",
          },
        ],
      },
    ],
  },
  sources: [
    { ownerUserId: OWNER, connectionId: 7001 },
    { ownerUserId: OWNER, connectionId: 7002 },
  ],
};

type SaveStep = "ok" | "closed" | "ended" | "busy";
type Pair = { ownerUserId: string; connectionId: number };

const X: Pair = { ownerUserId: OWNER, connectionId: 7001 };
const Y: Pair = { ownerUserId: OWNER, connectionId: 7002 };
const Z: Pair = { ownerUserId: OWNER, connectionId: 7003 };

/**
 * A stored turn whose reply carried a figure from the shared bank. Frozen:
 * the route reverses the rows it is given in place, so a fake that handed
 * this array over instead of a copy would throw on every request.
 */
const HISTORY_WITH_FIGURES: readonly unknown[] = Object.freeze([
  {
    id: "m2",
    session_id: SESSION_A,
    user_id: USER_ID,
    role: "assistant",
    content: "Alex has $1,500.00 in Joint Checking at Heron Bank.",
    created_at: "2026-11-20T10:00:00.100Z",
    model: "m",
  },
  {
    id: "m1",
    session_id: SESSION_A,
    user_id: USER_ID,
    role: "user",
    content: "How much does my partner have?",
    created_at: "2026-11-20T10:00:00.000Z",
    model: null,
  },
]);

const state = {
  memory: true,
  list: LIST as typeof LIST | "fail",
  read: READ as typeof READ | "fail",
  /** The session's marks, as getSessionSharedSources answers them. */
  marked: [] as Pair[] | "fail",
  /**
   * When not empty, one answer per call of getSessionSharedSources, taken in
   * order, before `marked` is used: a pair list, "fail" (not retried), or an
   * Error the route's retry helper treats as transient.
   */
  markSteps: [] as Array<Pair[] | "fail" | Error>,
  /** The session's stored turns, newest first. */
  history: [] as readonly unknown[],
  sharedSaves: [] as SaveStep[],
  /** What the read of the user's shared summaries answers. */
  summaries: [] as Array<{ summary: string; created_at: string }> | "fail",
};

const seen = {
  /** The reads of shared summaries: the user and the connections asked for. */
  summaryReads: [] as Array<{ userId: string; sources: unknown }>,
  own: [] as Array<{ depth: string }>,
  lists: [] as string[],
  reads: [] as Array<{ userId: string; list: unknown }>,
  marks: [] as Array<[string, string]>,
  /** The order of the marks read and the history read. */
  order: [] as string[],
  saveMessages: [] as Array<{ sessionId: string; ids?: { user: string; assistant: string } }>,
  sharedSaves: [] as Array<{
    sessionId: string;
    userId: string;
    sources: unknown;
    ids: { user: string; assistant: string };
  }>,
  lookups: 0,
  sessionReads: 0,
};

function chain(result: { data: unknown; error: null }): unknown {
  const builder: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (onFulfilled: (v: unknown) => unknown, onRejected: (r: unknown) => unknown) =>
            Promise.resolve(result).then(onFulfilled, onRejected);
        }
        return () => builder;
      },
    }
  );
  return builder;
}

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
  isSupabaseAdminConfigured: () => true,
  isSupabaseConfigured: () => false,
}));

vi.mock("@/lib/llmCallLog", () => ({
  recordLlmCall: async () => undefined,
}));

vi.mock("@/lib/aiMemory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../aiMemory")>();
  return {
    SessionClosedError: actual.SessionClosedError,
    SharedSourceEndedError: actual.SharedSourceEndedError,
    SharedTurnBusyError: actual.SharedTurnBusyError,
    isSessionClosedError: actual.isSessionClosedError,
    isAiMemoryEnabled: () => state.memory,
    getOrCreateActiveSession: async () => {
      seen.sessionReads += 1;
      return { id: seen.sessionReads === 1 ? SESSION_A : SESSION_B };
    },
    getActiveSession: async () => ({ id: SESSION_A }),
    buildMemoryContext: async () => ({ facts: [], recentSummaries: [], activeSessionId: SESSION_A }),
    formatMemoryForPrompt: () => "",
    // Copies on every call: the route reverses the history in place, and the
    // fixtures must reach every test unchanged.
    getSessionMessages: async () => {
      seen.order.push("history");
      return state.history.slice();
    },
    getSessionSharedSources: async (sessionId: string, userId: string) => {
      seen.order.push("marks");
      seen.marks.push([sessionId, userId]);
      const step = state.markSteps.length > 0 ? state.markSteps.shift() : state.marked;
      if (step instanceof Error) throw step;
      if (step === "fail" || step === undefined) {
        throw new Error("mark read failed", { cause: { code: "PGRST301" } });
      }
      return step.slice();
    },
    saveMessages: async (
      sessionId: string,
      _userId: string,
      _pair: unknown,
      options?: { ids?: { user: string; assistant: string } }
    ) => {
      seen.saveMessages.push({ sessionId, ids: options?.ids });
      return {};
    },
    saveSharedTurn: async (
      sessionId: string,
      userId: string,
      _pair: unknown,
      sources: unknown,
      options: { ids: { user: string; assistant: string } }
    ) => {
      seen.sharedSaves.push({ sessionId, userId, sources, ids: options.ids });
      const step = state.sharedSaves.shift() ?? "ok";
      if (step === "closed") throw new actual.SessionClosedError();
      if (step === "ended") throw new actual.SharedSourceEndedError();
      if (step === "busy") throw new actual.SharedTurnBusyError();
    },
    findSavedTurn: async () => {
      seen.lookups += 1;
      return null;
    },
    // The switch and the block builder are the real ones; the read is faked.
    isSharedSummaryEnabled: actual.isSharedSummaryEnabled,
    formatSharedSummariesForPrompt: actual.formatSharedSummariesForPrompt,
    getSharedSummariesForSources: async (userId: string, sources: unknown) => {
      seen.summaryReads.push({ userId, sources });
      if (state.summaries === "fail") {
        throw new Error("summary read failed: Alex has $1,500.00", { cause: { code: "42501" } });
      }
      return state.summaries.slice();
    },
  };
});

vi.mock("@/lib/plaidChatState", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../plaidChatState")>();
  return {
    SharedChatReadError: actual.SharedChatReadError,
    getPlaidChatState: async (_userId: string, opts: { depth: string }) => {
      seen.own.push({ depth: opts.depth });
      return {
        depth: opts.depth,
        connected: true,
        connections: [
          opts.depth === "balances"
            ? { institution: "Own Bank", status: "active", read: "read" }
            : { institution: "Own Bank", status: "active" },
        ],
        accounts:
          opts.depth === "balances"
            ? [{ label: "Own Checking", kind: "checking", balanceStatus: "known", current: 20, currency: "USD" }]
            : undefined,
      };
    },
    listSharedForChat: async (userId: string) => {
      seen.lists.push(userId);
      if (state.list === "fail") throw new actual.SharedChatReadError("list", "42501");
      return state.list;
    },
    readSharedForChat: async (userId: string, list: unknown) => {
      seen.reads.push({ userId, list });
      if (state.read === "fail") throw new actual.SharedChatReadError("recheck", "57014");
      return state.read;
    },
  };
});

let bodies: string[] = [];
let infoLines: unknown[][] = [];
let warnLines: unknown[][] = [];
let errorLines: unknown[][] = [];
let POST: typeof import("../../app/api/chat/route").POST;

beforeAll(async () => {
  ({ POST } = await import("../../app/api/chat/route"));
});

beforeEach(() => {
  state.memory = true;
  state.list = LIST;
  state.read = READ;
  state.marked = [];
  state.markSteps = [];
  state.history = [];
  state.sharedSaves = [];
  state.summaries = [];
  seen.summaryReads = [];
  seen.own = [];
  seen.lists = [];
  seen.reads = [];
  seen.marks = [];
  seen.order = [];
  seen.saveMessages = [];
  seen.sharedSaves = [];
  seen.lookups = 0;
  seen.sessionReads = 0;
  bodies = [];
  infoLines = [];
  warnLines = [];
  errorLines = [];
  vi.stubEnv("OPENROUTER_API_KEY", "sk-test-fake");
  vi.stubEnv("OPENROUTER_MODEL", "");
  vi.stubEnv("OPENROUTER_FALLBACK_MODEL", "");
  vi.stubEnv("OPENROUTER_SIMPLE_MODEL", "");
  vi.stubEnv("OPENROUTER_COMPLEX_MODEL", "");
  vi.stubEnv("AI_PLAID_STATE", "connection");
  vi.stubEnv("AI_SUPABASE_READ_ENABLED", "");
  vi.stubEnv("CHAT_USAGE_LIMIT_MODE", "");
  vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", "on");
  // Unset unless a test turns it on: the tests above the shared-summary
  // ones run as they did before that switch existed.
  vi.stubEnv("AI_SHARED_SUMMARY_STATE", undefined as unknown as string);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body);
      bodies.push(body);
      return new Response(
        JSON.stringify({
          id: "gen-1",
          model: (JSON.parse(body) as { model: string }).model,
          choices: [{ message: { content: "assistant reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    infoLines.push(args);
  });
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnLines.push(args);
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errorLines.push(args);
  });
  for (const method of ["log", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function post(text: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await POST(
    new Request("https://noor.test/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({ messages: [{ role: "user", content: text }] }),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function systemMessage(body: string): string {
  return (JSON.parse(body) as { messages: Array<{ role: string; content: string }> }).messages[0]
    .content;
}

function sharedLines(): unknown[][] {
  return infoLines.filter((args) => String(args[0]).indexOf("[chat-shared]") === 0);
}

const HOUSEHOLD = "Can my partner and I afford a bigger apartment?";
const GENERAL = "What is an index fund?";

async function bodyWithSwitch(value: string | undefined, text: string): Promise<string> {
  if (value === undefined) vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", undefined as unknown as string);
  else vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", value);
  bodies = [];
  expect((await post(text)).status).toBe(200);
  expect(bodies).toHaveLength(1);
  return bodies[0];
}

describe("the switch (T14)", () => {
  it.each(["", "off", "ON", " on", "on ", "true"])(
    "AI_HOUSEHOLD_SHARED_STATE=%j reads nothing shared and sends the request it sends unset",
    async (value) => {
      const unset = await bodyWithSwitch(undefined, HOUSEHOLD);
      const other = await bodyWithSwitch(value, HOUSEHOLD);
      expect(other).toBe(unset);
      expect(seen.lists).toEqual([]);
      expect(seen.reads).toEqual([]);
      // The session's marks are read whatever the switch says: twice per
      // request, with that request's session.
      expect(seen.marks).toEqual([
        [SESSION_A, USER_ID],
        [SESSION_A, USER_ID],
        [SESSION_B, USER_ID],
        [SESSION_B, USER_ID],
      ]);
      expect(seen.sharedSaves).toEqual([]);
      expect(seen.saveMessages).toHaveLength(2);
      expect(systemMessage(other)).not.toContain(SHARED_HEADING);
      expect(systemMessage(other)).not.toContain(NOTICE_HEADING);
      expect(sharedLines()).toEqual([]);
    }
  );
});

describe("nothing shared (T15)", () => {
  it.each([HOUSEHOLD, GENERAL, "hi", "What does Alex have?"])(
    "with the switch on and nothing shared, %j sends the request it sends with the switch unset",
    async (text) => {
      state.list = { connections: [], firstNames: {} };
      const unset = await bodyWithSwitch(undefined, text);
      const on = await bodyWithSwitch("on", text);
      expect(on).toBe(unset);
      // Not only equal to the unset request: neither shared-data section is
      // in it, whatever the unset request carries.
      expect(on).not.toContain(NOTICE_HEADING);
      expect(on).not.toContain("## What a household member shares");
      expect(seen.lists).toEqual([USER_ID]);
      expect(seen.reads).toEqual([]);
      // The session's marks are read whatever the switch says: twice per
      // request, with that request's session.
      expect(seen.marks).toEqual([
        [SESSION_A, USER_ID],
        [SESSION_A, USER_ID],
        [SESSION_B, USER_ID],
        [SESSION_B, USER_ID],
      ]);
      expect(seen.sharedSaves).toEqual([]);
    }
  );
});

describe("a household turn (T16, T18, T19)", () => {
  it("T16 reads the user's balances and the shared data, and adds the shared block after the user's own", async () => {
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(seen.own).toEqual([{ depth: "balances" }]);
    expect(seen.reads).toEqual([{ userId: USER_ID, list: LIST }]);
    const system = systemMessage(bodies[0]);
    const own = system.indexOf(OWN_HEADING);
    const shared = system.indexOf(SHARED_HEADING);
    expect(own).toBeGreaterThan(-1);
    expect(shared).toBeGreaterThan(own);
    expect(system).toContain("Shared by Alex:");
    expect(system).toContain("- Joint Checking (checking): balance $1,500.00 USD");
    expect(system).not.toContain(NOTICE_HEADING);
  });

  it("T18 saves through saveSharedTurn only, with ids the route chose", async () => {
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(res.json.sessionId).toBe(SESSION_A);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sessionId).toBe(SESSION_A);
    expect(seen.sharedSaves[0].userId).toBe(USER_ID);
    expect(seen.sharedSaves[0].ids.user).toMatch(UUID_V4);
    expect(seen.sharedSaves[0].ids.assistant).toMatch(UUID_V4);
  });

  it("T19 records every connection the block names, a bank not read included", async () => {
    await post(HOUSEHOLD);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: null,
      marked: [],
      added: READ.sources,
    });
  });

  it("the sharing member's first name alone makes a household turn", async () => {
    await post("Does Alex have enough saved?");
    expect(seen.reads).toHaveLength(1);
    expect(seen.sharedSaves).toHaveLength(1);
  });

  it("writes one [chat-shared] line of counts and flags only", async () => {
    await post(HOUSEHOLD);
    expect(sharedLines()).toEqual([
      [
        "[chat-shared] listed=%d household=%s marked=%s allowed=%s sources=%d notice=%d",
        1,
        true,
        false,
        true,
        2,
        0,
      ],
    ]);
    const text = JSON.stringify([...infoLines, ...warnLines]);
    for (const fragment of ["Alex", "Heron", "Joint Checking", "1500", OWNER]) {
      expect(text).not.toContain(fragment);
    }
  });

  it("with memory off, the shared block is sent and nothing is saved", async () => {
    state.memory = false;
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(systemMessage(bodies[0])).toContain(SHARED_HEADING);
    expect(seen.marks).toEqual([]);
    expect(seen.sharedSaves).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
  });
});

describe("summaries of earlier conversations that carried shared data (U1 to U6)", () => {
  const SUMMARY_TAG = "<household_shared_memory>";
  const SUMMARIES = [
    { summary: "They agreed to save for a deposit.", created_at: "2026-11-27T10:00:00+00:00" },
    { summary: "They planned the rent split.", created_at: "2026-11-20T08:30:00+00:00" },
  ];

  async function bodyWithSummarySwitch(value: string | undefined, text: string): Promise<string> {
    vi.stubEnv("AI_SHARED_SUMMARY_STATE", value as unknown as string);
    bodies = [];
    expect((await post(text)).status).toBe(200);
    expect(bodies).toHaveLength(1);
    return bodies[0];
  }

  it("U1 with the switch unset, a household turn's system message ends with the shared block and no summary is read", async () => {
    state.summaries = SUMMARIES;
    const { buildSharedBankBlock } = await import("../plaidChatContext");
    const body = await bodyWithSummarySwitch(undefined, HOUSEHOLD);
    const system = systemMessage(body);
    // Nothing follows the shared block: the message ends with its bytes.
    const sharedBlock = buildSharedBankBlock(READ.state as never);
    expect(sharedBlock).toContain(SHARED_HEADING);
    expect(system.endsWith(sharedBlock)).toBe(true);
    expect(system).not.toContain(SUMMARY_TAG);
    expect(seen.summaryReads).toEqual([]);
    expect(sharedLines()).toHaveLength(1);
  });

  it.each(["", "off", "ON", " on", "on ", "true", "1"])(
    "U1 AI_SHARED_SUMMARY_STATE=%j sends, byte for byte, the request it sends unset, and reads no summary",
    async (value) => {
      state.summaries = SUMMARIES;
      const unset = await bodyWithSummarySwitch(undefined, HOUSEHOLD);
      const other = await bodyWithSummarySwitch(value, HOUSEHOLD);
      expect(other).toBe(unset);
      expect(seen.summaryReads).toEqual([]);
    }
  );

  it("U2 on, on a household turn: reads the user's summaries for this turn's connections and adds them in their own block after the shared block", async () => {
    state.summaries = SUMMARIES;
    const unset = systemMessage(await bodyWithSummarySwitch(undefined, HOUSEHOLD));
    const on = systemMessage(await bodyWithSummarySwitch("on", HOUSEHOLD));
    // Asked with the verified user and exactly the connections the shared
    // block names, the ones this turn is saved with.
    expect(seen.summaryReads).toEqual([{ userId: USER_ID, sources: READ.sources }]);
    // The message is the unset message with the block appended, nothing else.
    expect(on.startsWith(unset)).toBe(true);
    const added = on.slice(unset.length);
    expect(added).toContain(`${SUMMARY_TAG}\n## Summaries of earlier household conversations\n`);
    expect(added).toContain("- (2026-11-27) They agreed to save for a deposit.\n");
    expect(added).toContain("- (2026-11-20) They planned the rent split.\n");
    expect(added.endsWith("</household_shared_memory>")).toBe(true);
    expect(on.indexOf(SUMMARY_TAG)).toBeGreaterThan(on.indexOf(SHARED_HEADING));
    // Apart from the memory block: not inside <user_memory>.
    expect(added).not.toContain("<user_memory>");
    expect(added).not.toContain("</user_memory>");
  });

  it("U3 on: the turn that carried a summary is saved through saveSharedTurn with the shared block's connections", async () => {
    vi.stubEnv("AI_SHARED_SUMMARY_STATE", "on");
    state.summaries = SUMMARIES;
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: null,
      marked: [],
      added: READ.sources,
    });
    expect(seen.summaryReads[0].sources).toEqual(READ.sources);
  });

  it("U4 on: no summary is read on a turn that is not about the household, on a greeting, when the shared read failed, or with memory off", async () => {
    vi.stubEnv("AI_SHARED_SUMMARY_STATE", "on");
    state.summaries = SUMMARIES;

    await post(GENERAL);
    expect(systemMessage(bodies[0])).toContain(NOTICE_HEADING);

    await post("hi");

    state.read = "fail";
    await post(HOUSEHOLD);
    expect(systemMessage(bodies[2])).toContain(NOTICE_HEADING);
    state.read = READ;

    state.memory = false;
    await post(HOUSEHOLD);
    expect(systemMessage(bodies[3])).toContain(SHARED_HEADING);

    expect(bodies).toHaveLength(4);
    expect(seen.summaryReads).toEqual([]);
    for (const body of bodies) expect(body).not.toContain(SUMMARY_TAG);
  });

  it("U5 on, nothing stored: the request is the one sent unset", async () => {
    state.summaries = [];
    const unset = await bodyWithSummarySwitch(undefined, HOUSEHOLD);
    const on = await bodyWithSummarySwitch("on", HOUSEHOLD);
    expect(on).toBe(unset);
    expect(seen.summaryReads).toHaveLength(1);
  });

  it("U6 on: a failed read of the summaries adds nothing, the turn goes on and is saved, and the log carries a code only", async () => {
    state.summaries = "fail";
    const unset = await bodyWithSummarySwitch(undefined, HOUSEHOLD);
    seen.sharedSaves = [];
    const on = await bodyWithSummarySwitch("on", HOUSEHOLD);
    expect(on).toBe(unset);
    expect(seen.sharedSaves).toHaveLength(1);
    const failed = warnLines.filter(
      (args) => String(args[0]).indexOf("[chat-shared] outcome=summary_read_failed") === 0
    );
    expect(failed).toEqual([["[chat-shared] outcome=summary_read_failed code=%s", "42501"]]);
    const text = JSON.stringify([...infoLines, ...warnLines, ...errorLines]);
    expect(text).not.toContain("summary read failed");
    expect(text).not.toContain("1,500");
  });

  it("U2 on: writes one line with the number of summaries added, and nothing of their text", async () => {
    vi.stubEnv("AI_SHARED_SUMMARY_STATE", "on");
    state.summaries = SUMMARIES;
    await post(HOUSEHOLD);
    expect(
      infoLines.filter((args) => String(args[0]).indexOf("[chat-shared] summaries=") === 0)
    ).toEqual([["[chat-shared] summaries=%d", 2]]);
    const text = JSON.stringify([...infoLines, ...warnLines]);
    expect(text).not.toContain("deposit");
    expect(text).not.toContain("rent split");
  });
});

describe("a turn that is not about the household (T17)", () => {
  it("reads nothing shared, adds the one-line notice, saves as before, and counts the notice", async () => {
    const res = await post(GENERAL);
    expect(res.status).toBe(200);
    expect(seen.reads).toEqual([]);
    expect(seen.own).toEqual([{ depth: "connection" }]);
    const system = systemMessage(bodies[0]);
    expect(system).toContain(NOTICE_HEADING);
    expect(system).not.toContain(SHARED_HEADING);
    expect(system).not.toContain("Alex");
    expect(system).not.toContain("Heron");
    expect(seen.sharedSaves).toEqual([]);
    expect(seen.saveMessages).toHaveLength(1);
    const lines = sharedLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][lines[0].length - 1]).toBe(1);
  });

  it.each(["we need to save more", "can you tell us about budgets", "we're behind on rent"])(
    "%j alone is not about the household",
    async (text) => {
      await post(text);
      expect(seen.reads).toEqual([]);
      expect(systemMessage(bodies[0])).toContain(NOTICE_HEADING);
    }
  );
});

describe("saving when the save is refused (T20, T21, T22)", () => {
  it("T20 sharing that ended: 409 SHARED_DATA_ENDED, no reply, no lookup by id", async () => {
    state.sharedSaves = ["ended"];
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(409);
    expect(res.json).toEqual({
      error: "Could not save your conversation. Please try sending your message again.",
      code: "SHARED_DATA_ENDED",
    });
    expect(seen.lookups).toBe(0);
    expect(seen.sharedSaves).toHaveLength(1);
  });

  it("T21 a closed session: saved again through saveSharedTurn in the open session, same ids and sources", async () => {
    state.sharedSaves = ["closed", "ok"];
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(res.json.sessionId).toBe(SESSION_B);
    expect(seen.sharedSaves.map((s) => s.sessionId)).toEqual([SESSION_A, SESSION_B]);
    expect(seen.sharedSaves[1].ids).toEqual(seen.sharedSaves[0].ids);
    expect(seen.sharedSaves[1].sources).toEqual(seen.sharedSaves[0].sources);
    expect(seen.saveMessages).toEqual([]);
  });

  it("T22 busy twice (as saveSharedTurn reports it): 500 SAVE_FAILED with no lookup by id", async () => {
    state.sharedSaves = ["busy"];
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(500);
    expect(res.json).toEqual({
      error: "Could not save your conversation. Please try sending your message again.",
      code: "SAVE_FAILED",
    });
    expect(seen.lookups).toBe(0);
    expect(seen.sharedSaves).toHaveLength(1);
  });
});

describe("what closes the shared data (T23, T24)", () => {
  it("T23 AI_PLAID_STATE=off: nothing of the user's or the member's is read, and no notice", async () => {
    vi.stubEnv("AI_PLAID_STATE", "off");
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(seen.lists).toEqual([]);
    expect(seen.own).toEqual([]);
    expect(seen.reads).toEqual([]);
    const system = systemMessage(bodies[0]);
    expect(system).not.toContain(SHARED_HEADING);
    expect(system).not.toContain(NOTICE_HEADING);
    expect(sharedLines()).toEqual([]);
  });

  it("T24 a greeting reads nothing shared, even in a marked session, gets the notice, and is saved through saveSharedTurn", async () => {
    state.marked = [X];
    await post("hi");
    expect(seen.reads).toEqual([]);
    expect(seen.own).toEqual([{ depth: "connection" }]);
    expect(systemMessage(bodies[0])).toContain(NOTICE_HEADING);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });
});

describe("a session already marked (T25)", () => {
  it("is a household turn whatever the message says, and is saved through saveSharedTurn", async () => {
    state.marked = [X];
    await post(GENERAL);
    expect(seen.marks).toEqual([
      [SESSION_A, USER_ID],
      [SESSION_A, USER_ID],
    ]);
    expect(seen.reads).toHaveLength(1);
    expect(systemMessage(bodies[0])).toContain(SHARED_HEADING);
    expect(seen.sharedSaves).toHaveLength(1);
  });

  it("N5 a mark that cannot be read ends the request before the model: 503, nothing saved", async () => {
    state.marked = "fail";
    state.history = HISTORY_WITH_FIGURES;
    const res = await post(GENERAL);
    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "Memory system temporarily unavailable. Please try again.",
      code: "MEMORY_LOAD_FAILED",
    });
    expect(bodies).toEqual([]);
    expect(seen.order).toEqual(["marks"]);
    expect(seen.lists).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toEqual([]);
    expect(errorLines).toContainEqual([
      "[chat-shared] outcome=mark_read_failed name=%s code=%s",
      "Error",
      "PGRST301",
    ]);
  });
});

describe("failed reads of what is shared", () => {
  it("in a session not marked, a failed list adds nothing, not even the notice, and saves as before", async () => {
    state.marked = [];
    state.list = "fail";
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    const system = systemMessage(bodies[0]);
    expect(system).not.toContain(SHARED_HEADING);
    expect(system).not.toContain(NOTICE_HEADING);
    expect(seen.reads).toEqual([]);
    expect(seen.saveMessages).toHaveLength(1);
    expect(warnLines).toContainEqual(["[chat-shared] outcome=list_failed code=%s", "list:42501"]);
  });

  it("a failed read adds the notice instead of the block, the user's own block unchanged, and saves as before", async () => {
    state.read = "fail";
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    const system = systemMessage(bodies[0]);
    expect(system).toContain(OWN_HEADING);
    expect(system).toContain("Own Checking");
    expect(system).not.toContain(SHARED_HEADING);
    expect(system).toContain(NOTICE_HEADING);
    expect(seen.sharedSaves).toEqual([]);
    expect(seen.saveMessages).toHaveLength(1);
    expect(warnLines).toContainEqual(["[chat-shared] outcome=read_failed code=%s", "recheck:57014"]);
  });
});

describe("every turn of a marked session is saved through saveSharedTurn (N1-N11)", () => {
  const NOTHING_SHARED = { connections: [], firstNames: {} };

  it("N1 all sharing ended before the list: the history's figures still went to the model, and the save checks the marks", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    state.list = NOTHING_SHARED;
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    // The model was sent the stored figures.
    expect(bodies[0]).toContain("$1,500.00 in Joint Checking");
    expect(seen.reads).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("N2 the save answering that a mark is gone: 409 SHARED_DATA_ENDED, no reply, no lookup by id", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    state.list = NOTHING_SHARED;
    state.sharedSaves = ["ended"];
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("SHARED_DATA_ENDED");
    expect(res.json).not.toHaveProperty("message");
    expect(seen.lookups).toBe(0);
    expect(seen.saveMessages).toEqual([]);
  });

  it("N3 part of the sharing ended: every mark is checked, not only the connections the block still names", async () => {
    state.marked = [X, Y];
    state.history = HISTORY_WITH_FIGURES;
    state.read = { ...READ, sources: [Y] };
    await post(HOUSEHOLD);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X, Y],
      added: [],
    });
  });

  it("N4 a greeting in a marked session reads nothing shared and is still saved through saveSharedTurn", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    await post("thanks");
    expect(seen.reads).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("N6 a failed list in a marked session is still saved through saveSharedTurn", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    state.list = "fail";
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(seen.reads).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("N7 a failed read in a marked session adds the notice and is still saved through saveSharedTurn", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    state.read = "fail";
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(systemMessage(bodies[0])).toContain(NOTICE_HEADING);
    expect(systemMessage(bodies[0])).not.toContain(SHARED_HEADING);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("N8 with the switch off, a marked session's marks are still read and its turn saved through saveSharedTurn", async () => {
    vi.stubEnv("AI_HOUSEHOLD_SHARED_STATE", "off");
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    const res = await post(HOUSEHOLD);
    expect(res.status).toBe(200);
    expect(seen.marks).toEqual([
      [SESSION_A, USER_ID],
      [SESSION_A, USER_ID],
    ]);
    expect(seen.lists).toEqual([]);
    expect(seen.reads).toEqual([]);
    expect(systemMessage(bodies[0])).not.toContain(NOTICE_HEADING);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("N9 the marks are read before the session's history and again after it", async () => {
    state.marked = [X];
    await post(GENERAL);
    expect(seen.order).toEqual(["marks", "history", "marks"]);
  });

  it("N10 a session closed meanwhile: the second save checks the marks on the session they were read from", async () => {
    state.marked = [X];
    state.history = HISTORY_WITH_FIGURES;
    state.sharedSaves = ["closed", "ok"];
    const res = await post(GENERAL);
    expect(res.status).toBe(200);
    expect(res.json.sessionId).toBe(SESSION_B);
    expect(seen.sharedSaves.map((s) => s.sessionId)).toEqual([SESSION_A, SESSION_B]);
    for (const save of seen.sharedSaves) {
      expect((save.sources as { markedSessionId: string }).markedSessionId).toBe(SESSION_A);
    }
    expect(seen.sharedSaves[1].ids).toEqual(seen.sharedSaves[0].ids);
  });

  it("N11 a connection the prompt adds is checked as added only when it was not already marked", async () => {
    state.marked = [X];
    state.read = { ...READ, sources: [X, Z] };
    await post(HOUSEHOLD);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [Z],
    });
  });
});

describe("the marks read before and after the history, merged (TR1-TR5)", () => {
  it("TR1 a mark only the second read found is sent to the save as marked: saved through saveSharedTurn, not saveMessages", async () => {
    state.markSteps = [[], [Y]];
    state.history = HISTORY_WITH_FIGURES;
    const res = await post(GENERAL);
    expect(res.status).toBe(200);
    expect(seen.order).toEqual(["marks", "history", "marks"]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [Y],
      added: [],
    });
  });

  it("TR2 a mark the first read found and the second did not is still sent to the save as marked", async () => {
    state.markSteps = [[X], []];
    state.history = HISTORY_WITH_FIGURES;
    state.read = { ...READ, sources: [X] };
    await post(GENERAL);
    expect(seen.sharedSaves).toHaveLength(1);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X],
      added: [],
    });
  });

  it("TR3 a second read that fails ends the request before the model: 503, nothing saved", async () => {
    state.markSteps = [[X], "fail"];
    state.history = HISTORY_WITH_FIGURES;
    const res = await post(GENERAL);
    expect(res.status).toBe(503);
    expect(res.json).toEqual({
      error: "Memory system temporarily unavailable. Please try again.",
      code: "MEMORY_LOAD_FAILED",
    });
    expect(bodies).toEqual([]);
    expect(seen.order).toEqual(["marks", "history", "marks"]);
    expect(seen.lists).toEqual([]);
    expect(seen.saveMessages).toEqual([]);
    expect(seen.sharedSaves).toEqual([]);
    expect(errorLines).toContainEqual([
      "[chat-shared] outcome=mark_read_failed name=%s code=%s",
      "Error",
      "PGRST301",
    ]);
  });

  it("TR4 a pair both reads return is sent once, in the order first seen", async () => {
    state.markSteps = [[X], [Y, X]];
    await post(GENERAL);
    expect(seen.sharedSaves[0].sources).toEqual({
      markedSessionId: SESSION_A,
      marked: [X, Y],
      added: [],
    });
  });

  it("TR5 the household turn is decided by the first read: a mark only the second read found reads nothing shared", async () => {
    state.markSteps = [[], [Y]];
    await post(GENERAL);
    expect(seen.reads).toEqual([]);
    expect(systemMessage(bodies[0])).toContain(NOTICE_HEADING);
    expect(sharedLines()[0][3]).toBe(false);
    expect(seen.sharedSaves).toHaveLength(1);
  });
});

describe("the retry helper's log lines carry the error's name and code only (retry-log)", () => {
  const SENTINEL = "sentinel row content $4,321.57";
  const transient = (): Error => Object.assign(new Error(SENTINEL), { code: "08006" });

  it("a transient failure that recovers logs the retry by name and code", async () => {
    state.markSteps = [transient(), [], []];
    const res = await post(GENERAL);
    expect(res.status).toBe(200);
    expect(warnLines).toContainEqual([
      "[retry] %s: transient error, retrying once name=%s code=%s",
      "getSessionSharedSources",
      "Error",
      "08006",
    ]);
    expect(JSON.stringify([...infoLines, ...warnLines, ...errorLines])).not.toContain("sentinel");
  });

  it("a transient failure that fails again logs the failure by name and code, and answers 503", async () => {
    state.markSteps = [transient(), transient()];
    const res = await post(GENERAL);
    expect(res.status).toBe(503);
    expect(errorLines).toContainEqual([
      "[retry] %s: failed after retry name=%s code=%s",
      "getSessionSharedSources",
      "Error",
      "08006",
    ]);
    expect(JSON.stringify([...infoLines, ...warnLines, ...errorLines])).not.toContain("sentinel");
  });
});

describe("the fixtures reach every request unchanged (fixture-copy)", () => {
  it("the stored history is still newest first after a request", async () => {
    state.history = HISTORY_WITH_FIGURES;
    expect((await post(GENERAL)).status).toBe(200);
    expect((await post(GENERAL)).status).toBe(200);
    expect(HISTORY_WITH_FIGURES.map((row) => (row as { id: string }).id)).toEqual(["m2", "m1"]);
  });
});
