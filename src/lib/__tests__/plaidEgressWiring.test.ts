import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * The chat route reads the user's own fresh bank data in one place,
 * getPlaidChatState. That read must sit inside the branch of the
 * capability-scaffold decision, so a decision that denies (every channel
 * under AI_PLAID_STATE=off) means the read never happens and nothing from it
 * reaches the prompt. The balance-keyword decision reads nothing itself: it
 * only raises that read's depth, inside the same branch. The financial
 * analysis channel is evaluated and logged with no read and no branch behind
 * it. The banks another household member shares are read in one place too,
 * readSharedForChat, inside the same branch and only when the
 * household-shared decision allows. The figures the finance engine computes
 * from the user's own banks have one read as well, getOwnAggregatesForChat:
 * started inside the branch of the financial-aggregates decision, after
 * authentication and the usage reservation, cancelled when the request ends,
 * and put in the prompt only inside the capability-scaffold branch.
 *
 * ⚠️ A SOURCE PROBE, NOT AN EXECUTED TEST. The decisions themselves are
 * executed in plaidEgressPolicy.test.ts, and the depth they lead to in
 * plaidChatContext.test.ts (resolvePlaidChatDepth).
 *
 * The route takes one value from the bank adapter itself, resolveToday, for
 * the request's calendar date; everything else of the adapter, the engine
 * included, is reached through plaidChatState.
 *
 * Mutations and the test each one turns red:
 *   the route takes a value from the adapter besides resolveToday
 *                                   -> "takes one value from the adapter, resolveToday, ..."
 */

const CHAT = readFileSync(
  fileURLToPath(new URL("../../app/api/chat/route.ts", import.meta.url)),
  "utf8"
).replace(/\r\n?/g, "\n");

const ADAPTER = readFileSync(
  fileURLToPath(new URL("../plaidEngineAdapter.ts", import.meta.url)),
  "utf8"
).replace(/\r\n?/g, "\n");

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** From `    if (<decision>.allowed) {` to its closing brace at the same indent. */
function allowedBranch(decision: string): string {
  const open = `\n    if (${decision}.allowed) {\n`;
  const start = CHAT.indexOf(open);
  expect(start, `${decision} branch not found`).toBeGreaterThan(-1);
  const end = CHAT.indexOf("\n    }\n", start + open.length);
  expect(end, `${decision} branch has no closing brace`).toBeGreaterThan(start);
  return CHAT.slice(start, end);
}

describe("capabilityScaffoldDecision", () => {
  it("guards the only call that reads bank data", () => {
    expect(occurrences(CHAT, "await getPlaidChatState(")).toBe(1);
    expect(allowedBranch("capabilityScaffoldDecision")).toContain(
      "await getPlaidChatState("
    );
  });
});

describe("balanceKeywordDecision", () => {
  it("reads nothing, and only sets the depth of the guarded read", () => {
    expect(occurrences(CHAT, 'channel: "balance_keyword"')).toBe(1);
    expect(occurrences(CHAT, "balanceKeywordDecision.allowed")).toBe(1);
    expect(occurrences(CHAT, "if (balanceKeywordDecision.allowed)")).toBe(0);
    expect(allowedBranch("capabilityScaffoldDecision")).toContain(
      "balanceKeywordAllowed: balanceKeywordDecision.allowed"
    );
  });
});

describe("financialAnalysisDecision", () => {
  it("is evaluated and logged once, with no branch and no read behind it", () => {
    expect(occurrences(CHAT, 'channel: "financial_analysis_keyword"')).toBe(1);
    expect(
      occurrences(CHAT, "logPlaidEgressDecision(financialAnalysisDecision,")
    ).toBe(1);
    expect(occurrences(CHAT, "financialAnalysisDecision.allowed")).toBe(0);
    expect(occurrences(CHAT, "fetchFinancialSnapshotFromPlaidRoutes")).toBe(0);
  });
});

describe("householdSharedDecision", () => {
  it("guards the only read of another member's shared banks, inside the capability-scaffold branch", () => {
    expect(occurrences(CHAT, 'channel: "household_shared"')).toBe(1);
    expect(occurrences(CHAT, "readSharedForChat(")).toBe(1);
    const branch = allowedBranch("capabilityScaffoldDecision");
    expect(branch).toContain("readSharedForChat(");
    expect(branch).toContain(
      "householdSharedDecision.allowed && sharedListForRead !== null\n          ? beforeLoop(\"shared_state\""
    );
    expect(branch).toContain("householdSharedAllowed: householdSharedDecision.allowed");
  });

  it("puts the shared block and the one-line notice in the prompt only inside that branch", () => {
    const branch = allowedBranch("capabilityScaffoldDecision");
    expect(occurrences(CHAT, "systemPrompt += sharedBlock;")).toBe(1);
    expect(occurrences(CHAT, "systemPrompt += SHARED_NOT_IN_TURN_BLOCK;")).toBe(1);
    expect(branch).toContain("systemPrompt += sharedBlock;");
    expect(branch).toContain("systemPrompt += SHARED_NOT_IN_TURN_BLOCK;");
  });

  it("the list of what is shared is read only while the switch is on and the mode is not off", () => {
    expect(occurrences(CHAT, "listSharedForChat(")).toBe(1);
    expect(CHAT).toContain(
      "const sharedStateEnabled = resolveSharedStateEnabled() && plaidStateEnabled;"
    );
    const guard = CHAT.indexOf(
      '\n    if (sharedStateEnabled) {\n      try {\n        sharedList = await beforeLoop("shared_list", () => listSharedForChat(authUserId));'
    );
    expect(guard).toBeGreaterThan(-1);
    expect(CHAT.indexOf("listSharedForChat(")).toBeGreaterThan(guard);
    expect(CHAT.indexOf("listSharedForChat(")).toBeLessThan(
      CHAT.indexOf("const hasSharedConnections")
    );
  });
});

describe("financialAggregatesDecision", () => {
  it("guards the only read of the engine's figures", () => {
    expect(occurrences(CHAT, 'channel: "financial_aggregates"')).toBe(1);
    expect(occurrences(CHAT, "getOwnAggregatesForChat(")).toBe(1);
    expect(allowedBranch("financialAggregatesDecision")).toContain(
      "getOwnAggregatesForChat(authUserId, {"
    );
  });

  it("is given the switch, and a turn that is no greeting and carries no crisis signal", () => {
    const at = CHAT.indexOf('channel: "financial_aggregates"');
    const input = CHAT.slice(at, CHAT.indexOf("});", at));
    expect(CHAT).toContain("const aggregatesEnabled = resolveAggregatesEnabled();");
    expect(input).toContain("\n      plaidStateMode,\n");
    expect(input).toContain("\n      aggregatesEnabled,\n");
    expect(input).toContain(
      "wantsFinancialAnalysis:\n" +
        "        crisis === null &&\n" +
        "        !isSimpleGreetingOrSmallTalk(lastUserMessageText) &&\n" +
        "        isFinancialPlanningQuestion(lastUserMessageText),"
    );
  });

  it("starts the read after authentication and the usage reservation, never before", () => {
    const read = CHAT.indexOf("getOwnAggregatesForChat(authUserId, {");
    const auth = CHAT.indexOf("getAuthenticatedUserIdFromRequest(request)\n    );\n    if (!authUserId) {");
    const reserve = CHAT.indexOf("usageDecision = await reserveChatUsage({");
    const refusal = CHAT.indexOf("buildUsageLimitBody(usageDecision.limit, usageDecision.retryAt)");
    expect(auth).toBeGreaterThan(-1);
    expect(reserve).toBeGreaterThan(auth);
    expect(refusal).toBeGreaterThan(reserve);
    expect(read).toBeGreaterThan(refusal);
  });

  it("limits the read below the pre-loop deadline and cancels it when the request ends", () => {
    const branch = allowedBranch("financialAggregatesDecision");
    expect(branch).toContain(
      "const ownAggregatesTimeoutMs = Math.min(\n" +
        "        OWN_AGGREGATES_READ_TIMEOUT_MS,\n" +
        "        preLoopDeadlineAtMs - Date.now() - OWN_AGGREGATES_DEADLINE_MARGIN_MS\n" +
        "      );"
    );
    expect(branch).toContain("signal: ownAggregatesAbort.signal,");
    expect(branch).toContain("timeoutMs: ownAggregatesTimeoutMs,");
    expect(occurrences(CHAT, "ownAggregatesAbort.abort();")).toBe(1);
    const fin = CHAT.indexOf("\n  } finally {\n");
    expect(fin).toBeGreaterThan(-1);
    expect(CHAT.indexOf("ownAggregatesAbort.abort();")).toBeGreaterThan(fin);
    expect(CHAT.indexOf("ownAggregatesAbort.abort();")).toBeLessThan(
      CHAT.indexOf('"[chat-stages] auth_ms=')
    );
  });

  it("puts the figures block in the prompt only inside the capability-scaffold branch, after a block that says a bank is connected", () => {
    const branch = allowedBranch("capabilityScaffoldDecision");
    expect(occurrences(CHAT, "buildOwnAggregatesBlock(")).toBe(1);
    expect(occurrences(CHAT, "systemPrompt += figuresBlock;")).toBe(1);
    expect(branch).toContain("systemPrompt += figuresBlock;");
    expect(branch).toContain(
      "ownFiguresInjected =\n          financialAggregatesDecision.allowed && plaidState.connected;"
    );
    expect(branch).toContain("if (ownFiguresInjected) {");
    expect(CHAT).toContain("financialSnapshot: ownFiguresInjected,");
  });

  it("the engine is not reached from the route itself", () => {
    expect(occurrences(CHAT, "runCashFlowEngine")).toBe(0);
  });

  it("takes one value from the adapter, resolveToday, in one import statement, and names nothing else of it", () => {
    // Every named import from the adapter, with whether it is type-only.
    const statements: Array<{ typeOnly: boolean; names: string[] }> = [];
    const re = /\nimport\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(CHAT)) !== null) {
      if (!/(?:^|\/)plaidEngineAdapter$/.test(m[3])) continue;
      statements.push({
        typeOnly: m[1] !== undefined,
        names: m[2]
          .split(",")
          .map((n) => n.trim())
          .filter((n) => n !== ""),
      });
    }
    const values = statements.filter((s) => !s.typeOnly);
    const types = statements.filter((s) => s.typeOnly);
    expect(values).toHaveLength(1);
    expect(values[0].names).toEqual(["resolveToday"]);
    for (const t of types) expect(t.names).toEqual(["UserToday"]);
    // No other way of reaching the module: a default or namespace import, a
    // require, a dynamic import, or a second mention of its name.
    expect(occurrences(CHAT, "plaidEngineAdapter")).toBe(statements.length);

    // No other name the adapter exports appears in the route.
    const exported: string[] = [];
    const ex = /\bexport\s+(?:async\s+)?(?:function\*?|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
    while ((m = ex.exec(ADAPTER)) !== null) exported.push(m[1]);
    expect(exported).toContain("resolveToday");
    expect(exported).toContain("readBankData");
    const named = exported.filter(
      (name) =>
        name !== "resolveToday" &&
        name !== "UserToday" &&
        new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(CHAT)
    );
    expect(named).toEqual([]);
  });
});

describe("bank-data reads in the chat route", () => {
  it("happen only through the guarded bank-state read", () => {
    expect(occurrences(CHAT, "plaidClient")).toBe(0);
    expect(occurrences(CHAT, "readBankData")).toBe(0);
    expect(occurrences(CHAT, "/api/plaid/")).toBe(0);
    expect(occurrences(CHAT, "fetchBalanceSummaryFromPlaidRoute")).toBe(0);
    expect(occurrences(CHAT, "buildBalanceSummary")).toBe(0);
    expect(occurrences(CHAT, "getPlaidChatState(")).toBe(1);
  });
});
