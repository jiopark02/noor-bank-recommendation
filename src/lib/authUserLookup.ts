/**
 * authUserLookup — asks the database whether an email address belongs to an
 * Auth user, and whether that user has confirmed it, through
 * auth_user_lookup_by_email (migration
 * 20261129120000_auth_user_lookup_by_email.sql). The function runs as its
 * owner because service_role cannot read auth.users; it matches live,
 * non-SSO users by lower-cased address and returns at most two rows, so that
 * more than one match reaches the error branch below.
 *
 *   none   the function answered with no row.
 *   found  one row with a uuid id and a boolean confirmed flag.
 *   error  anything else: an error, a throw, more than one row, or a row of
 *          another shape. Callers treat it as "send nothing" (fail-closed). A
 *          missing function lands here, which is why the migration is applied
 *          before the callers are deployed.
 *
 * This is the only module that names the database function. The rpc is
 * injected so this module holds no client. It never logs and never returns
 * the address; the caller logs the outcome with its own context.
 */

export type AuthUserLookup =
  | { kind: "none" }
  | { kind: "found"; userId: string; confirmed: boolean }
  | { kind: "error" };

export type AuthUserLookupRpc = (
  fn: "auth_user_lookup_by_email",
  args: { p_email: string }
) => PromiseLike<{ data: unknown; error: unknown }>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function lookupAuthUserByEmail(
  rpc: AuthUserLookupRpc,
  email: string
): Promise<AuthUserLookup> {
  try {
    const { data, error } = await rpc("auth_user_lookup_by_email", {
      p_email: email,
    });
    if (error) return { kind: "error" };
    if (!Array.isArray(data)) return { kind: "error" };
    if (data.length === 0) return { kind: "none" };
    if (data.length !== 1) return { kind: "error" };

    const row = data[0];
    if (typeof row !== "object" || row === null) return { kind: "error" };
    const userId = (row as Record<string, unknown>).user_id;
    const confirmed = (row as Record<string, unknown>).email_confirmed;
    if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) {
      return { kind: "error" };
    }
    if (typeof confirmed !== "boolean") return { kind: "error" };
    return { kind: "found", userId, confirmed };
  } catch {
    return { kind: "error" };
  }
}
