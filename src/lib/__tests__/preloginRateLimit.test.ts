import { createHash, createHmac, hkdfSync } from "crypto";
import { describe, it, expect } from "vitest";
import {
  PRELOGIN_CHECK_CODE,
  PRELOGIN_CHECK_MESSAGE,
  PRELOGIN_KEY_LABEL,
  PRELOGIN_LIMIT_CODE,
  PRELOGIN_LIMIT_MESSAGE,
  PRELOGIN_REQUEST_LIMIT,
  PRELOGIN_RETENTION_SECONDS,
  PRELOGIN_WINDOW_SECONDS,
  UNKNOWN_NETWORK_KEY,
  claimPreloginRequest,
  clientNetworkKey,
  derivePreloginKey,
  hashNetworkKey,
  networkKeyForAddress,
  preloginClaimRefusal,
  prunePreloginRequests,
  resolvePreloginLimitMode,
  type PreloginClaimRpc,
  type PreloginPruneRpc,
} from "../preloginRateLimit";

/**
 * preloginRateLimit, executed. The rpc is a recording fake; the hash runs
 * for real.
 *
 * Mutations and the test each one turns red:
 *   an IPv6 address counted whole instead of by /64                -> PL3
 *   a missing or unparsable header passed instead of one shared key -> PL3
 *   x-forwarded-for preferred over x-real-ip, or its last entry used -> PL3
 *   the raw address, or an unkeyed sha256 of it, sent as the key   -> PL4
 *   the hash key not derived under its own label                   -> PL4
 *   an rpc error, a throw or a non-boolean answer read as claimed  -> PL5
 *   no service-role key read as a pass                             -> PL5
 *   the address put in the rpc arguments                           -> PL6
 *   anything but exactly "off" turning the limit off               -> PL11
 *   a retention shorter than the window                            -> PL12
 */

const SERVICE_KEY = "sentinel-service-role-key-71f3";

function headers(values: Record<string, string>): { get(name: string): string | null } {
  return {
    get: (name: string) =>
      Object.prototype.hasOwnProperty.call(values, name.toLowerCase())
        ? values[name.toLowerCase()]
        : null,
  };
}

function recordingRpc(answer: { data: unknown; error: unknown } | "throw") {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc: PreloginClaimRpc = async (fn, args) => {
    calls.push({ fn, args: { ...args } });
    if (answer === "throw") throw new Error("sentinel-rpc-throw");
    return answer;
  };
  return { rpc, calls };
}

function expectedKey(serviceKey: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(serviceKey, "utf8"),
      Buffer.alloc(0),
      Buffer.from("noor/prelogin-ip/hmac-sha256/v1", "utf8"),
      32
    )
  );
}

describe("PL3 the network key", () => {
  it.each([
    ["203.0.113.7", "v4:203.0.113.7"],
    [" 203.0.113.7 ", "v4:203.0.113.7"],
    ["2001:db8:85a3:1234:5678:8a2e:370:7334", "v6:2001:db8:85a3:1234::/64"],
    ["2001:DB8:85A3:1234::1", "v6:2001:db8:85a3:1234::/64"],
    ["[2001:db8:85a3:1234::1]", "v6:2001:db8:85a3:1234::/64"],
    ["fe80::1%eth0", "v6:fe80:0:0:0::/64"],
    ["::1", "v6:0:0:0:0::/64"],
    ["::ffff:198.51.100.9", "v4:198.51.100.9"],
    ["::ffff:c633:6409", "v4:198.51.100.9"],
    ["64:ff9b::198.51.100.9", "v6:64:ff9b:0:0::/64"],
  ])("%j counts as %j", (address, key) => {
    expect(networkKeyForAddress(address)).toBe(key);
  });

  it("two IPv6 addresses in the same /64 share one key; another /64 does not", () => {
    const a = networkKeyForAddress("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    const b = networkKeyForAddress("2001:db8:1:2::9");
    const c = networkKeyForAddress("2001:db8:1:3::9");
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it.each([
    [""],
    ["   "],
    ["not-an-address"],
    ["256.1.1.1"],
    ["1.2.3"],
    ["01.2.3.4"],
    ["1.2.3.4:8080"],
    ["1:2:3:4:5:6:7:8:9"],
    ["1::2::3"],
    ["1:2:3:4:5:6:7:8::"],
    ["12345::1"],
    ["x".repeat(65)],
  ])("%j is the shared unknown key", (address) => {
    expect(networkKeyForAddress(address)).toBe(UNKNOWN_NETWORK_KEY);
  });

  it("x-real-ip comes first; else the first x-forwarded-for entry; else unknown", () => {
    expect(
      clientNetworkKey(headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" }))
    ).toBe("v4:203.0.113.7");
    expect(
      clientNetworkKey(headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1, 10.0.0.2" }))
    ).toBe("v4:198.51.100.1");
    expect(clientNetworkKey(headers({ "x-real-ip": "  ", "x-forwarded-for": "198.51.100.1" }))).toBe(
      "v4:198.51.100.1"
    );
    expect(clientNetworkKey(headers({}))).toBe(UNKNOWN_NETWORK_KEY);
    expect(clientNetworkKey(headers({ "x-forwarded-for": "" }))).toBe(UNKNOWN_NETWORK_KEY);
    expect(clientNetworkKey(headers({ "x-real-ip": "garbage" }))).toBe(UNKNOWN_NETWORK_KEY);
  });
});

describe("PL4 the stored value is a keyed hash", () => {
  it("the key is HKDF-SHA256 of the service-role key under the fixed label", () => {
    expect(PRELOGIN_KEY_LABEL).toBe("noor/prelogin-ip/hmac-sha256/v1");
    expect(derivePreloginKey(SERVICE_KEY)).toEqual(expectedKey(SERVICE_KEY));
  });

  it("no usable service-role key derives no key", () => {
    expect(derivePreloginKey(undefined)).toBeNull();
    expect(derivePreloginKey("")).toBeNull();
    expect(derivePreloginKey("   ")).toBeNull();
  });

  it("the claim sends the HMAC of the network key: not the address, not an unkeyed hash", async () => {
    const { rpc, calls } = recordingRpc({ data: true, error: null });
    await claimPreloginRequest(rpc, "signup", headers({ "x-real-ip": "203.0.113.7" }), SERVICE_KEY);
    expect(calls).toHaveLength(1);
    const sent = calls[0].args.p_key_hash as string;
    expect(sent).toMatch(/^[0-9a-f]{64}$/);
    expect(sent).toBe(
      createHmac("sha256", expectedKey(SERVICE_KEY)).update("v4:203.0.113.7", "utf8").digest("hex")
    );
    expect(sent).not.toBe(createHash("sha256").update("203.0.113.7").digest("hex"));
    expect(sent).not.toBe(createHash("sha256").update("v4:203.0.113.7").digest("hex"));
    expect(JSON.stringify(calls)).not.toContain("203.0.113.7");
  });

  it("another service-role key gives another hash for the same network", () => {
    const one = hashNetworkKey(expectedKey(SERVICE_KEY), "v4:203.0.113.7");
    const two = hashNetworkKey(expectedKey("another-key"), "v4:203.0.113.7");
    expect(one).not.toBe(two);
  });
});

describe("PL5 a claim that cannot be decided is an error, never a pass", () => {
  it.each([
    ["true", { data: true, error: null }, { claim: "claimed" }],
    ["false", { data: false, error: null }, { claim: "held" }],
    ["an error with a code", { data: true, error: { code: "42883", message: "sentinel" } }, { claim: "error", cause: "42883" }],
    ["an error with a code of another shape", { data: null, error: { code: "bad code", message: "x" } }, { claim: "error", cause: "rpc_error" }],
    ["null", { data: null, error: null }, { claim: "error", cause: "bad_answer" }],
    ["a string", { data: "true", error: null }, { claim: "error", cause: "bad_answer" }],
    ["a number", { data: 1, error: null }, { claim: "error", cause: "bad_answer" }],
    ["a throw", "throw" as const, { claim: "error", cause: "throw" }],
  ])("the rpc answering %s", async (_label, answer, expected) => {
    const { rpc } = recordingRpc(answer);
    const result = await claimPreloginRequest(rpc, "resend", headers({}), SERVICE_KEY);
    expect(result).toEqual(expected);
  });

  it.each([[undefined], [""], ["  "]])(
    "service-role key %j: error no_key, and no rpc call",
    async (serviceKey) => {
      const { rpc, calls } = recordingRpc({ data: true, error: null });
      const result = await claimPreloginRequest(rpc, "waitlist", headers({}), serviceKey);
      expect(result).toEqual({ claim: "error", cause: "no_key" });
      expect(calls).toEqual([]);
    }
  );

  it("held is 429 and error is 503, each with its own code; claimed goes on", () => {
    expect(preloginClaimRefusal("claimed")).toBeNull();
    expect(preloginClaimRefusal("held")).toEqual({
      status: 429,
      body: { success: false, code: PRELOGIN_LIMIT_CODE, message: PRELOGIN_LIMIT_MESSAGE },
    });
    expect(preloginClaimRefusal("error")).toEqual({
      status: 503,
      body: { success: false, code: PRELOGIN_CHECK_CODE, message: PRELOGIN_CHECK_MESSAGE },
    });
    expect(PRELOGIN_LIMIT_MESSAGE).toBe(
      "Too many attempts from this network. Please wait a while and try again."
    );
    expect(PRELOGIN_CHECK_MESSAGE).toBe("Please try again later.");
  });
});

describe("PL6 the rpc arguments", () => {
  it("are exactly the bucket, the hash and the two limit values", async () => {
    const { rpc, calls } = recordingRpc({ data: true, error: null });
    await claimPreloginRequest(
      rpc,
      "waitlist",
      headers({ "x-forwarded-for": "198.51.100.1" }),
      SERVICE_KEY
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("prelogin_request_claim");
    expect(Object.keys(calls[0].args).sort()).toEqual([
      "p_bucket",
      "p_key_hash",
      "p_max_count",
      "p_window_seconds",
    ]);
    expect(calls[0].args.p_bucket).toBe("waitlist");
    expect(calls[0].args.p_max_count).toBe(PRELOGIN_REQUEST_LIMIT);
    expect(calls[0].args.p_window_seconds).toBe(PRELOGIN_WINDOW_SECONDS);
  });

  it("the bucket names fit the table's bucket shape", () => {
    for (const bucket of ["signup", "resend", "waitlist"]) {
      expect(bucket).toMatch(/^[a-z_]{1,32}$/);
    }
  });
});

describe("PL11 the mode switch", () => {
  it("exactly \"off\" turns it off; everything else enforces", () => {
    expect(resolvePreloginLimitMode("off")).toBe("off");
    for (const raw of [undefined, "", "OFF", " off", "off ", "false", "0", "disabled", "observe"]) {
      expect(resolvePreloginLimitMode(raw)).toBe("enforce");
    }
  });
});

describe("PL12 the limit values", () => {
  it("are ten per hour, kept for a day", () => {
    expect(PRELOGIN_REQUEST_LIMIT).toBe(10);
    expect(PRELOGIN_WINDOW_SECONDS).toBe(3600);
    expect(PRELOGIN_RETENTION_SECONDS).toBe(86_400);
  });

  it("the retention is at least the window, so a prune never resets a running window", () => {
    expect(PRELOGIN_RETENTION_SECONDS).toBeGreaterThanOrEqual(PRELOGIN_WINDOW_SECONDS);
  });
});

describe("the prune call", () => {
  function pruneRpc(answer: { data: unknown; error: unknown } | "throw") {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const rpc: PreloginPruneRpc = async (fn, args) => {
      calls.push({ fn, args: { ...args } });
      if (answer === "throw") throw new Error("sentinel-rpc-throw");
      return answer;
    };
    return { rpc, calls };
  }

  it("passes the retention and answers the count", async () => {
    const { rpc, calls } = pruneRpc({ data: 4, error: null });
    expect(await prunePreloginRequests(rpc)).toEqual({ ok: true, deleted: 4 });
    expect(calls).toEqual([
      { fn: "prelogin_request_prune", args: { p_retention_seconds: PRELOGIN_RETENTION_SECONDS } },
    ]);
  });

  it.each([
    ["an error", { data: null, error: { code: "P0001", message: "sentinel" } }, "P0001"],
    ["a throw", "throw" as const, "throw"],
    ["a string", { data: "4", error: null }, "bad_answer"],
    ["a negative count", { data: -1, error: null }, "bad_answer"],
    ["a fraction", { data: 1.5, error: null }, "bad_answer"],
  ])("%s is a failure with its cause", async (_label, answer, cause) => {
    const { rpc } = pruneRpc(answer);
    expect(await prunePreloginRequests(rpc)).toEqual({ ok: false, cause });
  });
});
