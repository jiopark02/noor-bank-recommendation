/**
 * Decisions for folding a long message in the user's chat bubble, kept apart
 * from the screen so they can be tested without a browser. The screen
 * measures; these functions only compare the numbers it reads. Nothing here
 * changes what is stored or sent: folding only changes how much of the
 * bubble is drawn.
 */

// A folded bubble shows this many lines as drawn on screen: a long line that
// wraps counts once per screen line, and a blank line counts as a line. The
// bubble's body carries the matching Tailwind class, line-clamp-6.
export const CHAT_USER_MESSAGE_FOLDED_LINES = 6;

// Heights are whole pixels, rounded by the browser, so a body that fits
// exactly can read a pixel taller than its box. A cut line is a whole line
// (about 24px), far above this.
export const CHAT_FOLD_ROUNDING_TOLERANCE_PX = 1;

/**
 * True when a folded body hides some of its text: its content (scrollHeight)
 * is taller than its box (clientHeight) by more than the rounding tolerance.
 * A box of zero height has not been laid out yet and is never called cut, so
 * the button does not flash before the first real measurement.
 */
export function isFoldedTextCut(
  scrollHeight: number,
  clientHeight: number,
  tolerancePx: number = CHAT_FOLD_ROUNDING_TOLERANCE_PX
): boolean {
  if (!(clientHeight > 0)) return false;
  return scrollHeight - clientHeight > tolerancePx;
}

// The chat header is fixed at the top and 4rem (h-16, 64px) tall; text
// under it cannot be seen.
export const CHAT_HEADER_HEIGHT_PX = 64;
// Room left between the header and the top of a bubble brought back into view.
export const CHAT_FOLD_SCROLL_GAP_PX = 12;

/**
 * How far to scroll the window after a bubble folds, as a value for
 * window.scrollBy: negative to move up, 0 to leave the page where it is.
 * bubbleTop is the bubble's top edge relative to the window, read after the
 * fold. Only when that edge is above the part of the window the fixed header
 * leaves visible does the page move, and then just far enough to show the
 * edge with the gap above it.
 */
export function scrollAfterFold(
  bubbleTop: number,
  visibleTop: number = CHAT_HEADER_HEIGHT_PX,
  gapPx: number = CHAT_FOLD_SCROLL_GAP_PX
): number {
  if (bubbleTop >= visibleTop) return 0;
  return bubbleTop - visibleTop - gapPx;
}
