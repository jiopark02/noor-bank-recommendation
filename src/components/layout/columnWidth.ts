/**
 * The width of a screen's column, shared by the header's inner row and the
 * screen's body so the two line up. The plan screen's body is wider than the
 * other screens'; every other screen keeps the narrow column.
 */
export const COLUMN_WIDTH = "max-w-2xl";

export const PLAN_COLUMN_WIDTH = "max-w-6xl";

/** The header's inner row width for the screen at `pathname`. */
export function headerColumnWidth(pathname: string | null): string {
  return pathname === "/plan" ? PLAN_COLUMN_WIDTH : COLUMN_WIDTH;
}
