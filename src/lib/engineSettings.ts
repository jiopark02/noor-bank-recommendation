/**
 * The settings a user can choose for the finance engine. This module is pure:
 * no client, no clock, no storage, so the server and the screens share it.
 */

/**
 * The largest safety floor a user can store, in cents.
 *
 * The engine adds the floor to other amounts and refuses an answer outside the
 * safe integer range. With the floor at most this value, the floor's own share
 * of that range stays small: an answer leaves the range only when the amounts
 * the floor is added to are already within this value of the range's end. It
 * is no guarantee on its own, since those other amounts carry no limit.
 *
 * The table's check holds the same value, and the value fits the column's
 * integer type.
 */
export const CUSHION_FLOOR_MAX_CENTS = 1_000_000_000;

/**
 * What a user chose for the engine, as it is stored:
 *   default - nothing is stored, so the engine's own default applies
 *   user    - a safety floor in cents, and when it was last set (the stored
 *             timestamp, as the database wrote it)
 */
export type EngineSetting =
  | { kind: "default" }
  | { kind: "user"; cushionFloorCents: number; updatedAt: string };

/** Whether a value is a safety floor the table accepts: whole cents, 0 to the limit. */
export function isFloorCents(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= CUSHION_FLOOR_MAX_CENTS
  );
}
