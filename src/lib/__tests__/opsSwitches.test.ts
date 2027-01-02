import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OPS_FRESH_MS,
  OPS_RETRY_BACKOFF_MS,
  OPS_STALE_MS,
  OPS_SWITCH_KEYS,
  createOpsCache,
  isAppScreenPath,
  isStopped,
  parseAppStopped,
  parseSwitchRows,
  type OpsReader,
  type OpsSwitchState,
} from "../opsSwitches";

/**
 * The switch cache and the parsers, executed (opsSwitches.ts).
 *
 * Mutations and the test each one turns red:
 *   the parser reading `stopped` as always false                          -> parse
 *   a failed read answered as stopped                                     -> first read fails
 *   a failed read dropping the last good value at once                    -> stale value
 *   the five-minute limit on the last good value removed                  -> old value
 *   the fresh window or the retry wait bypassed                           -> read counts
 *   a truthy or unknown value taken as a stop                             -> shape
 *   the read time limit removed                                           -> never answers
 *   a concurrent read not joined to the one in flight                     -> one read at a time
 */

const rows = (stopped: Partial<Record<(typeof OPS_SWITCH_KEYS)[number], boolean>> = {}) =>
  OPS_SWITCH_KEYS.map((key) => ({ key, stopped: stopped[key] === true }));

let clock = 1_000_000;
const now = () => clock;

function cache() {
  return createOpsCache(parseSwitchRows, { source: "test", now });
}

function reader(answers: Array<unknown | "throw" | "hang" | { error: unknown }>) {
  let calls = 0;
  const fn: OpsReader = () => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (answer === "throw") return Promise.reject(new Error("sentinel"));
    if (answer === "hang") return new Promise(() => {});
    if (answer !== null && typeof answer === "object" && "error" in (answer as object)) {
      return Promise.resolve({ data: null, error: (answer as { error: unknown }).error });
    }
    return Promise.resolve({ data: answer, error: null });
  };
  return { fn, calls: () => calls };
}

let errors: string[] = [];

beforeEach(() => {
  clock = 1_000_000;
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("parseSwitchRows", () => {
  it("parse: a row with stopped true is a stopped key and the others are not", () => {
    const state = parseSwitchRows(rows({ chat: true })) as OpsSwitchState;
    expect(isStopped(state, "chat")).toBe(true);
    expect(isStopped(state, "app")).toBe(false);
  });

  it.each([
    ["not an array", { key: "app", stopped: true }],
    ["an unknown key", [...rows(), { key: "other", stopped: true }]],
    ["a key missing", rows().slice(1)],
    ["a key twice", [...rows(), { key: "app", stopped: true }]],
    ["a truthy value", rows().map((r) => (r.key === "app" ? { ...r, stopped: 1 } : r))],
    ["a string value", rows().map((r) => (r.key === "app" ? { ...r, stopped: "true" } : r))],
    ["a null row", [...rows(), null]],
    ["null", null],
  ])("shape: %s is unusable, not a stop", (_label, raw) => {
    expect(parseSwitchRows(raw)).toBeNull();
  });

  it("isStopped is false when there is no state", () => {
    expect(isStopped(null, "app")).toBe(false);
  });

  it("parseAppStopped takes only a boolean", () => {
    expect(parseAppStopped(true)).toBe(true);
    expect(parseAppStopped(false)).toBe(false);
    for (const raw of [null, undefined, 1, "true", [], {}]) {
      expect(parseAppStopped(raw)).toBeNull();
    }
  });
});

describe("the cache", () => {
  it("a stopped row read is a stopped switch", async () => {
    const r = reader([rows({ signup_email: true })]);
    const read = await cache().read(r.fn);
    expect(isStopped(read.value, "signup_email")).toBe(true);
    expect(read.trace).toMatchObject({ performed: true, result: "ok" });
  });

  it("first read fails: open, one error line, and the line says where", async () => {
    const r = reader([{ error: { code: "42P01" } }]);
    const read = await cache().read(r.fn);
    expect(read.value).toBeNull();
    expect(read.trace).toMatchObject({ performed: true, result: "failed" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("[ops-switch] read_failed source=test reason=error");
  });

  it("a stopped value survives failed reads for five minutes, then the switch is open", async () => {
    const c = cache();
    const r = reader([rows({ app: true }), "throw"]);
    expect(isStopped((await c.read(r.fn)).value, "app")).toBe(true);

    clock += OPS_FRESH_MS + 1;
    const stale = await c.read(r.fn);
    expect(stale.trace).toMatchObject({ performed: true, result: "failed" });
    expect(isStopped(stale.value, "app")).toBe(true);

    clock += OPS_STALE_MS - OPS_FRESH_MS - 2_000;
    expect(isStopped((await c.read(r.fn)).value, "app")).toBe(true);

    clock += 3_000;
    const old = await c.read(r.fn);
    expect(old.value).toBeNull();
    expect(errors.length).toBeGreaterThan(1);
  });

  it("reads again only after the fresh window, and not for a wait after a failure", async () => {
    const c = cache();
    const r = reader([rows(), rows(), "throw", rows()]);
    await c.read(r.fn);
    clock += OPS_FRESH_MS - 1;
    await c.read(r.fn);
    expect(r.calls()).toBe(1);

    clock += 2;
    await c.read(r.fn);
    expect(r.calls()).toBe(2);

    clock += OPS_FRESH_MS + 1;
    await c.read(r.fn); // fails
    expect(r.calls()).toBe(3);
    clock += OPS_RETRY_BACKOFF_MS - 1;
    const waiting = await c.read(r.fn);
    expect(r.calls()).toBe(3);
    expect(waiting.trace).toEqual({ performed: false });
    clock += 2;
    await c.read(r.fn);
    expect(r.calls()).toBe(4);
  });

  it("a read that never answers ends at the time limit and leaves the switch open", async () => {
    vi.useFakeTimers();
    const c = createOpsCache(parseSwitchRows, { source: "test", now: () => Date.now() });
    const pending = c.read(reader(["hang"]).fn);
    await vi.advanceTimersByTimeAsync(5_000);
    const read = await pending;
    expect(read.value).toBeNull();
    expect(errors[0]).toContain("reason=timeout");
  });

  it("two reads at once make one read", async () => {
    const c = cache();
    let calls = 0;
    let release: (value: { data: unknown; error: unknown }) => void = () => {};
    const slow: OpsReader = () => {
      calls += 1;
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const a = c.read(slow);
    const b = c.read(slow);
    release({ data: rows({ chat: true }), error: null });
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect(isStopped(ra.value, "chat")).toBe(true);
    expect(isStopped(rb.value, "chat")).toBe(true);
    expect(ra.trace.performed).toBe(true);
    expect(rb.trace.performed).toBe(false);
  });
});

describe("isAppScreenPath", () => {
  it.each(["/dashboard", "/dashboard/x", "/money", "/settings/household", "/chat", "/plan", "/survey", "/forgot-password"])(
    "%s is an app screen",
    (p) => expect(isAppScreenPath(p)).toBe(true)
  );
  it.each(["/", "/login", "/auth/callback", "/admin", "/admin/health", "/terms", "/privacy", "/demo", "/waitlist", "/planning", "/dashboardx"])(
    "%s is not",
    (p) => expect(isAppScreenPath(p)).toBe(false)
  );
});
