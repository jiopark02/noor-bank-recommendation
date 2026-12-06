import { describe, expect, it } from "vitest";
import { createRequestGate } from "../bankSummaryView";
import {
  moneyLoadStart,
  moneyLoadStep,
  type MoneyLoadMode,
  type MoneyLoadResult,
  type MoneyLoadStep,
} from "../moneyLoadFlow";

/**
 * The decisions behind the dashboard's read of the money figures
 * (moneyLoadFlow.ts), executed, together with the gate the page orders its
 * reads by. The last block plays whole sequences of reads against a small
 * model of the page's state, applying each step the way the page does.
 *
 * Mutations and the test each one turns red:
 *   a quiet read dropping what is shown before it asks              -> M1
 *   a loud read keeping what is shown while it asks                 -> M1
 *   an answer of an earlier read applied after a later one started  -> M2, M6
 *   a quiet failure raising the screen-wide error, or clearing the
 *   figures                                                         -> M3, M6
 *   a loud failure leaving the earlier figures on the screen        -> M3
 *   a quiet read hiding a change it was told about (new figures,
 *   or no bank connected)                                           -> M4, M6
 *   a failed read reported to its caller as up to date              -> M5
 *   a superseded read reported to its caller as not up to date      -> M5
 */

const MODES: MoneyLoadMode[] = ["loud", "quiet"];
const LOADED: MoneyLoadResult = { kind: "loaded" };
const NO_CONNECTION: MoneyLoadResult = { kind: "no_connection" };
const FAILED: MoneyLoadResult = { kind: "failed", message: "the server's words" };

describe("the dashboard's read of the money figures", () => {
  it("M1 a loud read drops what is shown first; a quiet one keeps it", () => {
    expect(moneyLoadStart("loud")).toEqual({ dropPrevious: true });
    expect(moneyLoadStart("quiet")).toEqual({ dropPrevious: false });
  });

  it("M2 only the read started last is used, whatever an earlier one answers", () => {
    for (const mode of MODES) {
      for (const result of [LOADED, NO_CONNECTION, FAILED]) {
        expect(moneyLoadStep(mode, false, result), `${mode}/${result.kind}`).toEqual({
          kind: "ignore",
          figuresCurrent: true,
        });
      }
    }
    // The gate that says which read is the latest.
    const gate = createRequestGate();
    const first = gate.begin();
    expect(gate.isCurrent(first)).toBe(true);
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });

  it("M3 a failure is the failed state for a loud read, and changes nothing for a quiet one", () => {
    expect(moneyLoadStep("loud", true, FAILED)).toEqual({
      kind: "screen_error",
      message: "the server's words",
      figuresCurrent: false,
    });
    const quiet = moneyLoadStep("quiet", true, FAILED);
    expect(quiet).toEqual({ kind: "keep_previous", figuresCurrent: false });
    // The quiet step carries no message: nothing of the failure reaches the screen-wide error.
    expect("message" in quiet).toBe(false);
  });

  it("M4 an answer that could be read is shown the same way in both modes", () => {
    for (const mode of MODES) {
      expect(moneyLoadStep(mode, true, LOADED), mode).toEqual({ kind: "replace", figuresCurrent: true });
      expect(moneyLoadStep(mode, true, NO_CONNECTION), mode).toEqual({
        kind: "no_connection",
        figuresCurrent: true,
      });
    }
  });

  it("M5 the caller is told the figures are not up to date only when the read failed", () => {
    const current = (step: MoneyLoadStep) => step.figuresCurrent;
    expect(current(moneyLoadStep("quiet", true, LOADED))).toBe(true);
    expect(current(moneyLoadStep("quiet", true, NO_CONNECTION))).toBe(true);
    expect(current(moneyLoadStep("quiet", true, FAILED))).toBe(false);
    expect(current(moneyLoadStep("loud", true, FAILED))).toBe(false);
    // A superseded read: the later read answers for the screen.
    expect(current(moneyLoadStep("quiet", false, FAILED))).toBe(true);
    expect(current(moneyLoadStep("quiet", false, LOADED))).toBe(true);
  });
});

/*
 * A small model of what the page holds, changed only the way the page changes
 * it: the start of a read by moneyLoadStart, its end by moneyLoadStep, and the
 * order of reads by the gate.
 */
type Screen = {
  figures: string | null;
  hasData: boolean;
  error: string | null;
  hasConnection: boolean;
};

function makePage(initial: Partial<Screen> = {}) {
  const screen: Screen = {
    figures: null,
    hasData: false,
    error: null,
    hasConnection: true,
    ...initial,
  };
  const gate = createRequestGate();
  return {
    screen,
    /** Starts a read; the function it returns ends it with a result. */
    start(mode: MoneyLoadMode) {
      const token = gate.begin();
      if (moneyLoadStart(mode).dropPrevious) {
        screen.hasData = false;
        screen.error = null;
        screen.figures = null;
      }
      return (result: MoneyLoadResult, figures?: string): boolean => {
        const step = moneyLoadStep(mode, gate.isCurrent(token), result);
        if (step.kind === "replace") {
          screen.figures = figures ?? null;
          screen.hasData = true;
        } else if (step.kind === "no_connection") {
          screen.error = null;
          screen.hasConnection = false;
          screen.figures = null;
        } else if (step.kind === "screen_error") {
          screen.error = step.message;
        }
        return step.figuresCurrent;
      };
    },
  };
}

/** What the page draws from its state, as its three flags decide it. */
function drawn(screen: Screen): string {
  if (!screen.hasConnection) return "none";
  if (screen.error !== null) return "failed";
  return screen.hasData ? `ready:${screen.figures}` : "loading";
}

describe("M6 sequences of reads, applied the way the page applies them", () => {
  it("a first read: loading, then the figures", () => {
    const page = makePage();
    const end = page.start("loud");
    expect(drawn(page.screen)).toBe("loading");
    expect(end(LOADED, "floor-750")).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-750");
  });

  it("a quiet read keeps the figures on screen while it runs, then replaces them", () => {
    const page = makePage();
    page.start("loud")(LOADED, "floor-750");
    const end = page.start("quiet");
    // Nothing is dropped: the card that draws these figures stays mounted.
    expect(drawn(page.screen)).toBe("ready:floor-750");
    expect(end(LOADED, "floor-500")).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-500");
  });

  it("a quiet read that fails leaves the earlier figures and raises no error", () => {
    const page = makePage();
    page.start("loud")(LOADED, "floor-750");
    const end = page.start("quiet");
    expect(end(FAILED)).toBe(false);
    expect(drawn(page.screen)).toBe("ready:floor-750");
    expect(page.screen.error).toBeNull();
    // A later quiet read still replaces them.
    expect(page.start("quiet")(LOADED, "floor-500")).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-500");
  });

  it("a loud read that fails shows the failed state, with nothing of the earlier read", () => {
    const page = makePage();
    page.start("loud")(LOADED, "floor-750");
    const end = page.start("loud");
    expect(drawn(page.screen)).toBe("loading");
    expect(end(FAILED)).toBe(false);
    expect(drawn(page.screen)).toBe("failed");
    expect(page.screen.figures).toBeNull();
  });

  it("a quiet read shows what it was told: a bank that is no longer connected", () => {
    const page = makePage();
    page.start("loud")(LOADED, "floor-750");
    expect(page.start("quiet")(NO_CONNECTION)).toBe(true);
    expect(drawn(page.screen)).toBe("none");
  });

  it("an earlier read that answers late never covers a later one", () => {
    // Two quiet reads: the first answers after the second.
    const page = makePage();
    page.start("loud")(LOADED, "floor-750");
    const endFirst = page.start("quiet");
    const endSecond = page.start("quiet");
    expect(endSecond(LOADED, "floor-1000")).toBe(true);
    expect(endFirst(LOADED, "floor-500")).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-1000");

    // A late failure of the earlier read does not raise the error either.
    const endThird = page.start("quiet");
    const endFourth = page.start("loud");
    expect(endFourth(LOADED, "floor-500")).toBe(true);
    expect(endThird(FAILED)).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-500");

    // A loud read started during a quiet one: the quiet answer is not drawn
    // over the loading state.
    const endQuiet = page.start("quiet");
    const endLoud = page.start("loud");
    expect(drawn(page.screen)).toBe("loading");
    expect(endQuiet(LOADED, "stale")).toBe(true);
    expect(drawn(page.screen)).toBe("loading");
    expect(endLoud(LOADED, "floor-750")).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-750");

    // A late "no bank" answer of an earlier read does not empty the screen.
    const endEarlier = page.start("quiet");
    const endLater = page.start("quiet");
    expect(endLater(LOADED, "floor-500")).toBe(true);
    expect(endEarlier(NO_CONNECTION)).toBe(true);
    expect(drawn(page.screen)).toBe("ready:floor-500");
  });
});
