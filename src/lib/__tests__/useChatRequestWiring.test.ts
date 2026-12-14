import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * useChat builds the /api/chat request through buildChatRequestMessages and
 * sends the messages and the browser's time zone, nothing else.
 *
 * ⚠️ A SOURCE PROBE, NOT AN EXECUTED TEST. There is no React test setup, so
 * nothing here runs the hook. What executes is chatInputLimits.test.ts, which
 * runs buildChatRequestMessages itself, and bankSummaryView.test.ts, which
 * runs browserTimeZone. This file only proves the hook calls them and that
 * the request body names no field other than messages and timeZone.
 *
 * Mutation that turns "the only fetch with a body ..." red: the time zone
 * left out of the body, read some other way than browserTimeZone(), or read
 * more than once.
 *
 * The session decision and the history outcome execute in
 * chatRequestAuth.test.ts; the tests below only prove the hook holds both
 * requests on that decision and keeps its list on a failed history read.
 */

const source = readFileSync(
  fileURLToPath(new URL("../../hooks/useChat.ts", import.meta.url)),
  "utf8"
).replace(/\r\n?/g, "\n");

function occurrences(needle: string): number {
  return source.split(needle).length - 1;
}

// The text from `start` up to the next `endAnchor`. Throws when either is
// missing, so a moved anchor fails loudly instead of widening the region to
// the end of the file.
function region(start: number, endAnchor: string): string {
  if (start < 0) {
    throw new Error("the start anchor was not found; re-point these anchors.");
  }
  const end = source.indexOf(endAnchor, start);
  if (end < 0) {
    throw new Error(
      `could not find \`${endAnchor}\` after the start anchor; re-point these anchors.`
    );
  }
  return source.slice(start, end);
}

const READ_AUTH = "const auth = await resolveChatRequestAuth(";
const HOLD_IF = 'if (auth.kind === "hold") {';

describe("useChat request wiring", () => {
  it("builds the messages through buildChatRequestMessages, once", () => {
    expect(occurrences("buildChatRequestMessages(messages, userMessage)")).toBe(1);
    expect(occurrences("[...messages, userMessage]")).toBe(0);
  });

  it("the only fetch with a body sends { messages, timeZone } from browserTimeZone(), and no userContext", () => {
    expect(occurrences("body: JSON.stringify(")).toBe(1);
    const bodyExpression =
      region(source.indexOf("body: JSON.stringify("), "})") + "})";
    expect(bodyExpression.replace(/\s+/g, " ")).toBe(
      "body: JSON.stringify({ messages: apiMessages, timeZone, })"
    );
    // The zone is the dashboard's, read once, before the request is sent.
    expect(occurrences("browserTimeZone()")).toBe(1);
    expect(occurrences("const timeZone = browserTimeZone();")).toBe(1);
    expect(source).toContain('import { browserTimeZone } from "@/lib/bankSummaryView";');
    expect(source.indexOf("const timeZone = browserTimeZone();")).toBeLessThan(
      source.indexOf('fetch("/api/chat"')
    );
  });

  it("an over-long message returns before fetch", () => {
    const guard = source.indexOf("if (!apiMessages) {");
    const fetchCall = source.indexOf('fetch("/api/chat"');
    expect(guard).toBeGreaterThan(-1);
    expect(fetchCall).toBeGreaterThan(guard);
    const guardBody = region(guard, "\n      }\n");
    expect(guardBody).toContain("return;");
  });

  it("an over-long message releases the send lock and the loading state before it returns", () => {
    // The refusal returns outside the try/finally that normally resets both,
    // so it must reset them itself. Without isSendingRef.current = false every
    // later send in the tab is ignored by the guard at the top of sendMessage.
    const guard = source.indexOf("if (!apiMessages) {");
    const guardLines = region(guard, "\n      }\n")
      .split("\n")
      .map((line) => line.trim());
    const returnAt = guardLines.indexOf("return;");
    const unlockAt = guardLines.indexOf("isSendingRef.current = false;");
    const loadingAt = guardLines.indexOf("setIsLoading(false);");
    expect(returnAt).toBeGreaterThan(-1);
    expect(unlockAt).toBeGreaterThan(-1);
    expect(loadingAt).toBeGreaterThan(-1);
    expect(unlockAt).toBeLessThan(returnAt);
    expect(loadingAt).toBeLessThan(returnAt);
  });

  it("a usage-limit refusal shows the server's text in the bubble, not the generic retry text", () => {
    // The generic "try again in a moment" is wrong for the 24-hour and 30-day
    // limits, so on USAGE_LIMIT_REACHED the bubble carries the route's text,
    // which names the window. Every other error keeps the generic text.
    const notOk = source.indexOf("if (!response.ok) {");
    expect(notOk).toBeGreaterThan(-1);
    const notOkBody = region(notOk, "\n        }\n");
    expect(notOkBody).toContain(
      'if (data.code === "USAGE_LIMIT_REACHED" && serverMessage) {'
    );
    expect(notOkBody).toContain("usageLimitMessage = serverMessage;");
    expect(occurrences("usageLimitMessage = ")).toBe(1);
    expect(occurrences("let usageLimitMessage: string | null = null;")).toBe(1);

    // The send's own catch: the first one after the response check.
    const catchAt = source.indexOf("} catch (err) {", notOk);
    expect(catchAt).toBeGreaterThan(notOk);
    const catchBody = region(catchAt, "} finally {");
    expect(catchBody.replace(/\s+/g, " ")).toContain(
      'content: usageLimitMessage ?? "Sorry, there was an error generating a response. Please try again in a moment.",'
    );
  });

  it("an error response's crisisNotice is shown as a bubble before the error bubble", () => {
    const notOk = source.indexOf("if (!response.ok) {");
    const notOkBody = region(notOk, "\n        }\n");
    expect(notOkBody).toContain(
      'if (typeof data.crisisNotice === "string" && data.crisisNotice) {'
    );
    expect(notOkBody).toContain("crisisNoticeText = data.crisisNotice;");
    expect(occurrences("crisisNoticeText = ")).toBe(1);

    const catchAt = source.indexOf("} catch (err) {", notOk);
    const catchBody = region(catchAt, "} finally {");
    expect(catchBody).toContain("content: noticeText,");
    expect(catchBody).toContain(
      "setMessages((prev) => [...prev, ...noticeMessages, errorMessage]);"
    );
  });

  it("an error without a server notice falls back to the standard notice, detected locally", () => {
    // A response that is not JSON, a failed fetch, or a refusal before the
    // route parsed the body carries no crisisNotice. The server's notice wins
    // when there is one, so the two are never both shown.
    const notOk = source.indexOf("if (!response.ok) {");
    const catchAt = source.indexOf("} catch (err) {", notOk);
    const catchBody = region(catchAt, "} finally {");
    const flat = catchBody.replace(/\s+/g, " ");
    expect(flat).toContain(
      "const fallbackCrisis = crisisNoticeText ? null : detectCrisisSignal(userMessage.content);"
    );
    expect(flat).toContain(
      "const noticeText = crisisNoticeText ?? (fallbackCrisis ? CRISIS_NOTICES[fallbackCrisis].standard : null);"
    );
    expect(flat).toContain("const noticeMessages: ChatMessage[] = noticeText ?");
    // Three local detections: the over-long refusal, the held send, and this
    // fallback. The held send's is inside its hold block.
    expect(occurrences("detectCrisisSignal(userMessage.content)")).toBe(3);
    const sendRead = source.indexOf(READ_AUTH, source.indexOf("if (!apiMessages) {"));
    const heldBody = region(source.indexOf(HOLD_IF, sendRead), "\n      }\n");
    expect(heldBody).toContain(
      "const heldCrisis = detectCrisisSignal(userMessage.content);"
    );
  });

  it("an over-long message with a crisis signal shows the standard notice locally", () => {
    const guard = source.indexOf("if (!apiMessages) {");
    const guardBody = region(guard, "\n      }\n");
    expect(guardBody).toContain("detectCrisisSignal(userMessage.content)");
    expect(guardBody).toContain("content: CRISIS_NOTICES[localCrisis].standard,");
    expect(guardBody).toContain("setMessages((prev) => [...prev, noticeMessage]);");
    expect(guardBody.indexOf("detectCrisisSignal(")).toBeLessThan(guardBody.indexOf("return;"));
  });

  // Red if: either request takes its header from the helper that returns an
  // empty header on a missing session, or a request is built some other way
  // than from the decision's authorization.
  it("both requests take their header from the session decision, read before each fetch", () => {
    expect(source).not.toContain("getSupabaseBearerHeaders");
    expect(source).toContain('import { readSession } from "@/lib/supabase-browser";');
    expect(occurrences(READ_AUTH)).toBe(2);
    expect(occurrences("fetch(")).toBe(2);

    const historyRead = source.indexOf(READ_AUTH);
    const historyFetch = source.indexOf("fetch(`/api/chat`");
    expect(historyFetch).toBeGreaterThan(historyRead);
    expect(occurrences("const authorization = auth.authorization;")).toBe(1);
    expect(occurrences("headers: buildBearerOnlyHeaders(authorization),")).toBe(1);

    const sendRead = source.indexOf(READ_AUTH, historyRead + READ_AUTH.length);
    const sendFetch = source.indexOf('fetch("/api/chat"');
    expect(sendRead).toBeGreaterThan(source.indexOf("if (!apiMessages) {"));
    expect(sendFetch).toBeGreaterThan(sendRead);
    expect(occurrences("headers: buildJsonAuthorizedHeaders(auth.authorization),")).toBe(1);
  });

  // Red if: the history read goes out on a held decision, or a hold changes
  // the messages on screen.
  it("a held history read sets the notice and returns before its fetch", () => {
    const historyRead = source.indexOf(READ_AUTH);
    const holdAt = source.indexOf(HOLD_IF, historyRead);
    const heldBody = region(holdAt, "\n    }\n");
    expect(heldBody.replace(/\s+/g, " ")).toBe(
      'if (auth.kind === "hold") { setError(auth.message); return;'
    );
    expect(holdAt).toBeLessThan(source.indexOf("fetch(`/api/chat`"));
  });

  // Red if: a held send reaches fetch, keeps the send lock or the loading
  // state, or drops the local crisis notice.
  it("a held send sets the notice, releases the lock and returns before its fetch", () => {
    const sendRead = source.indexOf(READ_AUTH, source.indexOf("if (!apiMessages) {"));
    const holdAt = source.indexOf(HOLD_IF, sendRead);
    expect(holdAt).toBeGreaterThan(sendRead);
    expect(holdAt).toBeLessThan(source.indexOf('fetch("/api/chat"'));
    const lines = region(holdAt, "\n      }\n")
      .split("\n")
      .map((line) => line.trim());
    const returnAt = lines.indexOf("return;");
    expect(returnAt).toBeGreaterThan(-1);
    for (const line of [
      "const heldCrisis = detectCrisisSignal(userMessage.content);",
      "content: CRISIS_NOTICES[heldCrisis].standard,",
      "setMessages((prev) => [...prev, noticeMessage]);",
      "setError(auth.message);",
      "setIsLoading(false);",
      "isSendingRef.current = false;",
    ]) {
      const at = lines.indexOf(line);
      expect(at, line).toBeGreaterThan(-1);
      expect(at, line).toBeLessThan(returnAt);
    }
  });

  // Red if: the hook signs anyone out or navigates on a read it could not
  // confirm.
  it("the hook never signs out, clears auth state or navigates", () => {
    expect(source).not.toMatch(
      /signOut|runSignOut|clearLocalAuthState|useRouter|router\.|window\.location/
    );
  });

  // Red if: a failed history read empties the list again (the old
  // `setMessages([])`), or a failure leaves no notice.
  it("a failed history read keeps the list and shows the notice", () => {
    expect(source).not.toMatch(/setMessages\(\s*\[\s*\]\s*\)/);
    const failed = region(
      source.indexOf('if (history.kind === "failed") {'),
      "\n    }\n"
    );
    expect(failed).toContain("setError(history.message);");
    expect(failed).toContain("return;");
    expect(failed).not.toContain("setMessages");
  });

  // Red if: either read loses its own label, reads once with the default
  // budget again, or stops retrying under the pages' plan.
  it("each chat session read has its own label and retries under the pages' plan", () => {
    expect(source).not.toContain("readSession()");
    const historyRead = source.indexOf(READ_AUTH);
    const sendRead = source.indexOf(READ_AUTH, historyRead + READ_AUTH.length);
    const historyCall = region(historyRead, "\n    );\n").replace(/\s+/g, " ");
    const sendCall = region(sendRead, "\n      );\n").replace(/\s+/g, " ");
    expect(historyCall).toBe(
      'const auth = await resolveChatRequestAuth( (timeoutMs, attempt) => readSession(timeoutMs, "chat-history", attempt), { plan: PROTECTED_SESSION_RETRY, sleep: waitMs, isCancelled: () => !isCurrentLoad(), }'
    );
    expect(sendCall).toBe(
      'const auth = await resolveChatRequestAuth( (timeoutMs, attempt) => readSession(timeoutMs, "chat-send", attempt), { plan: PROTECTED_SESSION_RETRY, sleep: waitMs, isCancelled: () => !mountedRef.current, }'
    );
    expect(source).toContain(
      'import { PROTECTED_SESSION_RETRY, waitMs } from "@/lib/sessionFlow";'
    );
  });

  // Red if: a loaded history replaces the whole list again, so a message
  // added while the read was in flight (a crisis notice included) vanishes.
  it("a loaded history keeps the messages added while it was in flight", () => {
    expect(source).not.toContain("setMessages(formattedMessages)");
    expect(source.replace(/\s+/g, " ")).toContain(
      "setMessages((current) => mergeLoadedHistory(formattedMessages, current, idsAtStart) );"
    );
    const historyRead = source.indexOf(READ_AUTH);
    const idsAt = source.indexOf(
      "const idsAtStart = new Set(messagesRef.current.map((m) => m.id));"
    );
    expect(idsAt).toBeGreaterThan(-1);
    expect(idsAt).toBeLessThan(historyRead);
    expect(source.replace(/\s+/g, " ")).toContain(
      "useEffect(() => { messagesRef.current = messages; }, [messages]);"
    );
  });

  // Red if: a late or superseded history read changes state, or its notice
  // replaces the notice of a send that started after it.
  it("a late history read drops its notice once a send has started, and a superseded one changes nothing", () => {
    expect(occurrences("sendCountRef.current += 1;")).toBe(1);
    const lockAt = source.indexOf("isSendingRef.current = true;");
    const countAt = source.indexOf("sendCountRef.current += 1;");
    expect(countAt).toBeGreaterThan(lockAt);
    expect(countAt).toBeLessThan(source.indexOf("if (!apiMessages) {"));
    expect(source).toContain("const sendsAtStart = sendCountRef.current;");
    expect(source.indexOf("const sendsAtStart = sendCountRef.current;")).toBeLessThan(
      source.indexOf(READ_AUTH)
    );

    const historyRead = source.indexOf(READ_AUTH);
    const historyHold = source.indexOf(HOLD_IF, historyRead);
    const historyFetch = source.indexOf("fetch(`/api/chat`");
    const beforeHold = source.slice(historyRead, historyHold).replace(/\s+/g, " ");
    expect(beforeHold).toContain("if (!isCurrentLoad()) return;");
    expect(beforeHold).toContain(
      'const heldAfterSend = auth.kind === "hold" && !historyNoticeStillApplies(sendsAtStart, sendCountRef.current); if (heldAfterSend) return;'
    );

    const failedAt = source.indexOf('if (history.kind === "failed") {');
    const beforeFailed = source.slice(historyFetch, failedAt);
    expect(beforeFailed).toContain("if (!isCurrentLoad()) return;");
    const failed = region(failedAt, "\n    }\n").replace(/\s+/g, " ");
    expect(failed).toContain(
      "if (historyNoticeStillApplies(sendsAtStart, sendCountRef.current)) { setError(history.message); }"
    );
    expect(occurrences("mountedRef.current && historyLoadRef.current === load")).toBe(1);
  });

  // Red if: the hook logs anything but the failure line built from the
  // failure kind (a body, a token or a header, say).
  it("the only console line is the history failure line built from the failure kind", () => {
    expect(occurrences("console.")).toBe(1);
    expect(source).toContain(
      "(failure) => console.error(chatHistoryFailureLogLine(failure))"
    );
  });
});
