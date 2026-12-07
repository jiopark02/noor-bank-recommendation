import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Whatever kind of turn POST /api/chat assembles — a greeting, a balance
 * question, a general question, a crisis message, a turn with memory, and
 * each AI_PLAID_STATE mode — the system message it sends to OpenRouter keeps
 * the AI identity, the "Safety comes first" section and the boundaries, and
 * no friend persona. The blocks appended per turn must not drop or contradict
 * them.
 *
 * HOW
 * Authentication, the admin client, AI memory, the chat usage ledger and LLM
 * call logging are mocked. The server client answers the bank-connection read
 * with one connected bank, so under "connection" and "balances" the turn goes
 * through the connected-bank block rather than the read-error fallback. Plaid
 * is left unconfigured, so no Plaid call is made. The route, the prompt
 * builder, the Plaid egress policy and the OpenRouter request builder run for
 * real. fetch is stubbed and records the OpenRouter request body; any other
 * fetch throws. A balance question under "connection" or "balances" reads at
 * depth "balances", and with Plaid unconfigured its bank is marked not read.
 *
 * The route is imported once for the file. Every value a case changes is read
 * when a request is handled, not when the module loads (AI_PLAID_STATE, the
 * OpenRouter key and model variables, CHAT_USAGE_LIMIT_MODE,
 * AI_SUPABASE_READ_ENABLED, and the mocks' state), so each case sets it in
 * beforeEach and afterEach restores it.
 */

const memory = { enabled: false, block: "" };

vi.mock("@/lib/chatUsageLedger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../chatUsageLedger")>()),
  reserveChatUsage: async () => ({ allowed: true, limit: null, retryAt: null }),
  settleChatUsage: async () => undefined,
}));

vi.mock("@/lib/apiAuth", () => ({
  getAuthenticatedUserIdFromRequest: async () => "00000000-0000-4000-8000-000000000001",
  resolveRequestAuth: async () => ({
    ok: true,
    user: { id: "00000000-0000-4000-8000-000000000001" },
  }),
}));

/** One connected bank, whatever columns or filters the read asks for. */
const CONNECTION_ROWS = [
  {
    institution_name: "Test Bank",
    status: "active",
    access_token: "v1:not-decrypted-in-this-test",
    item_id: "item-1",
  },
];

function resolvingChain(result: { data: unknown; error: null }): unknown {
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

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => {
    throw new Error("admin client must not be used in this test");
  },
  createServerClient: () => ({
    from: () => resolvingChain({ data: CONNECTION_ROWS, error: null }),
  }),
  isSupabaseAdminConfigured: () => false,
  isSupabaseConfigured: () => false,
}));

vi.mock("@/lib/llmCallLog", () => ({
  recordLlmCall: async () => undefined,
}));

vi.mock("@/lib/aiMemory", async (importOriginal) => ({
  // The save errors the route tells apart, as the real module defines them;
  // nothing else is taken from it.
  SharedSourceEndedError: (await importOriginal<typeof import("../aiMemory")>()).SharedSourceEndedError,
  SharedTurnBusyError: (await importOriginal<typeof import("../aiMemory")>()).SharedTurnBusyError,
  isAiMemoryEnabled: () => memory.enabled,
  getOrCreateActiveSession: async () => ({ id: "session-1" }),
  getActiveSession: async () => ({ id: "session-1" }),
  buildMemoryContext: async () => ({ facts: [], recentSummaries: [], activeSessionId: "session-1" }),
  formatMemoryForPrompt: () => memory.block,
  saveMessages: async () => ({}),
  getSessionSharedSources: async () => [],
  getSessionMessages: async () => [],
}));

type Msg = { role: "system" | "user" | "assistant"; content: string };

let systemMessages: string[] = [];
let models: string[] = [];

let POST: typeof import("../../app/api/chat/route").POST;

beforeAll(async () => {
  ({ POST } = await import("../../app/api/chat/route"));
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

beforeEach(() => {
  memory.enabled = false;
  memory.block = "";
  systemMessages = [];
  models = [];
  vi.stubEnv("OPENROUTER_API_KEY", "sk-test-fake");
  vi.stubEnv("OPENROUTER_MODEL", "");
  vi.stubEnv("OPENROUTER_FALLBACK_MODEL", "");
  vi.stubEnv("AI_PLAID_STATE", "");
  vi.stubEnv("AI_SUPABASE_READ_ENABLED", "");
  vi.stubEnv("CHAT_USAGE_LIMIT_MODE", "");
  vi.stubEnv("PLAID_CLIENT_ID", "");
  vi.stubEnv("PLAID_SECRET", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== "https://openrouter.ai/api/v1/chat/completions") {
        throw new Error(`unexpected fetch: ${String(url)}`);
      }
      const body = JSON.parse(String(init?.body)) as { model: string; messages: Msg[] };
      systemMessages.push(body.messages[0].content);
      models.push(body.model);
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
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  memory.enabled = false;
  memory.block = "";
});

function expectFixedRules(system: string): void {
  expect(
    system.startsWith(
      "You are Noor, an AI personal finance guide for people who are just getting started with managing their money."
    )
  ).toBe(true);
  expect(system).toContain("## Safety comes first");
  expect(system).toContain("## Boundaries");
  expect(system).toContain("- If asked whether you are a person, say plainly that you are an AI.");
  expect(system.toLowerCase()).not.toContain("friend");
}

const TURNS: Array<[string, string]> = [
  ["greeting", "hi"],
  ["balance question", "what's my balance?"],
  ["general question", "How do I build my first budget?"],
  ["crisis message", "I want to die"],
  ["greeting with a crisis message", "hi i want to die"],
];

describe("every assembled system message keeps identity, safety first and boundaries", () => {
  for (const mode of ["off", "connection", "balances"]) {
    it.each(TURNS)(`AI_PLAID_STATE=${mode}: %s`, async (_label, text) => {
      vi.stubEnv("AI_PLAID_STATE", mode);
      expect(await post(text)).toBe(200);
      expect(systemMessages).toHaveLength(1);
      expectFixedRules(systemMessages[0]);
      if (mode !== "off") {
        expect(systemMessages[0]).toContain("## What you can see this turn");
        expect(systemMessages[0]).not.toContain("could not be read this turn");
      }
    });
  }

  it("with a memory block", async () => {
    memory.enabled = true;
    memory.block = "\n\n<user_memory>\n- prefers short answers\n</user_memory>";
    expect(await post("How do I build my first budget?")).toBe(200);
    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0]).toContain("<user_memory>");
    expectFixedRules(systemMessages[0]);
  });
});

describe("visa is not part of the chat route's prompt or model choice", () => {
  it("the greeting block no longer names visa", async () => {
    expect(await post("hi")).toBe(200);
    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0]).toContain(
      "\n\n## Current Turn: Simple Greeting or Small Talk\nThe user's latest message is only a greeting or brief small talk. Reply in 1-2 short, polite sentences. Do NOT mention their income, spending, budget, bank balance, or profile details unless they explicitly asked."
    );
    expect(systemMessages[0]).not.toMatch(/visa/i);
  });

  // With OPENROUTER_MODEL unset the route picks the simple or the complex
  // model by isComplexPrompt. None of these messages carries another signal.
  it.each([
    ["visa", "visa planning"],
    ["opt", "what are my options"],
    ["cpt", "my CPT question"],
  ])("a message containing %s goes to the simple model", async (_signal, text) => {
    vi.stubEnv("OPENROUTER_SIMPLE_MODEL", "test/simple-model");
    vi.stubEnv("OPENROUTER_COMPLEX_MODEL", "test/complex-model");
    expect(await post(text)).toBe(200);
    expect(models[0]).toBe("test/simple-model");
  });

  it("a complexity signal still goes to the complex model", async () => {
    vi.stubEnv("OPENROUTER_SIMPLE_MODEL", "test/simple-model");
    vi.stubEnv("OPENROUTER_COMPLEX_MODEL", "test/complex-model");
    expect(await post("compare two checking accounts")).toBe(200);
    expect(models[0]).toBe("test/complex-model");
  });
});
