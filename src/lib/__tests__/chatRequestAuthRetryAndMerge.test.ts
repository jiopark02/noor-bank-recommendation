import { describe, it, expect } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { SessionReadResult } from "@/lib/supabase-browser";
import {
  CHAT_HISTORY_LOAD_FAILED_MESSAGE,
  CHAT_SIGN_IN_UNCONFIRMED_MESSAGE,
  chatHistoryFailureLogLine,
  historyNoticeStillApplies,
  mergeLoadedHistory,
  readChatHistory,
  resolveChatRequestAuth,
  type ChatHistoryFailure,
} from "@/lib/chatRequestAuth";
import { PROTECTED_SESSION_RETRY } from "@/lib/sessionFlow";

/**
 * Executes the chat's session retry, the failure reasons of a history read
 * and their console line, and how a loaded history is merged with messages
 * added while it was in flight. The hook's use of them is a source probe in
 * useChatRequestWiring.test.ts.
 */

const HOLD = { kind: "hold", message: CHAT_SIGN_IN_UNCONFIRMED_MESSAGE };
const TIMEOUT: SessionReadResult = {
  status: "unavailable",
  reason: "timeout",
  elapsedMs: 3000,
};

function sessionWith(token: string): SessionReadResult {
  return {
    status: "session",
    session: { access_token: token, user: { id: "u-1" } } as unknown as Session,
  };
}

function scripted(reads: Array<SessionReadResult | Error>) {
  const calls: Array<{ timeoutMs: number; attempt: number }> = [];
  const read = async (timeoutMs: number, attempt: number) => {
    calls.push({ timeoutMs, attempt });
    const next = reads[calls.length - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  return { read, calls };
}

function retryDeps(cancelled: () => boolean = () => false) {
  const slept: number[] = [];
  return {
    slept,
    retry: {
      plan: PROTECTED_SESSION_RETRY,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
      isCancelled: cancelled,
    },
  };
}

describe("resolveChatRequestAuth with the pages' retry plan", () => {
  // Red if: the retry is removed (one read again), or the decision after the
  // retry sends with an empty header.
  it("holds when every attempt ends without a session, after the whole plan", async () => {
    const { read, calls } = scripted([TIMEOUT, TIMEOUT, TIMEOUT]);
    const { retry, slept } = retryDeps();
    await expect(resolveChatRequestAuth(read, retry)).resolves.toEqual(HOLD);
    expect(calls).toEqual(
      PROTECTED_SESSION_RETRY.timeoutsMs.map((timeoutMs, i) => ({
        timeoutMs,
        attempt: i + 1,
      }))
    );
    expect(slept).toEqual([...PROTECTED_SESSION_RETRY.gapsMs]);
  });

  // Red if: a session that arrives on a later attempt is not used, or the
  // retry stops after the first unanswered read.
  it("sends with the token of a session that arrives within the retries", async () => {
    const { read, calls } = scripted([TIMEOUT, sessionWith("tok-late")]);
    const { retry } = retryDeps();
    await expect(resolveChatRequestAuth(read, retry)).resolves.toEqual({
      kind: "send",
      authorization: { Authorization: "Bearer tok-late" },
    });
    expect(calls.map((c) => c.attempt)).toEqual([1, 2]);
  });

  // Red if: a reader that throws ends the retries or sends.
  it("a reader that throws is retried like a read that did not answer", async () => {
    const { read, calls } = scripted([new Error("boom"), sessionWith("tok-2")]);
    const { retry } = retryDeps();
    await expect(resolveChatRequestAuth(read, retry)).resolves.toEqual({
      kind: "send",
      authorization: { Authorization: "Bearer tok-2" },
    });
    expect(calls).toHaveLength(2);
  });

  // Red if: a clean "none" is retried (it is an answer, not a delay).
  it("a clean none holds at once, without retrying", async () => {
    const { read, calls } = scripted([{ status: "none" }]);
    const { retry, slept } = retryDeps();
    await expect(resolveChatRequestAuth(read, retry)).resolves.toEqual(HOLD);
    expect(calls).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  // Red if: cancelling (an unmount, a superseded read) does not stop the
  // attempts, or a cancelled read sends.
  it("starts no further attempt once cancelled, and holds", async () => {
    const { read, calls } = scripted([TIMEOUT, sessionWith("never")]);
    const { retry } = retryDeps(() => true);
    await expect(resolveChatRequestAuth(read, retry)).resolves.toEqual(HOLD);
    expect(calls).toHaveLength(1);
  });

  it("the plan's worst case is the sum of its timeouts and gaps", () => {
    const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
    expect(
      sum(PROTECTED_SESSION_RETRY.timeoutsMs) + sum(PROTECTED_SESSION_RETRY.gapsMs)
    ).toBe(10500);
  });
});

describe("history failure reasons and the console line", () => {
  async function failureOf(
    fetchHistory: Parameters<typeof readChatHistory>[0]
  ): Promise<ChatHistoryFailure[]> {
    const seen: ChatHistoryFailure[] = [];
    const outcome = await readChatHistory(fetchHistory, (f) => seen.push(f));
    expect(outcome).toEqual({
      kind: "failed",
      message: CHAT_HISTORY_LOAD_FAILED_MESSAGE,
    });
    return seen;
  }

  // Red if: a reason is misfiled (a status logged as network, say) or
  // reported more than once.
  it("names the status, a body that is not JSON, a body of the wrong shape and a network failure", async () => {
    await expect(
      failureOf(async () => ({ status: 503, body: async () => ({}) }))
    ).resolves.toEqual([{ kind: "status", status: 503 }]);
    await expect(
      failureOf(async () => ({
        status: 200,
        body: () => Promise.reject(new SyntaxError("Unexpected token <")),
      }))
    ).resolves.toEqual([{ kind: "not-json" }]);
    await expect(
      failureOf(async () => ({ status: 200, body: async () => ({ messages: 1 }) }))
    ).resolves.toEqual([{ kind: "shape" }]);
    await expect(
      failureOf(() => Promise.reject(new TypeError("Failed to fetch")))
    ).resolves.toEqual([{ kind: "network" }]);
  });

  it("a loaded history reports no failure", async () => {
    const seen: ChatHistoryFailure[] = [];
    await readChatHistory(
      async () => ({ status: 200, body: async () => ({ messages: [] }) }),
      (f) => seen.push(f)
    );
    expect(seen).toEqual([]);
  });

  // Red if: the line carries the body, a token, a header or the error's text.
  it("the line carries the kind and the status only, never the body, a token or a header", async () => {
    const secretBody = {
      error: "Bearer tok-secret Authorization user@example.com",
      messages: "nope",
    };
    const lines: string[] = [];
    const log = (f: ChatHistoryFailure) => lines.push(chatHistoryFailureLogLine(f));
    await readChatHistory(
      async () => ({ status: 500, body: async () => secretBody }),
      log
    );
    await readChatHistory(async () => ({ status: 200, body: async () => secretBody }), log);
    await readChatHistory(
      async () => ({
        status: 200,
        body: () => Promise.reject(new SyntaxError("Bearer tok-secret")),
      }),
      log
    );
    await readChatHistory(
      () => Promise.reject(new TypeError("Authorization: Bearer tok-secret")),
      log
    );
    expect(lines).toEqual([
      "[chat] history load failed reason=status status=500",
      "[chat] history load failed reason=shape",
      "[chat] history load failed reason=not-json",
      "[chat] history load failed reason=network",
    ]);
    for (const line of lines) {
      expect(line).not.toMatch(/Bearer|tok-secret|Authorization|@/);
    }
  });

  it("a status that is not an integer is logged as invalid", () => {
    expect(chatHistoryFailureLogLine({ kind: "status", status: Number.NaN })).toBe(
      "[chat] history load failed reason=status status=invalid"
    );
  });
});

describe("mergeLoadedHistory", () => {
  const row = (id: string, content = id) => ({ id, content });

  // Red if: the loaded rows replace the whole list (the old behaviour), so a
  // bubble added while the read was in flight, the crisis notice included,
  // disappears.
  it("keeps messages added while the read was in flight, the crisis notice included, after the loaded rows", () => {
    const loaded = [row("s1"), row("s2")];
    const current = [
      row("local-user"),
      row("local-crisis", "crisis notice"),
      row("local-answer"),
    ];
    expect(mergeLoadedHistory(loaded, current, new Set())).toEqual([
      row("s1"),
      row("s2"),
      row("local-user"),
      row("local-crisis", "crisis notice"),
      row("local-answer"),
    ]);
  });

  // Red if: messages already on screen when the read started are kept beside
  // the loaded rows that replace them.
  it("replaces the messages that were on screen when the read started", () => {
    const current = [row("old-1"), row("old-2"), row("new-1")];
    expect(
      mergeLoadedHistory([row("s1")], current, new Set(["old-1", "old-2"]))
    ).toEqual([row("s1"), row("new-1")]);
  });

  it("does not draw a message twice when the loaded rows carry its id", () => {
    expect(
      mergeLoadedHistory([row("s1")], [row("s1"), row("n1")], new Set())
    ).toEqual([row("s1"), row("n1")]);
  });

  it("an empty history keeps everything added since", () => {
    expect(mergeLoadedHistory([], [row("n1")], new Set())).toEqual([row("n1")]);
  });
});

describe("historyNoticeStillApplies", () => {
  // Red if: a late history notice is shown after a send started since.
  it("only while no send has started since the read began", () => {
    expect(historyNoticeStillApplies(0, 0)).toBe(true);
    expect(historyNoticeStillApplies(0, 1)).toBe(false);
    expect(historyNoticeStillApplies(2, 3)).toBe(false);
  });
});
