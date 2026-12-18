/**
 * The console level of a log line that names its outcome as `outcome=<word>`.
 *
 * A route whose lines go through one logger mixes ordinary answers (the
 * request was served, or refused for a reason about the request itself) with
 * faults on our side. The sink decides the level from the whole line: it is
 * ordinary only when its outcome word is one the sink lists AND every reason
 * field it carries (`cause=`, `code=`, `reason=`) holds a value the sink lists
 * for that outcome. With no reason values listed, a line of that outcome that
 * carries any reason field is not ordinary. So one word can be ordinary for a
 * request-side cause and still a fault for a cause on our side (a missing
 * setting, an unreachable service, a failed read or write).
 *
 * An ordinary line goes to console.info; every other line goes to the
 * fallback the sink passes, which keeps the level it had before. A line with
 * no outcome field, an unlisted outcome, or a reason value the sink did not
 * list also goes to the fallback, so a new line is never quieter than its
 * sink's fallback.
 *
 * Only the level changes; the text of the line is written as given.
 */

const FIELD = /(?:^|\s)([A-Za-z_]+)=(\S*)/g;

/** The fields that say why: a value here can name a fault on our side. */
export const REASON_FIELDS = ["cause", "code", "reason"] as const;

/**
 * The key=value fields of the line, first occurrence of each key kept. Words
 * without `=` (such as the `[tag]` prefix) are not fields.
 */
export function lineFields(line: string): Record<string, string> {
  const fields: Record<string, string> = {};
  FIELD.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FIELD.exec(line)) !== null) {
    if (!Object.prototype.hasOwnProperty.call(fields, match[1])) {
      fields[match[1]] = match[2];
    }
  }
  return fields;
}

/** The word after the first `outcome=` field of the line, or null. */
export function outcomeOfLine(line: string): string | null {
  const fields = lineFields(line);
  return Object.prototype.hasOwnProperty.call(fields, "outcome") ? fields.outcome : null;
}

/**
 * For each ordinary outcome, the values its reason fields may hold, by field.
 * An outcome given as an empty object allows no reason field at all.
 */
export type OrdinaryOutcomes = Record<
  string,
  Partial<Record<(typeof REASON_FIELDS)[number], readonly string[]>>
>;

/** Every listed outcome, with no reason field allowed. */
export function outcomesWithoutReason(list: readonly string[]): OrdinaryOutcomes {
  const rules: OrdinaryOutcomes = {};
  for (const outcome of list) rules[outcome] = {};
  return rules;
}

/** A predicate true for a line the rules call ordinary, and nothing else. */
export function ordinaryLine(rules: OrdinaryOutcomes): (line: string) => boolean {
  return (line) => {
    const fields = lineFields(line);
    if (!Object.prototype.hasOwnProperty.call(fields, "outcome")) return false;
    const outcome = fields.outcome;
    if (!Object.prototype.hasOwnProperty.call(rules, outcome)) return false;
    const allowed = rules[outcome];
    for (const field of REASON_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(fields, field)) continue;
      const values = allowed[field];
      if (values === undefined || values.indexOf(fields[field]) === -1) return false;
    }
    return true;
  };
}

/**
 * Writes the line to console.info when it is ordinary, and through `fallback`
 * otherwise. console.info is looked up at the call, so a test that spies on
 * it sees the line.
 */
export function logByOutcome(
  line: string,
  isOrdinary: (line: string) => boolean,
  fallback: (line: string) => void
): void {
  if (isOrdinary(line)) {
    console.info(line);
    return;
  }
  fallback(line);
}
