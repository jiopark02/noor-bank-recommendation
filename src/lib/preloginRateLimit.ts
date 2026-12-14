import { createHmac, hkdfSync } from "crypto";

/**
 * preloginRateLimit — a per-network request limit for the routes that answer
 * callers who are not signed in, through prelogin_request_claim and
 * prelogin_request_prune (migration 20261213120000_prelogin_request_limits.sql).
 * A claim that passes is recorded by the same call, so a route does its work
 * only on "claimed".
 *
 *   claimed  the function answered true: serve the request.
 *   held     the function answered false: this network is over the limit of
 *            this bucket for the current window. Answer 429.
 *   error    anything else (no hash key, an error, a throw, an answer that is
 *            not a boolean). Fail-closed: answer 503. A missing function
 *            lands here, which is why the migration is applied before the
 *            callers are deployed.
 *
 * THE KEY
 * The caller's network is read from x-real-ip, or else the first entry of
 * x-forwarded-for. An IPv4 address counts by itself; an IPv6 address counts
 * by its /64 prefix, since one subscriber is commonly handed a whole /64; an
 * IPv4-mapped IPv6 address counts as its IPv4 address. A header that is
 * missing or does not parse puts the request in one shared "unknown" key:
 * never a pass.
 *
 * THE HASH
 * Only an HMAC of the network key is sent to the database, keyed by a key
 * derived (HKDF-SHA256) from the service-role key under the fixed label
 * PRELOGIN_KEY_LABEL, which nothing else derives from. An unkeyed hash of an
 * IPv4 address is reversed by trying every address; this one is not, without
 * the service-role key. Without a usable service-role key no hash is made, no
 * rpc is called and the claim is an error.
 *
 * The rpc is injected so this module holds no client. Only preloginGate
 * logs, one fixed-field line per refusal. An "error" outcome carries a
 * cause for that line, in the shape plaidLinkTokenLimit.ts uses: a code of
 * 1-16 upper-case letters or digits copied as is, else a lower-case label.
 * The error's message, details and hint are never read.
 */

/** Requests one network may make to one bucket inside one window. */
export const PRELOGIN_REQUEST_LIMIT = 10;

/** The window's length, in seconds. It starts at the first request inside it. */
export const PRELOGIN_WINDOW_SECONDS = 3600;

/**
 * How long a row is kept after its window started, in seconds. It must be at
 * least the window's length, or a prune would reset a window still running.
 */
export const PRELOGIN_RETENTION_SECONDS = 86_400;

export type PreloginBucket = "signup" | "resend" | "waitlist";

/** Used only to derive the hash key; no other derivation uses this label. */
export const PRELOGIN_KEY_LABEL = "noor/prelogin-ip/hmac-sha256/v1";

export type PreloginLimitMode = "off" | "enforce";

/**
 * PRELOGIN_IP_LIMIT_MODE. Exactly "off" skips the claim; any other value,
 * unset and empty included, enforces. No trimming or case folding.
 */
export function resolvePreloginLimitMode(raw: string | undefined): PreloginLimitMode {
  return raw === "off" ? "off" : "enforce";
}

// ---- the network key ----

export const UNKNOWN_NETWORK_KEY = "unknown";

const IPV4_OCTET = /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const IPV6_GROUP = /^[0-9a-fA-F]{1,4}$/;

/** The four octets of a dotted-decimal IPv4 address, or null. */
function parseIpv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!IPV4_OCTET.test(part)) return null;
    octets.push(Number(part));
  }
  return octets;
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function parseIpv6(text: string): number[] | null {
  let s = text;
  // A dotted IPv4 tail stands for the last two groups.
  const lastColon = s.lastIndexOf(":");
  if (lastColon === -1) return null;
  const tail = s.slice(lastColon + 1);
  if (tail.indexOf(".") !== -1) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    s =
      s.slice(0, lastColon + 1) +
      ((v4[0] << 8) | v4[1]).toString(16) +
      ":" +
      ((v4[2] << 8) | v4[3]).toString(16);
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;

  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const g of part.split(":")) {
      if (!IPV6_GROUP.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };

  const head = toGroups(halves[0]);
  if (!head) return null;
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const rest = toGroups(halves[1]);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  // "::" stands for at least one group.
  if (missing < 1) return null;
  const zeros: number[] = [];
  for (let i = 0; i < missing; i++) zeros.push(0);
  return head.concat(zeros, rest);
}

/** The counting key for one address as written, or UNKNOWN_NETWORK_KEY. */
export function networkKeyForAddress(raw: string): string {
  let text = raw.trim();
  if (text.length === 0 || text.length > 64) return UNKNOWN_NETWORK_KEY;
  if (text.charAt(0) === "[" && text.charAt(text.length - 1) === "]") {
    text = text.slice(1, -1);
  }
  // A zone id names an interface on the sender's side; it is not part of the
  // address that reached us.
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);

  const v4 = parseIpv4(text);
  if (v4) return `v4:${v4.join(".")}`;

  const v6 = parseIpv6(text);
  if (!v6) return UNKNOWN_NETWORK_KEY;

  // ::ffff:a.b.c.d is an IPv4 client; count it as that address.
  if (
    v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 &&
    v6[4] === 0 && v6[5] === 0xffff
  ) {
    return `v4:${v6[6] >> 8}.${v6[6] & 0xff}.${v6[7] >> 8}.${v6[7] & 0xff}`;
  }
  return `v6:${v6.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

export type HeaderReader = { get(name: string): string | null };

/**
 * The counting key for a request: x-real-ip when present, else the first
 * entry of x-forwarded-for; UNKNOWN_NETWORK_KEY when neither gives an
 * address.
 */
export function clientNetworkKey(headers: HeaderReader): string {
  const real = headers.get("x-real-ip");
  if (real !== null && real.trim() !== "") {
    return networkKeyForAddress(real);
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded !== null) {
    const first = forwarded.split(",")[0];
    if (first.trim() !== "") return networkKeyForAddress(first);
  }
  return UNKNOWN_NETWORK_KEY;
}

// ---- the hash ----

/**
 * The hash key, derived from the service-role key, or null when there is no
 * usable service-role key.
 */
export function derivePreloginKey(serviceRoleKey: string | undefined): Buffer | null {
  if (typeof serviceRoleKey !== "string" || serviceRoleKey.trim().length === 0) {
    return null;
  }
  const derived = hkdfSync(
    "sha256",
    Buffer.from(serviceRoleKey, "utf8"),
    Buffer.alloc(0),
    Buffer.from(PRELOGIN_KEY_LABEL, "utf8"),
    32
  );
  return Buffer.from(derived);
}

/** HMAC-SHA256 of the network key, 64 lower-case hex characters. */
export function hashNetworkKey(key: Buffer, networkKey: string): string {
  return createHmac("sha256", key).update(networkKey, "utf8").digest("hex");
}

// ---- the claim ----

export type PreloginClaim = "claimed" | "held" | "error";

export type PreloginClaimResult =
  | { claim: "claimed" }
  | { claim: "held" }
  | { claim: "error"; cause: string };

export type PreloginClaimRpc = (
  fn: "prelogin_request_claim",
  args: {
    p_bucket: PreloginBucket;
    p_key_hash: string;
    p_max_count: number;
    p_window_seconds: number;
  }
) => PromiseLike<{ data: unknown; error: unknown }>;

const RPC_ERROR_CODE_SHAPE = /^[A-Z0-9]{1,16}$/;

function rpcErrorCause(error: unknown): string {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  return typeof code === "string" && RPC_ERROR_CODE_SHAPE.test(code)
    ? code
    : "rpc_error";
}

/**
 * Claims one request of `bucket` for the network the headers name. Only the
 * bucket, the hash and the two limit values reach the rpc.
 */
export async function claimPreloginRequest(
  rpc: PreloginClaimRpc,
  bucket: PreloginBucket,
  headers: HeaderReader,
  serviceRoleKey: string | undefined
): Promise<PreloginClaimResult> {
  let keyHash: string;
  try {
    const key = derivePreloginKey(serviceRoleKey);
    if (!key) return { claim: "error", cause: "no_key" };
    keyHash = hashNetworkKey(key, clientNetworkKey(headers));
  } catch {
    return { claim: "error", cause: "hash_failed" };
  }

  let answer: { data: unknown; error: unknown };
  try {
    answer = await rpc("prelogin_request_claim", {
      p_bucket: bucket,
      p_key_hash: keyHash,
      p_max_count: PRELOGIN_REQUEST_LIMIT,
      p_window_seconds: PRELOGIN_WINDOW_SECONDS,
    });
  } catch {
    return { claim: "error", cause: "throw" };
  }
  try {
    const { data, error } = answer;
    if (error) return { claim: "error", cause: rpcErrorCause(error) };
    if (data === true) return { claim: "claimed" };
    if (data === false) return { claim: "held" };
    return { claim: "error", cause: "bad_answer" };
  } catch {
    return { claim: "error", cause: "bad_answer" };
  }
}

export const PRELOGIN_LIMIT_CODE = "PRELOGIN_RATE_LIMITED";
export const PRELOGIN_CHECK_CODE = "PRELOGIN_CHECK_UNAVAILABLE";

export const PRELOGIN_LIMIT_MESSAGE =
  "Too many attempts from this network. Please wait a while and try again.";
export const PRELOGIN_CHECK_MESSAGE = "Please try again later.";

/** The response for a claim that did not pass, or null to go on. */
export function preloginClaimRefusal(
  claim: PreloginClaim
): {
  status: 429 | 503;
  body: { success: false; code: string; message: string };
} | null {
  if (claim === "claimed") return null;
  if (claim === "held") {
    return {
      status: 429,
      body: { success: false, code: PRELOGIN_LIMIT_CODE, message: PRELOGIN_LIMIT_MESSAGE },
    };
  }
  return {
    status: 503,
    body: { success: false, code: PRELOGIN_CHECK_CODE, message: PRELOGIN_CHECK_MESSAGE },
  };
}

// ---- the route gate ----

export type PreloginGateOptions = {
  rpc: PreloginClaimRpc;
  bucket: PreloginBucket;
  headers: HeaderReader;
  /** PRELOGIN_IP_LIMIT_MODE as read. */
  mode: string | undefined;
  /** SUPABASE_SERVICE_ROLE_KEY as read. */
  serviceRoleKey: string | undefined;
};

/**
 * What a route calls before it does any work for the request: null to go on,
 * or the response to answer with. With the mode exactly "off" no claim is
 * made. A refusal writes one console line built here from fixed fields: the
 * bucket, the outcome and, for an error, its cause. Never an address, a hash
 * or anything from the body. This is the one place in this module that logs,
 * so no route adds a log call of its own for the limit.
 */
export async function preloginGate(
  options: PreloginGateOptions
): Promise<ReturnType<typeof preloginClaimRefusal>> {
  if (resolvePreloginLimitMode(options.mode) === "off") return null;
  const result = await claimPreloginRequest(
    options.rpc,
    options.bucket,
    options.headers,
    options.serviceRoleKey
  );
  if (result.claim === "held") {
    console.warn(`[prelogin-limit] bucket=${options.bucket} outcome=held`);
  } else if (result.claim === "error") {
    console.warn(
      `[prelogin-limit] bucket=${options.bucket} outcome=error code=${result.cause}`
    );
  }
  return preloginClaimRefusal(result.claim);
}

// ---- the prune ----

export type PreloginPruneRpc = (
  fn: "prelogin_request_prune",
  args: { p_retention_seconds: number }
) => PromiseLike<{ data: unknown; error: unknown }>;

export type PreloginPruneResult =
  | { ok: true; deleted: number }
  | { ok: false; cause: string };

/** Deletes rows whose window started at least the retention ago. */
export async function prunePreloginRequests(
  rpc: PreloginPruneRpc
): Promise<PreloginPruneResult> {
  let answer: { data: unknown; error: unknown };
  try {
    answer = await rpc("prelogin_request_prune", {
      p_retention_seconds: PRELOGIN_RETENTION_SECONDS,
    });
  } catch {
    return { ok: false, cause: "throw" };
  }
  try {
    const { data, error } = answer;
    if (error) return { ok: false, cause: rpcErrorCause(error) };
    if (typeof data === "number" && Number.isInteger(data) && data >= 0) {
      return { ok: true, deleted: data };
    }
    return { ok: false, cause: "bad_answer" };
  } catch {
    return { ok: false, cause: "bad_answer" };
  }
}
