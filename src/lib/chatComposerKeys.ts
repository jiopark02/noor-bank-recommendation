import { CHAT_MAX_LAST_USER_MESSAGE_CHARS } from "@/lib/chatInputLimits";

/**
 * Decisions for the chat message box, kept apart from the screen so they can
 * be tested without a browser. Nothing here sends or limits a message: the
 * send path applies its own limit.
 */

export interface ComposerKey {
  key: string;
  shiftKey: boolean;
  // True while an input method (Korean, Japanese, Chinese and others) is
  // still composing a character; Enter then confirms the character.
  isComposing: boolean;
  // 229 is what some browsers report for a key the input method holds, even
  // when isComposing is not set.
  keyCode: number;
}

const IME_KEY_CODE = 229;

/** Enter sends; Shift+Enter, and Enter while composing, do not. */
export function shouldSendOnKey(event: ComposerKey): boolean {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== IME_KEY_CODE
  );
}

/**
 * The box's Enter rule for the device in hand. On a mouse or trackpad
 * (FINE_POINTER_QUERY matches) it is shouldSendOnKey. On any other pointer,
 * such as a touch screen, Enter never sends: the key keeps its default line
 * break and the message goes only through the send button.
 */
export function shouldSendOnEnter(event: ComposerKey, pointerIsFine: boolean): boolean {
  return pointerIsFine && shouldSendOnKey(event);
}

// The count of characters left is shown once this many or fewer remain.
export const CHAT_REMAINING_NOTICE_AT = 500;

/**
 * Characters left before the message is longer than the send limit, or null
 * while more than CHAT_REMAINING_NOTICE_AT remain. Below zero when the draft
 * is already over. Lengths are UTF-16 code units, the send limit's measure.
 */
export function remainingCharsNotice(
  draftLength: number,
  limit: number = CHAT_MAX_LAST_USER_MESSAGE_CHARS
): number | null {
  const remaining = limit - draftLength;
  return remaining <= CHAT_REMAINING_NOTICE_AT ? remaining : null;
}

// The box starts one line tall and grows to this many lines, then scrolls.
export const CHAT_COMPOSER_MAX_LINES = 6;
// Line height and vertical padding of the box, in pixels: one line plus the
// padding is the 44px minimum.
export const CHAT_COMPOSER_LINE_PX = 24;
export const CHAT_COMPOSER_PADDING_Y_PX = 10;
export const CHAT_COMPOSER_MAX_HEIGHT_PX =
  CHAT_COMPOSER_MAX_LINES * CHAT_COMPOSER_LINE_PX + 2 * CHAT_COMPOSER_PADDING_Y_PX;

// How close to the end of the page, in pixels, still counts as at the end:
// sub-pixel scroll positions and a last line half in view should not count as
// reading above.
export const CONVERSATION_END_TOLERANCE_PX = 24;

/**
 * True when the reader is at the end of the conversation: the bottom of the
 * window is within the tolerance of the bottom of the page. A page shorter
 * than the window is always at its end. Read before the box grows, it decides
 * whether the page follows the end down (true) or stays where the reader is
 * (false).
 */
export function isAtConversationEnd(
  scrollY: number,
  viewportHeight: number,
  pageHeight: number,
  tolerancePx: number = CONVERSATION_END_TOLERANCE_PX
): boolean {
  return scrollY + viewportHeight >= pageHeight - tolerancePx;
}

/** The box's height for its content's scroll height, between 44px and the cap. */
export function composerHeight(scrollHeight: number): number {
  const min = CHAT_COMPOSER_LINE_PX + 2 * CHAT_COMPOSER_PADDING_Y_PX;
  return Math.max(min, Math.min(scrollHeight, CHAT_COMPOSER_MAX_HEIGHT_PX));
}
