import { describe, it, expect } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { SessionReadResult } from "@/lib/supabase-browser";
import {
  CHAT_HISTORY_LOAD_FAILED_MESSAGE,
  CHAT_SIGN_IN_UNCONFIRMED_MESSAGE,
  decideChatRequestAuth,
  readChatHistory,
  resolveChatRequestAuth,
} from "@/lib/chatRequestAuth";
import {
  buildBearerOnlyHeaders,
  buildJsonAuthorizedHeaders,
} from "@/lib/supabaseAuthHeaders";

/**
 * Executes the chat screen's request decisions. The hook's use of them is a
 * source probe in useChatRequestWiring.test.ts.
 *
 * Mutations that turn this red:
 * - a read that is not a session with a token sends (an empty header, say):
 *   the "holds" cases;
 * - a reader that throws is let through: "a reader that rejects holds";
 * - the header loses or changes the Bearer prefix: "sends the same headers";
 * - a non-200 history read, or a 200 without a messages array, is loaded as
 *   an empty list (the old `setMessages([])`): the "failed" cases;
 * - either notice's wording changes: "the two notices, verbatim".
 */

function sessionWith(token: unknown): SessionReadResult {
  return {
    status: "session",
    session: { access_token: token, user: { id: "u-1" } } as unknown as Session,
  };
}

const HOLD = { kind: "hold", message: CHAT_SIGN_IN_UNCONFIRMED_MESSAGE };

describe("decideChatRequestAuth", () => {
  it("holds with no session", () => {
    expect(decideChatRequestAuth({ status: "none" })).toEqual(HOLD);
  });

  it.each(["timeout", "error", "not-configured"] as const)(
    "holds when the read did not answer (%s)",
    (reason) => {
      expect(
        decideChatRequestAuth({ status: "unavailable", reason, elapsedMs: 3 })
      ).toEqual(HOLD);
    }
  );

  it.each([[""], [undefined], [null], [42]])(
    "holds on a session without a usable token (%s)",
    (token) => {
      expect(decideChatRequestAuth(sessionWith(token))).toEqual(HOLD);
    }
  );

  it("sends the same headers as before when a session carries a token", () => {
    const auth = decideChatRequestAuth(sessionWith("tok-abc"));
    expect(auth).toEqual({
      kind: "send",
      authorization: { Authorization: "Bearer tok-abc" },
    });
    if (auth.kind !== "send") throw new Error("expected send");
    // The request builders the hook uses produce exactly what they produced
    // from the old header helper's `{ Authorization: "Bearer <token>" }`.
    expect(buildJsonAuthorizedHeaders(auth.authorization)).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer tok-abc",
    });
    expect(buildBearerOnlyHeaders(auth.authorization)).toEqual({
      Authorization: "Bearer tok-abc",
    });
  });

  it("never answers anything but send or hold (no sign-out decision)", () => {
    const reads: SessionReadResult[] = [
      { status: "none" },
      { status: "unavailable", reason: "timeout", elapsedMs: 1 },
      sessionWith(""),
      sessionWith("t"),
    ];
    for (const read of reads) {
      expect(["send", "hold"]).toContain(decideChatRequestAuth(read).kind);
    }
  });
});

describe("resolveChatRequestAuth", () => {
  it("a reader that rejects holds", async () => {
    await expect(
      resolveChatRequestAuth(() => Promise.reject(new Error("boom")))
    ).resolves.toEqual(HOLD);
  });

  it("a reader that throws synchronously holds", async () => {
    await expect(
      resolveChatRequestAuth(() => {
        throw new Error("boom");
      })
    ).resolves.toEqual(HOLD);
  });

  it("a timed-out read holds", async () => {
    await expect(
      resolveChatRequestAuth(async () => ({
        status: "unavailable",
        reason: "timeout",
        elapsedMs: 3000,
      }))
    ).resolves.toEqual(HOLD);
  });

  it("no session holds", async () => {
    await expect(
      resolveChatRequestAuth(async () => ({ status: "none" }))
    ).resolves.toEqual(HOLD);
  });

  it("a session sends with its token", async () => {
    await expect(
      resolveChatRequestAuth(async () => sessionWith("tok-1"))
    ).resolves.toEqual({
      kind: "send",
      authorization: { Authorization: "Bearer tok-1" },
    });
  });
});

describe("readChatHistory", () => {
  const FAILED = { kind: "failed", message: CHAT_HISTORY_LOAD_FAILED_MESSAGE };

  function answer(status: number, body: unknown) {
    return async () => ({ status, body: async () => body });
  }

  it("loads the rows of a 200 with a messages array", async () => {
    const rows = [{ id: "a", role: "user", content: "hi" }];
    await expect(readChatHistory(answer(200, { messages: rows }))).resolves.toEqual({
      kind: "loaded",
      rows,
    });
  });

  it("an empty conversation is a 200 with an empty array", async () => {
    await expect(readChatHistory(answer(200, { messages: [] }))).resolves.toEqual({
      kind: "loaded",
      rows: [],
    });
  });

  it.each([401, 500, 503, 201, 204])("a %s fails without reading the body", async (status) => {
    let bodyRead = false;
    const outcome = await readChatHistory(async () => ({
      status,
      body: async () => {
        bodyRead = true;
        return { messages: [{ id: "x" }] };
      },
    }));
    expect(outcome).toEqual(FAILED);
    expect(bodyRead).toBe(false);
  });

  it.each([
    [{}],
    [{ messages: "nope" }],
    [{ messages: null }],
    [null],
    [[]],
    ["text"],
  ])("a 200 without a messages array fails (%j)", async (body) => {
    await expect(readChatHistory(answer(200, body))).resolves.toEqual(FAILED);
  });

  it("a body that is not JSON fails", async () => {
    await expect(
      readChatHistory(async () => ({
        status: 200,
        body: () => Promise.reject(new SyntaxError("Unexpected token")),
      }))
    ).resolves.toEqual(FAILED);
  });

  it("a request that throws fails", async () => {
    await expect(
      readChatHistory(() => Promise.reject(new TypeError("Failed to fetch")))
    ).resolves.toEqual(FAILED);
  });
});

describe("the two notices, verbatim", () => {
  it("the held-request notice", () => {
    expect(CHAT_SIGN_IN_UNCONFIRMED_MESSAGE).toBe(
      "We couldn't confirm your sign-in. Please reload the page and try again."
    );
  });

  it("the history-failure notice", () => {
    expect(CHAT_HISTORY_LOAD_FAILED_MESSAGE).toBe(
      "We couldn't load your earlier messages. Reload the page to try again."
    );
  });
});
