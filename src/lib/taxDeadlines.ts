/**
 * The deadlines for the federal income tax of an individual that a user can
 * be asked about, as calendar dates. April 15 moves when it falls on a
 * weekend or on the District of Columbia's Emancipation Day (April 16, or the
 * weekday nearest to it). A deadline the tax authority moves for a region or
 * a disaster is not here. Pure.
 */
export const TAX_DEADLINES: readonly string[] = [
  "2027-04-15",
  "2028-04-18",
  "2029-04-17",
  "2030-04-15",
];

/** Whether a value is one of those dates, exactly as written there. */
export function isTaxDeadline(value: unknown): value is string {
  return typeof value === "string" && TAX_DEADLINES.indexOf(value) !== -1;
}
