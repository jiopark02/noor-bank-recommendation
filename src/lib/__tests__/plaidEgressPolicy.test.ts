import { describe, it, expect, afterEach, vi } from "vitest";
import {
  PLAID_EGRESS_CHANNELS,
  evaluatePlaidEgressDecision,
  logPlaidEgressDecision,
  type PlaidEgressChannel,
} from "../plaidEgressPolicy";

// Every channel, with every keyword matched: under "off" nothing may pass.
// The channel list is the one the type is derived from, so a new channel is
// covered here without editing this test.
describe("evaluatePlaidEgressDecision — off closes every channel", () => {
  it.each(PLAID_EGRESS_CHANNELS)("%s denies under off", (channel) => {
    const decision = evaluatePlaidEgressDecision({
      channel,
      plaidStateMode: "off",
      wantsBalance: true,
      wantsFinancialAnalysis: true,
    });
    expect(decision.allowed).toBe(false);
  });

  it("covers the known channels", () => {
    expect([...PLAID_EGRESS_CHANNELS].sort()).toEqual([
      "balance_keyword",
      "capability_scaffold",
      "financial_aggregates",
      "financial_analysis_keyword",
      "household_shared",
    ]);
  });
});

// The engine's figures reach the prompt only when every condition holds; each
// condition alone, taken away, closes the channel, and the reason names the
// first one that failed.
//
// Mutations and the test each one turns red:
//   the "off" check removed from this channel        -> "denies under off"
//   the switch not checked                            -> "aggregates_switch_off"
//   the switch checked after the keyword              -> "names the switch first"
//   the keyword not checked                           -> "keyword_not_matched"
describe("evaluatePlaidEgressDecision — financial_aggregates", () => {
  const ALL = {
    channel: "financial_aggregates" as const,
    plaidStateMode: "connection" as const,
    aggregatesEnabled: true,
    wantsFinancialAnalysis: true,
  };

  it.each(["connection", "balances"] as const)(
    "allows a financial turn with the switch on, under %s",
    (plaidStateMode) => {
      expect(evaluatePlaidEgressDecision({ ...ALL, plaidStateMode })).toEqual({
        channel: "financial_aggregates",
        allowed: true,
        reason: "financial_turn_mode_not_off",
      });
    }
  );

  it("denies under off, whatever else holds", () => {
    expect(evaluatePlaidEgressDecision({ ...ALL, plaidStateMode: "off" })).toEqual({
      channel: "financial_aggregates",
      allowed: false,
      reason: "mode_off",
    });
  });

  it.each([
    ["aggregates_switch_off", { aggregatesEnabled: false }],
    ["aggregates_switch_off", { aggregatesEnabled: undefined }],
    ["keyword_not_matched", { wantsFinancialAnalysis: false }],
    ["keyword_not_matched", { wantsFinancialAnalysis: undefined }],
  ] as const)("denies with %s when that condition fails", (reason, change) => {
    expect(evaluatePlaidEgressDecision({ ...ALL, ...change })).toEqual({
      channel: "financial_aggregates",
      allowed: false,
      reason,
    });
  });

  it("names the switch first when the switch is off and the keyword did not match", () => {
    expect(
      evaluatePlaidEgressDecision({
        ...ALL,
        aggregatesEnabled: false,
        wantsFinancialAnalysis: false,
      }).reason
    ).toBe("aggregates_switch_off");
  });

  it("names off first when the switch is off too", () => {
    expect(
      evaluatePlaidEgressDecision({
        ...ALL,
        plaidStateMode: "off",
        aggregatesEnabled: false,
        wantsFinancialAnalysis: false,
      }).reason
    ).toBe("mode_off");
  });
});

// Another member's shared data reaches the prompt only when every condition
// holds; each condition alone, taken away, closes the channel.
describe("evaluatePlaidEgressDecision — household_shared", () => {
  const ALL = {
    channel: "household_shared" as const,
    plaidStateMode: "connection" as const,
    sharedStateEnabled: true,
    hasSharedConnections: true,
    householdTurn: true,
  };

  it.each(["connection", "balances"] as const)(
    "allows a household turn with something shared and the switch on, under %s",
    (plaidStateMode) => {
      expect(evaluatePlaidEgressDecision({ ...ALL, plaidStateMode })).toEqual({
        channel: "household_shared",
        allowed: true,
        reason: "household_turn_mode_not_off",
      });
    }
  );

  it("denies under off, whatever else holds", () => {
    expect(evaluatePlaidEgressDecision({ ...ALL, plaidStateMode: "off" })).toEqual({
      channel: "household_shared",
      allowed: false,
      reason: "mode_off",
    });
  });

  it.each([
    ["switch_off", { sharedStateEnabled: false }],
    ["switch_off", { sharedStateEnabled: undefined }],
    ["nothing_shared", { hasSharedConnections: false }],
    ["nothing_shared", { hasSharedConnections: undefined }],
    ["not_household_turn", { householdTurn: false }],
    ["not_household_turn", { householdTurn: undefined }],
  ] as const)("denies with %s when that condition fails", (reason, change) => {
    expect(evaluatePlaidEgressDecision({ ...ALL, ...change })).toEqual({
      channel: "household_shared",
      allowed: false,
      reason,
    });
  });
});

describe("evaluatePlaidEgressDecision — capability_scaffold", () => {
  it("denies when mode is off", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "capability_scaffold",
      plaidStateMode: "off",
    });
    expect(decision).toEqual({
      channel: "capability_scaffold",
      allowed: false,
      reason: "mode_off",
    });
  });

  it("allows when mode is connection", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "capability_scaffold",
      plaidStateMode: "connection",
    });
    expect(decision).toEqual({
      channel: "capability_scaffold",
      allowed: true,
      reason: "mode_not_off",
    });
  });

  it("allows when mode is balances", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "capability_scaffold",
      plaidStateMode: "balances",
    });
    expect(decision).toEqual({
      channel: "capability_scaffold",
      allowed: true,
      reason: "mode_not_off",
    });
  });
});

describe("evaluatePlaidEgressDecision — balance_keyword", () => {
  it("denies when wantsBalance is false and mode is off", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "off",
      wantsBalance: false,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsBalance is false and mode is connection", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "connection",
      wantsBalance: false,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsBalance is false and mode is balances", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "balances",
      wantsBalance: false,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsBalance is true and mode is off — off is the emergency switch", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "off",
      wantsBalance: true,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: false,
      reason: "mode_off",
    });
  });

  it("allows when wantsBalance is true and mode is connection — current production config", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "connection",
      wantsBalance: true,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: true,
      reason: "keyword_matched_mode_not_balances",
    });
  });

  it("denies when wantsBalance is true and mode is balances — the read is already at depth balances there", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "balance_keyword",
      plaidStateMode: "balances",
      wantsBalance: true,
    });
    expect(decision).toEqual({
      channel: "balance_keyword",
      allowed: false,
      reason: "mode_is_balances",
    });
  });
});

// This channel is switched off unconditionally: every mode denies, and a
// matched keyword is reported with the channel_disabled_ reason rather than
// being allowed.
describe("evaluatePlaidEgressDecision — financial_analysis_keyword", () => {
  it("denies when wantsFinancialAnalysis is false and mode is off", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "off",
      wantsFinancialAnalysis: false,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsFinancialAnalysis is false and mode is connection", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "connection",
      wantsFinancialAnalysis: false,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsFinancialAnalysis is false and mode is balances", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "balances",
      wantsFinancialAnalysis: false,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "keyword_not_matched",
    });
  });

  it("denies when wantsFinancialAnalysis is true and mode is off — channel is off unconditionally, not mode-gated", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "off",
      wantsFinancialAnalysis: true,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "channel_disabled_transaction_policy_pending",
    });
  });

  it("denies when wantsFinancialAnalysis is true and mode is connection", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "connection",
      wantsFinancialAnalysis: true,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "channel_disabled_transaction_policy_pending",
    });
  });

  it("denies when wantsFinancialAnalysis is true and mode is balances — no mode re-opens this channel", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "financial_analysis_keyword",
      plaidStateMode: "balances",
      wantsFinancialAnalysis: true,
    });
    expect(decision).toEqual({
      channel: "financial_analysis_keyword",
      allowed: false,
      reason: "channel_disabled_transaction_policy_pending",
    });
  });
});

describe("evaluatePlaidEgressDecision — unrecognized channel", () => {
  it("fails closed for a channel value outside the known union", () => {
    const decision = evaluatePlaidEgressDecision({
      channel: "not_a_real_channel" as unknown as PlaidEgressChannel,
      plaidStateMode: "balances",
      wantsBalance: true,
      wantsFinancialAnalysis: true,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("unknown_channel_fail_closed");
  });
});

describe("logPlaidEgressDecision", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs channel, allowed, reason, and mode as one structured line", () => {
    const spy = vi.spyOn(console, "debug").mockImplementation(() => {});

    logPlaidEgressDecision(
      { channel: "capability_scaffold", allowed: true, reason: "mode_not_off" },
      { mode: "connection" }
    );

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      "[plaid-egress] channel=%s allowed=%s reason=%s mode=%s",
      "capability_scaffold",
      true,
      "mode_not_off",
      "connection"
    );
  });
});
