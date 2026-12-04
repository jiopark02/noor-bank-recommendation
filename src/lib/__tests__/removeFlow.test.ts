import { describe, it, expect } from "vitest";
import {
  BANK_REMOVED,
  REMOVE_IDLE,
  REMOVE_STILL_RUNNING,
  bankRemovedLine,
  removedBankName,
  removeFailureNotice,
  removeFlowAsk,
  removeFlowCancel,
  removeFlowConfirm,
  removeFlowDone,
  removeFlowItem,
  removeLocked,
  type RemoveFlow,
} from "../../app/money/removeFlow";

/**
 * The steps of removing a bank on the money screen, executed. Every test is
 * named after the property it holds; the mutation that breaks it is written
 * next to it.
 */

const confirming = (itemId: string): RemoveFlow => ({ kind: "confirming", itemId });
const removing = (itemId: string): RemoveFlow => ({ kind: "removing", itemId });

describe("removeFlow", () => {
  // T1 — mutation: removeFlowConfirm sends a request from idle (or from a
  // running removal), so a removal goes out with no confirm step.
  it("T1: a removal request goes out only from the confirm step, for the bank confirmed", () => {
    expect(removeFlowConfirm(REMOVE_IDLE)).toEqual({ next: REMOVE_IDLE, request: null });
    expect(removeFlowConfirm(removing("a"))).toEqual({ next: removing("a"), request: null });
    expect(removeFlowConfirm(confirming("a"))).toEqual({ next: removing("a"), request: "a" });
    // Asking about a bank names it; only then can confirming send it.
    const asked = removeFlowAsk(REMOVE_IDLE, "b");
    expect(asked).toEqual(confirming("b"));
    expect(removeFlowConfirm(asked).request).toBe("b");
    // Asking about another bank moves the confirm step to it.
    expect(removeFlowConfirm(removeFlowAsk(asked, "c")).request).toBe("c");
    // Cancelled, nothing is sent.
    expect(removeFlowConfirm(removeFlowCancel(asked)).request).toBeNull();
  });

  // T3 — mutation: removeLocked false while removing, or a step that moves
  // the flow while a removal runs.
  it("T3: while a removal runs, everything is locked and no step moves it", () => {
    const running = removing("a");
    expect(removeLocked(running)).toBe(true);
    expect(removeLocked(REMOVE_IDLE)).toBe(false);
    expect(removeLocked(confirming("a"))).toBe(false);
    // A second confirm, asking about another bank, and cancelling all leave it.
    expect(removeFlowConfirm(running)).toEqual({ next: running, request: null });
    expect(removeFlowAsk(running, "b")).toBe(running);
    expect(removeFlowCancel(running)).toBe(running);
    // Only the end of the request releases the lock.
    expect(removeLocked(removeFlowDone())).toBe(false);
  });

  // Mutation: the failure sentence kept without looking at the list read again.
  it("a failed removal whose bank is gone from the list read again says it was removed, not that it failed", () => {
    const failed = "We couldn't disconnect this bank. Please try again in a moment.";
    const others = [{ itemId: "b", institutionName: "Other", status: "active" }];
    expect(removeFailureNotice("a", failed, others)).toBe(BANK_REMOVED);
    expect(removeFailureNotice("a", failed, [])).toBe(BANK_REMOVED);
    expect(BANK_REMOVED).toBe("This bank was removed.");
    expect(removeFailureNotice("a", failed, others)).not.toBe(failed);
  });

  it("the failure sentence stays when the bank is still listed, the list could not be read, or a row cannot be compared", () => {
    const failed = "We couldn't disconnect this bank. Please try again in a moment.";
    // Still listed, whatever its status.
    expect(removeFailureNotice("a", failed, [{ itemId: "a", status: "error" }])).toBe(failed);
    // The read failed.
    expect(removeFailureNotice("a", failed, null)).toBe(failed);
    // A row with no item id could be this bank: not counted as gone.
    for (const row of [{}, null, "a", { itemId: 7 }]) {
      expect(removeFailureNotice("a", failed, [row]), JSON.stringify(row)).toBe(failed);
    }
    // No server sentence: nothing is made up for a bank that is still there.
    expect(removeFailureNotice("a", null, [{ itemId: "a" }])).toBeNull();
  });

  // F7 — mutation: bankRemovedLine returns BANK_REMOVED whatever the name, or
  // removeFailureNotice stops passing the name to it.
  it("a bank found gone is named by the name of the row confirmed; with no name, 'This bank'", () => {
    const failed = "We couldn't disconnect this bank. Please try again in a moment.";
    const others = [{ itemId: "b", institutionName: "Other", status: "active" }];
    expect(removeFailureNotice("a", failed, others, { institutionName: "Chase" })).toBe("Chase was removed.");
    expect(removeFailureNotice("a", failed, [], { institutionName: "Chase", timedOut: true })).toBe(
      "Chase was removed."
    );
    for (const name of [null, undefined, "", "   ", 7]) {
      expect(removeFailureNotice("a", failed, others, { institutionName: name }), String(name)).toBe(BANK_REMOVED);
      expect(bankRemovedLine(name), String(name)).toBe("This bank was removed.");
    }
  });

  // F7 — mutation: removedBankName reads another row, or returns a blank name.
  it("the name is read from the confirmed bank's row in the list the screen drew", () => {
    const list = [
      { itemId: "a", institutionName: "Chase" },
      { itemId: "b", institutionName: "Amex" },
      { itemId: "c", institutionName: " " },
    ];
    expect(removedBankName(list, "b")).toBe("Amex");
    expect(removedBankName(list, "a")).toBe("Chase");
    expect(removedBankName(list, "c")).toBeNull();
    expect(removedBankName(list, "z")).toBeNull();
    expect(removedBankName([], "a")).toBeNull();
  });

  // F1 — mutation: the timeout ignored (the server sentence kept for a request
  // the screen's limit cut off), or the still-running line used for an answer
  // the server gave.
  it("a removal the screen stopped waiting for is never called failed unless the bank is found gone", () => {
    const fallback = "We couldn't disconnect this bank. Please try again in a moment.";
    const server = "We couldn't reach your bank. Please try again.";
    const timedOut = { institutionName: "Chase", timedOut: true };
    // Still listed, list unreadable, or a row that cannot be compared.
    expect(removeFailureNotice("a", fallback, [{ itemId: "a" }], timedOut)).toBe(REMOVE_STILL_RUNNING);
    expect(removeFailureNotice("a", fallback, null, timedOut)).toBe(REMOVE_STILL_RUNNING);
    expect(removeFailureNotice("a", fallback, [{}], timedOut)).toBe(REMOVE_STILL_RUNNING);
    expect(REMOVE_STILL_RUNNING).toBe(
      "This is taking longer than usual. Leave this screen and come back in a few minutes to see whether it finished."
    );
    // An answer from the server keeps its own sentence.
    const answered = { institutionName: "Chase", timedOut: false };
    expect(removeFailureNotice("a", server, [{ itemId: "a" }], answered)).toBe(server);
    expect(removeFailureNotice("a", server, null, answered)).toBe(server);
  });

  it("the bank in the confirm step or being removed is the one its row shows", () => {
    expect(removeFlowItem(REMOVE_IDLE)).toBeNull();
    expect(removeFlowItem(confirming("a"))).toBe("a");
    expect(removeFlowItem(removing("a"))).toBe("a");
  });
});
