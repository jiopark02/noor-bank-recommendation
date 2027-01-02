import { settleWithin } from "@/lib/sessionFlow";

/**
 * Operating switches: what is stopped right now, read from the database and
 * remembered in the memory of the running instance.
 *
 * This file imports nothing that only Node has, because the page middleware
 * (Edge) uses it too. The readers are passed in, so the same cache serves the
 * middleware's anon read of one switch and the server's read of all of them.
 *
 * What a reader answers is trusted only in the exact shape asked for. A read
 * that fails, times out, or answers something else is a failed read, and a
 * failed read never stops anything:
 *   - a value read within the last OPS_FRESH_MS is used without a read;
 *   - after a failed read nothing is read again for OPS_RETRY_BACKOFF_MS;
 *   - during that wait, or when a read fails, the last value that was read
 *     successfully is used for up to OPS_STALE_MS after it was read;
 *   - with no such value (never read, or too old) the answer is "open", and
 *     the failure is logged.
 */

export const OPS_SWITCH_KEYS = [
  "app",
  "signup_email",
  "chat",
  "bank_connect",
  "cron_summarize",
  "cron_extract_facts",
  "cron_prune",
] as const;

export type OpsSwitchKey = (typeof OPS_SWITCH_KEYS)[number];

export type OpsSwitchState = Record<OpsSwitchKey, boolean>;

export const OPS_FRESH_MS = 15_000;
export const OPS_STALE_MS = 5 * 60_000;
export const OPS_RETRY_BACKOFF_MS = 5_000;
export const OPS_READ_TIMEOUT_MS = 800;

export function isOpsSwitchKey(value: unknown): value is OpsSwitchKey {
  return (
    typeof value === "string" &&
    (OPS_SWITCH_KEYS as readonly string[]).indexOf(value) !== -1
  );
}

/**
 * The rows of ops_switches as a state, or null unless the answer is an array
 * holding every key exactly once, each with a boolean `stopped`. An unknown
 * key, a missing or repeated key and a value that is not a boolean make the
 * whole answer unusable: a truthy value is never read as a stop.
 */
export function parseSwitchRows(raw: unknown): OpsSwitchState | null {
  if (!Array.isArray(raw)) return null;
  const seen: Record<string, boolean> = {};
  for (const row of raw) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) return null;
    const key = (row as Record<string, unknown>).key;
    const stopped = (row as Record<string, unknown>).stopped;
    if (!isOpsSwitchKey(key) || typeof stopped !== "boolean") return null;
    if (Object.prototype.hasOwnProperty.call(seen, key)) return null;
    seen[key] = stopped;
  }
  const state = {} as OpsSwitchState;
  for (const key of OPS_SWITCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(seen, key)) return null;
    state[key] = seen[key];
  }
  return state;
}

/** The answer of ops_app_stopped(): a boolean, or null for anything else. */
export function parseAppStopped(raw: unknown): boolean | null {
  return typeof raw === "boolean" ? raw : null;
}

export function isStopped(state: OpsSwitchState | null, key: OpsSwitchKey): boolean {
  return state !== null && state[key] === true;
}

export type OpsReaderResult = { data: unknown; error: unknown };
export type OpsReader = () => PromiseLike<OpsReaderResult>;

/** What one call of the cache did. */
export type OpsReadTrace =
  | { performed: false }
  | { performed: true; result: "ok" | "failed"; ms: number };

export type OpsRead<T> = {
  /** The value to act on; null means "no usable value: treat as open". */
  value: T | null;
  /** Set only for the call that went to the database. */
  trace: OpsReadTrace;
};

type Parser<T> = (raw: unknown) => T | null;

export type OpsCacheOptions = {
  /** Names the reader in the failure log line. */
  source: string;
  now?: () => number;
  timeoutMs?: number;
};

export type OpsCache<T> = {
  read(reader: OpsReader): Promise<OpsRead<T>>;
  /** Forgets every value and failure; for tests. */
  reset(): void;
};

const NOT_PERFORMED: OpsReadTrace = { performed: false };

export function createOpsCache<T>(parse: Parser<T>, options: OpsCacheOptions): OpsCache<T> {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? OPS_READ_TIMEOUT_MS;
  let last: { value: T; at: number } | null = null;
  let failedAt: number | null = null;
  let inFlight: Promise<OpsRead<T>> | null = null;

  function fallback(at: number): T | null {
    return last !== null && at - last.at < OPS_STALE_MS ? last.value : null;
  }

  async function perform(reader: OpsReader): Promise<OpsRead<T>> {
    const started = now();
    let value: T | null = null;
    let reason = "";
    try {
      const outcome = await settleWithin(reader(), timeoutMs);
      if (outcome.timedOut) {
        reason = "timeout";
      } else if (outcome.value.error) {
        reason = "error";
      } else {
        value = parse(outcome.value.data);
        if (value === null) reason = "shape";
      }
    } catch {
      reason = "threw";
    }
    const finished = now();
    const ms = Math.max(0, finished - started);
    if (value !== null) {
      last = { value, at: finished };
      failedAt = null;
      return { value, trace: { performed: true, result: "ok", ms } };
    }
    failedAt = finished;
    console.error(`[ops-switch] read_failed source=${options.source} reason=${reason} ms=${ms}`);
    return { value: fallback(finished), trace: { performed: true, result: "failed", ms } };
  }

  return {
    async read(reader) {
      const at = now();
      if (last !== null && at - last.at < OPS_FRESH_MS) {
        return { value: last.value, trace: NOT_PERFORMED };
      }
      if (failedAt !== null && at - failedAt < OPS_RETRY_BACKOFF_MS) {
        return { value: fallback(at), trace: NOT_PERFORMED };
      }
      if (inFlight !== null) {
        const joined = await inFlight;
        return { value: joined.value, trace: NOT_PERFORMED };
      }
      inFlight = perform(reader);
      try {
        return await inFlight;
      } finally {
        inFlight = null;
      }
    },
    reset() {
      last = null;
      failedAt = null;
      inFlight = null;
    },
  };
}

/** One cache for the server's read of every switch. */
const switchStateCache = createOpsCache(parseSwitchRows, { source: "server" });

/**
 * Every switch, from the instance's cache or one read of ops_switches. Null
 * means no usable value: nothing is stopped.
 */
export async function readOpsSwitches(reader: OpsReader): Promise<OpsSwitchState | null> {
  return (await switchStateCache.read(reader)).value;
}

/** For tests. */
export function resetOpsSwitchesCache(): void {
  switchStateCache.reset();
}

/**
 * The pages of the app proper: the ones a stopped app would answer for. The
 * list holds paths and the paths under them, and nothing that only starts
 * with the same letters.
 */
export const APP_SCREEN_PREFIXES = [
  "/dashboard",
  "/money",
  "/settings",
  "/chat",
  "/plan",
  "/survey",
  "/forgot-password",
] as const;

export function isAppScreenPath(pathname: string): boolean {
  return APP_SCREEN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}
