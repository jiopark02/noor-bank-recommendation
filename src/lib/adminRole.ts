import { settleWithin } from "@/lib/sessionFlow";

/**
 * An administrator's role (public.admin_users.role).
 *
 *   operator   may use every part of the monitoring room, cron run details
 *              included.
 *   executive  may not read cron run details.
 *
 * Any other stored value is no role: a reader that must decide refuses it.
 */

export const ADMIN_ROLES = ["operator", "executive"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** The value as a role, or null for anything that is not exactly one. */
export function asAdminRole(value: unknown): AdminRole | null {
  return value === "operator" || value === "executive" ? value : null;
}

/**
 * What the page middleware learns about the signed-in user from
 * admin_role_self(), called under the user's own session:
 *
 *   a role       the user is an administrator with that role;
 *   "none"       the function answered with no role (the user has no row);
 *   "unavailable" the call failed, threw, timed out, or answered something
 *               that is neither a role nor null.
 *
 * "unavailable" is never "none" and never a role: the caller refuses on it.
 */
export type AdminRoleRead = AdminRole | "none" | "unavailable";

/** How long the middleware waits for the role before it answers "unavailable". */
export const ADMIN_ROLE_READ_TIMEOUT_MS = 3000;

export type AdminRoleRpc = (
  fn: "admin_role_self"
) => PromiseLike<{ data: unknown; error: unknown }>;

export async function readOwnAdminRole(
  rpc: AdminRoleRpc,
  timeoutMs: number = ADMIN_ROLE_READ_TIMEOUT_MS
): Promise<AdminRoleRead> {
  try {
    const outcome = await settleWithin(rpc("admin_role_self"), timeoutMs);
    if (outcome.timedOut) return "unavailable";
    const { data, error } = outcome.value;
    if (error) return "unavailable";
    if (data === null) return "none";
    return asAdminRole(data) ?? "unavailable";
  } catch {
    return "unavailable";
  }
}
