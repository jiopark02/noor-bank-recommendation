import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi } from "vitest";

/**
 * The retry beside the plan's failed shared-accounts line. The guard that
 * keeps reads from overlapping is executed; the wiring (the button, what it
 * calls, and that it reads the shared accounts only) is a source check with
 * comments removed, since the screen cannot be rendered with effects here.
 *
 * Mutations and the tests each one turns red:
 *   oneReadAtATime starting a read while one is running               -> "no overlap"
 *   oneReadAtATime never releasing after a read ends                   -> "again after"
 *   the failed line drawn without the button, or the button calling
 *   anything but the shared hook's retry                               -> "button"
 *   the shared retry reading the summary again, or setting loading
 *   without a read having started                                      -> "shared only"
 */

vi.mock("@/lib/supabase-browser", () => ({ readSession: vi.fn() }));
vi.mock("@/lib/householdClient", () => ({ browserHouseholdHttp: {} }));
vi.mock("@/lib/sharedAccountsClient", () => ({ loadSharedAccounts: vi.fn() }));

import { oneReadAtATime } from "@/hooks/usePlanSharedAccounts";

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function read(relative: string): string {
  return code(readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8").replace(/\r\n/g, "\n"));
}

function flat(source: string): string {
  return source.replace(/\s+/g, " ");
}

const CONTENT = flat(read("../../app/plan/PlanContent.tsx"));
const HOOK = flat(read("../../hooks/usePlanSharedAccounts.ts"));

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("shared accounts retry", () => {
  it("no overlap: a call while a read runs starts nothing", () => {
    const d = deferred();
    const start = vi.fn(() => d.promise);
    const readOnce = oneReadAtATime(start);
    expect(readOnce()).toBe(true);
    expect(readOnce()).toBe(false);
    expect(readOnce()).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("again after: a read that answered or failed lets the next call start", async () => {
    const first = deferred();
    const second = deferred();
    const start = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const readOnce = oneReadAtATime(start);
    expect(readOnce()).toBe(true);
    first.resolve();
    await first.promise;
    await Promise.resolve();
    expect(readOnce()).toBe(true);
    second.reject(new Error("x"));
    await second.promise.catch(() => undefined);
    await Promise.resolve();
    expect(start).toHaveBeenCalledTimes(2);
    expect(oneReadAtATime(() => Promise.resolve())()).toBe(true);
  });

  it("button: the failed line is drawn with a retry button that calls the shared hook's retry", () => {
    expect(CONTENT).toContain(
      '<p className="text-[14px] text-ui-muted">{choice.line}</p> <button type="button" onClick={onRetry}'
    );
    expect(CONTENT).toContain("{PLAN_TRY_AGAIN} </button>");
    expect(CONTENT).toContain('const { shared, retry: retryShared } = usePlanSharedAccounts(state.kind === "loaded");');
    expect(CONTENT).toContain("onRetry={retryShared}");
    expect(CONTENT.split("onRetry={").length - 1).toBe(1);
  });

  it("shared only: the retry reads the shared accounts through the run's guard, and nothing else", () => {
    expect(HOOK).toContain("const read = oneReadAtATime(() => loadSharedAccounts(");
    expect(HOOK).toContain('retryRun.current = () => { if (!cancelled && read()) setShared({ kind: "loading" }); };');
    expect(HOOK).toContain("const retry = useCallback(() => retryRun.current(), []);");
    expect(HOOK).not.toMatch(/usePlanSummary|\/api\/finance|\bfetch\(/);
  });
});
