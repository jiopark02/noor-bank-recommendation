import { validatePassword } from "./validation";

/**
 * The password rule the server applies before it writes a password, and the
 * signup screen applies before it sends one: the same character rules as
 * validatePassword (at least 8 characters; a lowercase letter, an uppercase
 * letter, a digit and one of PASSWORD_SYMBOLS), plus a ceiling of 72 bytes of
 * UTF-8. The ceiling is the length the Auth server hashes; a longer password
 * would be refused there or silently cut, so it is refused here first.
 *
 * Supabase Auth may still refuse a password this accepts, for instance one
 * found in a known breach; the caller maps that refusal separately.
 */

export const PASSWORD_MAX_BYTES = 72;

export type PasswordRefusal = "not_string" | "too_long" | "policy";

export type ServerPasswordCheck =
  | { ok: true; password: string }
  | { ok: false; reason: PasswordRefusal };

/** The UTF-8 length of a string, counted without a Buffer (runs in the browser). */
export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function checkPasswordForServer(value: unknown): ServerPasswordCheck {
  if (typeof value !== "string") {
    return { ok: false, reason: "not_string" };
  }
  if (utf8ByteLength(value) > PASSWORD_MAX_BYTES) {
    return { ok: false, reason: "too_long" };
  }
  if (!validatePassword(value).isValid) {
    return { ok: false, reason: "policy" };
  }
  return { ok: true, password: value };
}

/** What a password screen shows while the password is over the byte ceiling. */
export const PASSWORD_TOO_LONG_NOTICE = `Use at most ${PASSWORD_MAX_BYTES} bytes. Some characters, like emoji, count as more than one.`;

/**
 * PASSWORD_TOO_LONG_NOTICE when checkPasswordForServer refuses the value as
 * too long, otherwise null. A screen that shows it judges the ceiling through
 * the same function the server applies, so no screen keeps a limit of its own.
 */
export function passwordLimitNotice(value: string): string | null {
  const check = checkPasswordForServer(value);
  return !check.ok && check.reason === "too_long" ? PASSWORD_TOO_LONG_NOTICE : null;
}
