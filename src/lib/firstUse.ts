import { dayNumber, fromDayNumber, parseTimestampMs } from "./financeEngine/dates";

/**
 * Settling the calendar date a user first used the service. The database
 * records the moment. For a user who came after the table was created it is
 * when they first connected a bank. For a user who existed by then it is the
 * earlier of their sign-up and the earliest connection they still had, and
 * the sign-up alone when they never connected a bank. A missing record filled
 * in by hand with the insert in the migration's header can hold the sign-up
 * too. The date in the user's own time zone is worked out here, on the first
 * summary request that names a usable zone, and stored once. Pure: the store
 * and the zone's calendar are passed in.
 */

export type FirstUseRow = { firstUsedAt: string; firstUsedDate: string | null };

export type FirstUseStore = {
  read(userId: string): Promise<{ ok: true; row: FirstUseRow | null } | { ok: false; code: string }>;
  fixDate(
    userId: string,
    date: string
  ): Promise<
    { ok: true; word: "fixed" | "already_fixed" | "missing" } | { ok: false; code: string }
  >;
};

/**
 *   settled  a date is stored, by this request or an earlier one
 *   no_zone  the request named no usable time zone; the date stays empty
 *   missing  the user has a bank but no record of the first use
 *   failed   a read or a write failed, with a code
 */
export type FirstUseOutcome =
  | { kind: "settled" }
  | { kind: "no_zone" }
  | { kind: "missing" }
  | { kind: "failed"; code: string };

const MS_PER_DAY = 86400000;

/** Whether a date is within a day of the moment's UTC date, as the table requires. */
function isNear(date: string, moment: string): boolean {
  const day = dayNumber(date);
  const ms = parseTimestampMs(moment);
  if (day === null || ms === null) return false;
  const utcDay = dayNumber(fromDayNumber(Math.floor(ms / MS_PER_DAY)));
  return utcDay !== null && Math.abs(day - utcDay) <= 1;
}

/**
 * @param userId  The verified token's user id.
 * @param dateOf  The calendar date of a moment in the user's zone (null when
 *                it cannot be told), or null when the request named no usable
 *                zone. A UTC date is never stored in its place: it can be a
 *                day later than the user's own.
 * Never throws. A date that is stored is never changed.
 */
export async function settleFirstUsedDate(
  userId: string,
  store: FirstUseStore,
  dateOf: ((moment: string) => string | null) | null
): Promise<FirstUseOutcome> {
  try {
    const read = await store.read(userId);
    if (!read.ok) return { kind: "failed", code: read.code };
    if (read.row === null) return { kind: "missing" };
    if (read.row.firstUsedDate !== null) return { kind: "settled" };
    if (dateOf === null) return { kind: "no_zone" };

    const date = dateOf(read.row.firstUsedAt);
    // Checked before it is sent: the table would refuse any other date.
    if (date === null || !isNear(date, read.row.firstUsedAt)) {
      return { kind: "failed", code: "bad_date" };
    }
    const fixed = await store.fixDate(userId, date);
    if (!fixed.ok) return { kind: "failed", code: fixed.code };
    return fixed.word === "missing" ? { kind: "missing" } : { kind: "settled" };
  } catch {
    return { kind: "failed", code: "throw" };
  }
}
