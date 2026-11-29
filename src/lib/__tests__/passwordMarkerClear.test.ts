import { describe, it, expect } from "vitest";
import {
  clearPasswordMarker,
  MARKER_CLEAR_PATH,
  type MarkerClearFetch,
} from "../passwordMarkerClear";

/**
 * clearPasswordMarker, executed with a scripted fetch.
 *
 * Mutations and the test each one turns red:
 *   more than one retry, or none                 -> C2, C3
 *   a 4xx retried                                -> C4
 *   the time limit removed                       -> C5
 *   a failure thrown instead of answered         -> C6
 *   the token written to a log line              -> C7
 */

const TOKEN = "sentinel-recovery-token-6b2d";

type Step = { status: number } | "network" | "hang";

function scripted(steps: Step[]) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch: MarkerClearFetch = (url, init) => {
    calls.push({ url, headers: init.headers });
    const step = steps[calls.length - 1] ?? { status: 200 };
    if (step === "network") return Promise.reject(new TypeError("Failed to fetch"));
    if (step === "hang") {
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    return Promise.resolve(step);
  };
  return { fetch, calls };
}

describe("clearPasswordMarker", () => {
  it("C1 one 2xx answer clears, with the bearer header and the route path", async () => {
    const logs: string[] = [];
    const s = scripted([{ status: 200 }]);
    expect(await clearPasswordMarker(TOKEN, { fetch: s.fetch, log: (l) => logs.push(l) })).toBe(
      "cleared"
    );
    expect(s.calls).toEqual([
      { url: MARKER_CLEAR_PATH, headers: { Authorization: "Bearer " + TOKEN } },
    ]);
    expect(logs).toEqual([]);
  });

  it.each<[Step]>([["network"], [{ status: 500 }], [{ status: 503 }]])(
    "C2 %j is retried once, and a 2xx on the retry clears",
    async (first) => {
      const s = scripted([first, { status: 200 }]);
      expect(await clearPasswordMarker(TOKEN, { fetch: s.fetch, log: () => {} })).toBe("cleared");
      expect(s.calls.length).toBe(2);
    }
  );

  it("C3 two failures stop after the second attempt", async () => {
    const logs: string[] = [];
    const s = scripted(["network", { status: 502 }, { status: 200 }]);
    expect(await clearPasswordMarker(TOKEN, { fetch: s.fetch, log: (l) => logs.push(l) })).toBe(
      "failed"
    );
    expect(s.calls.length).toBe(2);
    expect(logs).toEqual(["[password-marker] outcome=failed cause=status_502"]);
  });

  it.each([[401], [403], [404], [413]])("C4 a %s is not retried", async (status) => {
    const logs: string[] = [];
    const s = scripted([{ status }, { status: 200 }]);
    expect(await clearPasswordMarker(TOKEN, { fetch: s.fetch, log: (l) => logs.push(l) })).toBe(
      "failed"
    );
    expect(s.calls.length).toBe(1);
    expect(logs).toEqual([`[password-marker] outcome=failed cause=status_${status}`]);
  });

  it("C5 an attempt past its time limit is cut off and retried once", async () => {
    const logs: string[] = [];
    const s = scripted(["hang", "hang"]);
    const outcome = await clearPasswordMarker(TOKEN, {
      fetch: s.fetch,
      timeoutMs: 10,
      log: (l) => logs.push(l),
    });
    expect(outcome).toBe("failed");
    expect(s.calls.length).toBe(2);
    expect(logs).toEqual(["[password-marker] outcome=failed cause=timeout"]);
  });

  it("C6 no token makes no request and answers failed without throwing", async () => {
    const logs: string[] = [];
    const s = scripted([]);
    expect(await clearPasswordMarker(null, { fetch: s.fetch, log: (l) => logs.push(l) })).toBe(
      "failed"
    );
    expect(s.calls).toEqual([]);
    expect(logs).toEqual(["[password-marker] outcome=failed cause=no_token"]);

    const throwing: MarkerClearFetch = () => {
      throw new Error(TOKEN);
    };
    await expect(clearPasswordMarker(TOKEN, { fetch: throwing, log: () => {} })).resolves.toBe(
      "failed"
    );
  });

  it("C7 no log line carries the token", async () => {
    const logs: string[] = [];
    for (const steps of [["network", "network"], [{ status: 401 }], [{ status: 500 }, "network"]] as Step[][]) {
      const s = scripted(steps);
      await clearPasswordMarker(TOKEN, { fetch: s.fetch, log: (l) => logs.push(l) });
    }
    expect(logs.length).toBe(3);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });
});
