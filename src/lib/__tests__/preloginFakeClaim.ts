/**
 * A stand-in for prelogin_request_claim for route tests: it counts per
 * (bucket, key hash) and passes while the count is below p_max_count, as the
 * function's upsert does inside one window. It records every call's
 * arguments. The window's end is not modelled; the migration probe and the
 * database hold that.
 */
export type ClaimArgs = {
  p_bucket: string;
  p_key_hash: string;
  p_max_count: number;
  p_window_seconds: number;
};

export function makeFakeClaim() {
  const counts = new Map<string, number>();
  const calls: ClaimArgs[] = [];
  let forced: { data: unknown; error: unknown } | "throw" | null = null;

  return {
    calls,
    /** Make every later call answer this instead of counting. */
    force(answer: { data: unknown; error: unknown } | "throw" | null): void {
      forced = answer;
    },
    reset(): void {
      counts.clear();
      calls.length = 0;
      forced = null;
    },
    async claim(args: ClaimArgs): Promise<{ data: unknown; error: unknown }> {
      calls.push({ ...args });
      if (forced === "throw") throw new Error("sentinel-claim-throw");
      if (forced) return forced;
      const key = `${args.p_bucket}|${args.p_key_hash}`;
      const used = counts.get(key) ?? 0;
      if (used >= args.p_max_count) return { data: false, error: null };
      counts.set(key, used + 1);
      return { data: true, error: null };
    },
  };
}
