/**
 * How a model answer on the chat screen is cut into lines to draw. Pure: it
 * returns plain data, and the screen turns each block into text elements
 * (bold through renderInlineBold). Nothing here builds HTML or a link.
 *
 * - A blank line (empty or whitespace only) starts a new paragraph; several
 *   in a row count as one, and blank lines at the start or end are dropped.
 *   The block after one carries `gapBefore`.
 * - A divider line ("-" or "*" three or more times, the same mark, with
 *   only spaces besides: "---", "* * *") counts as a blank line. It is
 *   checked before bullets, so "* * *" and "- - -" are never bullets. A line
 *   of underscores ("____", "_ _ _") is not a divider: it can be a blank to
 *   fill in, so it is kept as written.
 * - A numbered item is a line that starts with one or two digits, a dot or a
 *   closing parenthesis, and a space ("10. Pay rent", "2) Save"). A longer
 *   number ("2025. was") is ordinary text. The line is kept whole, number
 *   included.
 * - A heading line ("# " to "###### ") or a quoted line ("> ") loses its
 *   marks and becomes an ordinary line, with no change of weight or size.
 *   One with nothing after the marks counts as a blank line.
 * - A bullet is a line that starts with "- ", "• " or "* "; the same mark
 *   after two to four spaces is a bullet one level deeper. The mark is
 *   dropped and the screen draws its own.
 * - Every other line, code, links, tables and italics included, is kept as
 *   written.
 */

export type AnswerBlock =
  | { kind: "text"; text: string; gapBefore: boolean }
  | { kind: "numbered"; text: string; gapBefore: boolean }
  | { kind: "bullet"; text: string; level: 0 | 1; gapBefore: boolean };

const DIVIDER = /^[ \t]*([-*])(?:[ \t]*\1){2,}[ \t]*$/;
const NUMBERED = /^\d{1,2}[.)] /;
const HEADING = /^#{1,6} (.*)$/;
const QUOTE = /^> (.*)$/;
const BULLET = /^[-•*] (.*)$/;
const NESTED_BULLET = /^ {2,4}[-•*] (.*)$/;

type LineShape =
  | { kind: "blank" }
  | { kind: "text"; text: string }
  | { kind: "numbered"; text: string }
  | { kind: "bullet"; text: string; level: 0 | 1 };

/** The shape of one line of an answer, without the line break. */
export function classifyAnswerLine(line: string): LineShape {
  if (line.trim() === "") return { kind: "blank" };
  if (DIVIDER.test(line)) return { kind: "blank" };
  if (NUMBERED.test(line)) return { kind: "numbered", text: line };
  const marked = HEADING.exec(line) ?? QUOTE.exec(line);
  if (marked) {
    return marked[1].trim() === "" ? { kind: "blank" } : { kind: "text", text: marked[1] };
  }
  const bullet = BULLET.exec(line);
  if (bullet) return { kind: "bullet", text: bullet[1], level: 0 };
  const nested = NESTED_BULLET.exec(line);
  if (nested) return { kind: "bullet", text: nested[1], level: 1 };
  return { kind: "text", text: line };
}

/** The answer as blocks to draw, in order. */
export function parseAnswerBlocks(content: string): AnswerBlock[] {
  const lines = content.replace(/\\\$/g, "$").replace(/\r\n?/g, "\n").split("\n");
  const blocks: AnswerBlock[] = [];
  let pendingGap = false;
  for (let i = 0; i < lines.length; i += 1) {
    const shape = classifyAnswerLine(lines[i]);
    if (shape.kind === "blank") {
      // A gap only between two drawn blocks: none before the first.
      if (blocks.length > 0) pendingGap = true;
      continue;
    }
    blocks.push({ ...shape, gapBefore: pendingGap });
    pendingGap = false;
  }
  return blocks;
}
