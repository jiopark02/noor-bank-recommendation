import { describe, it, expect } from "vitest";
import {
  hasPasswordUnsetMark,
  PASSWORD_SET_CODES,
  setInitialPassword,
  type PasswordSetAuthUser,
  type PasswordSetDeps,
  type PasswordSetUpdate,
} from "../passwordSet";

/**
 * setInitialPassword, executed with fakes for the Auth server.
 *
 * Mutations and the test each one turns red:
 *   any password check removed                          -> PS1
 *   the mark check removed                              -> PS3
 *   the mark read loosely (truthy, or "true")           -> PS4
 *   the mark taken from anywhere but getAuthUser        -> PS3 (the read is the only source)
 *   the write split into two calls                      -> PS5
 *   app_metadata sent back whole, or another key added  -> PS5
 *   weak_password not mapped, or other failures as 200  -> PS6, PS7
 *   Auth error text in a body, or a secret in a log     -> PS8
 */

const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const GOOD = "Abcdef1!";
const SECRET_TEXT = "sentinel-auth-error-text-77aa";

type Fakes = {
  deps: PasswordSetDeps;
  reads: string[];
  writes: Array<{ userId: string; attributes: PasswordSetUpdate }>;
  logs: string[];
};

function fakes(options: {
  user?: PasswordSetAuthUser | null;
  readError?: unknown;
  readThrows?: boolean;
  writeError?: unknown;
  writeThrows?: boolean;
} = {}): Fakes {
  const reads: string[] = [];
  const writes: Array<{ userId: string; attributes: PasswordSetUpdate }> = [];
  const logs: string[] = [];
  const user =
    options.user === undefined
      ? { appMetadata: { provider: "email", providers: ["email"], password_unset: true } }
      : options.user;
  const deps: PasswordSetDeps = {
    getAuthUser: async (userId) => {
      reads.push(userId);
      if (options.readThrows) throw new Error(SECRET_TEXT);
      if (options.readError) return { user: null, error: options.readError };
      return { user, error: null };
    },
    updateUser: async (userId, attributes) => {
      writes.push({ userId, attributes });
      if (options.writeThrows) throw new Error(SECRET_TEXT);
      return { error: options.writeError ?? null };
    },
    log: (line) => logs.push(line),
  };
  return { deps, reads, writes, logs };
}

describe("setInitialPassword", () => {
  it("PS0 a marked account gets the password, and the answer is 200", async () => {
    const f = fakes();
    const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
    expect(result).toEqual({ status: 200, body: { status: "password_set" } });
    expect(f.reads).toEqual([USER_ID]);
    expect(f.logs).toEqual(["[set-password] outcome=set"]);
  });

  it.each([
    [{ password: 12345678 }, "not_string"],
    [{ password: { a: 1 } }, "not_string"],
    [{}, "not_string"],
    [null, "not_string"],
    [["Abcdef1!"], "not_string"],
    [{ password: "Abcde1!" }, "policy"],
    [{ password: "abcdef1!" }, "policy"],
    [{ password: "Abcdefg1" }, "policy"],
    [{ password: GOOD + "a".repeat(65) }, "too_long"],
  ])("PS1 %j is 400 PASSWORD_INVALID with nothing read or written", async (body, reason) => {
    const f = fakes();
    const result = await setInitialPassword(USER_ID, body, f.deps);
    expect(result.status).toBe(400);
    expect(result.body.code).toBe(PASSWORD_SET_CODES.PASSWORD_INVALID);
    expect(f.reads).toEqual([]);
    expect(f.writes).toEqual([]);
    expect(f.logs).toEqual(["[set-password] outcome=invalid_" + reason]);
  });

  it("PS2 a failed or thrown read is 503 and writes nothing", async () => {
    for (const options of [{ readError: { code: "unexpected_failure" } }, { readThrows: true }]) {
      const f = fakes(options);
      const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
      expect(result.status).toBe(503);
      expect(result.body.code).toBe(PASSWORD_SET_CODES.PASSWORD_SET_UNAVAILABLE);
      expect(f.writes).toEqual([]);
    }
  });

  it("PS3 an account without the mark, or no account, is 409 and nothing is written", async () => {
    for (const user of [
      { appMetadata: { provider: "email", providers: ["email"] } },
      { appMetadata: {} },
      null,
    ]) {
      const f = fakes({ user });
      const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
      expect(result.status).toBe(409);
      expect(result.body.code).toBe(PASSWORD_SET_CODES.PASSWORD_ALREADY_SET);
      expect(f.writes).toEqual([]);
    }
  });

  it.each([["true"], [1], [{}], [null], [false]])(
    "PS4 a mark of %j is not the mark",
    async (value) => {
      expect(hasPasswordUnsetMark({ password_unset: value })).toBe(false);
      const f = fakes({ user: { appMetadata: { password_unset: value } } });
      const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
      expect(result.status).toBe(409);
      expect(f.writes).toEqual([]);
    }
  );

  it("PS5 one write carries the password and clears only the mark", async () => {
    const f = fakes();
    await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
    expect(f.writes).toEqual([
      {
        userId: USER_ID,
        attributes: { password: GOOD, app_metadata: { password_unset: null } },
      },
    ]);
    expect(Object.keys(f.writes[0].attributes).sort()).toEqual(["app_metadata", "password"]);
    expect(Object.keys(f.writes[0].attributes.app_metadata)).toEqual(["password_unset"]);
  });

  it("PS6 a weak_password refusal is 400 WEAK_PASSWORD", async () => {
    const f = fakes({ writeError: { code: "weak_password", status: 422, message: SECRET_TEXT } });
    const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
    expect(result.status).toBe(400);
    expect(result.body.code).toBe(PASSWORD_SET_CODES.WEAK_PASSWORD);
    expect(f.logs).toEqual(["[set-password] outcome=weak_password code=weak_password"]);
  });

  it("PS7 any other failed or thrown write is 502, never a success", async () => {
    for (const options of [
      { writeError: { code: "unexpected_failure", message: SECRET_TEXT } },
      { writeError: new Error(SECRET_TEXT) },
      { writeThrows: true },
    ]) {
      const f = fakes(options);
      const result = await setInitialPassword(USER_ID, { password: GOOD }, f.deps);
      expect(result.status).toBe(502);
      expect(result.body.code).toBe(PASSWORD_SET_CODES.PASSWORD_SET_FAILED);
    }
  });

  it("PS8 no answer carries Auth error text, and no log line carries the password or the id", async () => {
    const texts: string[] = [];
    const logs: string[] = [];
    for (const options of [
      {},
      { readError: { code: "x", message: SECRET_TEXT } },
      { readThrows: true },
      { user: { appMetadata: {} } },
      { writeError: { code: "weak_password", message: SECRET_TEXT } },
      { writeError: { code: "unexpected_failure", message: SECRET_TEXT } },
      { writeThrows: true },
    ]) {
      const f = fakes(options);
      texts.push(JSON.stringify(await setInitialPassword(USER_ID, { password: GOOD }, f.deps)));
      logs.push(...f.logs);
    }
    const all = texts.join("\n") + "\n" + logs.join("\n");
    expect(all).not.toContain(SECRET_TEXT);
    expect(logs.join("\n")).not.toContain(GOOD);
    expect(logs.join("\n")).not.toContain(USER_ID);
    expect(logs.length).toBe(7);
  });
});
