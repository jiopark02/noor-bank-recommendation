/**
 * When the chat screen moves focus to its message box by itself. Pure, so it
 * is tested without a browser; the screen reads the event and the focused
 * element and acts on the answer.
 */

/** The media query for a mouse or trackpad, where focusing on open is safe. */
export const FINE_POINTER_QUERY = "(pointer: fine)";

/**
 * Focus the box when the screen opens only on a fine pointer: on a touch
 * screen focusing would raise the on-screen keyboard over the conversation.
 */
export function shouldFocusOnOpen(pointerIsFine: boolean): boolean {
  return pointerIsFine;
}

/**
 * What the box does with focus once a message is sent. On a fine pointer it
 * keeps focus for the next message. On any other pointer it lets focus go,
 * which lowers the on-screen keyboard so the answer is in view.
 */
export function focusAfterSend(pointerIsFine: boolean): "keep" | "blur" {
  return pointerIsFine ? "keep" : "blur";
}

export interface FocusedElementShape {
  tagName: string;
  isContentEditable: boolean;
}

/** A field that takes typing: an input, a textarea, a select or editable content. */
export function isEditableElement(element: FocusedElementShape | null): boolean {
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export interface TypedKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/** One character, a surrogate pair counting as one; named keys are longer. */
function isOneCharacter(key: string): boolean {
  if (key.length === 1) return true;
  if (key.length !== 2) return false;
  const high = key.charCodeAt(0);
  const low = key.charCodeAt(1);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/**
 * True when a key pressed anywhere on the chat screen should move focus to
 * the message box so the character lands there: a single character, with no
 * Ctrl, Meta or Alt (shortcuts such as copy stay with the page), while no
 * other field that takes typing has focus and nothing else handled the key.
 * Space is left alone: it presses a focused button and scrolls the page.
 */
export function shouldMoveTypingToBox(
  key: TypedKey,
  focused: FocusedElementShape | null
): boolean {
  if (key.defaultPrevented) return false;
  if (key.ctrlKey || key.metaKey || key.altKey) return false;
  if (!isOneCharacter(key.key) || key.key.trim() === "") return false;
  return !isEditableElement(focused);
}
