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
  // Set by an input method (Korean, Japanese, Chinese and others). Optional
  // so a caller without them is read as a plain key.
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * A key an input method is handling: one pressed during a composition, or
 * one the browser reports as "Process" or with keyCode 229. Its key value
 * is not the character the user will get, and moving focus in the middle of
 * it can drop the first character or split a syllable, so it stays where it
 * was pressed.
 */
export function isInputMethodKey(key: TypedKey): boolean {
  return key.isComposing === true || key.key === "Process" || key.keyCode === 229;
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
 * Space is left alone: it presses a focused button and scrolls the page. A
 * key an input method is handling is left alone too (isInputMethodKey).
 */
export function shouldMoveTypingToBox(
  key: TypedKey,
  focused: FocusedElementShape | null
): boolean {
  if (key.defaultPrevented) return false;
  if (key.ctrlKey || key.metaKey || key.altKey) return false;
  if (isInputMethodKey(key)) return false;
  if (!isOneCharacter(key.key) || key.key.trim() === "") return false;
  return !isEditableElement(focused);
}

/**
 * Open dialogs and modal content: while one is on the page, typing belongs
 * to it, not to the message box. A native dialog counts only while open;
 * an element with role="dialog", role="alertdialog" or aria-modal="true"
 * counts whenever it is mounted, even if it is hidden or closed, so such an
 * element left in the page turns type-to-focus off.
 */
export const OPEN_DIALOG_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

export interface TypingScreenState {
  /** The same fine pointer answer the screen uses to focus the box on open. */
  pointerIsFine: boolean;
  /**
   * Whether a dialog is on the page. A function, so the page is searched
   * only for a key every other check has already let through.
   */
  isDialogOpen: () => boolean;
}

/**
 * The screen's whole decision for a key pressed outside the box: as
 * shouldMoveTypingToBox decides, only on a fine pointer (on a touch screen,
 * focusing would raise the on-screen keyboard, as on open), and never while
 * a dialog is open. The dialog is asked last, since it searches the page.
 */
export function shouldMoveTypingFromScreen(
  key: TypedKey,
  focused: FocusedElementShape | null,
  screen: TypingScreenState
): boolean {
  if (!shouldMoveTypingToBox(key, focused)) return false;
  if (!screen.pointerIsFine) return false;
  return !screen.isDialogOpen();
}

export interface PastedText {
  /** The plain text the clipboard carried, or null when it carried none. */
  text: string | null;
  defaultPrevented: boolean;
}

/**
 * True when text pasted anywhere on the chat screen should go into the
 * message box: the clipboard carried plain text, nothing else handled the
 * event, no field that takes typing has focus (a paste there belongs to that
 * field) and no dialog is open (the dialog is asked last, since it searches
 * the page). Unlike typing, a paste is not held back on a touch screen: it is
 * an explicit act, and the box takes focus only after it.
 */
export function shouldTakePasteIntoBox(
  paste: PastedText,
  focused: FocusedElementShape | null,
  screen: Pick<TypingScreenState, "isDialogOpen">
): boolean {
  if (paste.defaultPrevented) return false;
  if (paste.text === null || paste.text === "") return false;
  if (isEditableElement(focused)) return false;
  return !screen.isDialogOpen();
}
