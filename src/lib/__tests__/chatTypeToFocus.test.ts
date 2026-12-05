import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FINE_POINTER_QUERY,
  OPEN_DIALOG_SELECTOR,
  focusAfterSend,
  isEditableElement,
  isInputMethodKey,
  shouldFocusOnOpen,
  shouldMoveTypingFromScreen,
  shouldMoveTypingToBox,
} from "../chatTypeToFocus";

/** When the chat screen moves focus to its message box by itself. */

const LETTER = { key: "a", ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false };
const BODY = { tagName: "BODY", isContentEditable: false };

describe("shouldFocusOnOpen", () => {
  it("only on a fine pointer", () => {
    expect(FINE_POINTER_QUERY).toBe("(pointer: fine)");
    expect(shouldFocusOnOpen(true)).toBe(true);
    expect(shouldFocusOnOpen(false)).toBe(false);
  });
});

describe("focusAfterSend", () => {
  it("a mouse or trackpad keeps focus in the box", () => {
    expect(focusAfterSend(true)).toBe("keep");
  });

  it("a touch screen lets focus go, so the keyboard comes down", () => {
    expect(focusAfterSend(false)).toBe("blur");
  });
});

describe("isEditableElement", () => {
  it("fields that take typing", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "input"]) {
      expect(isEditableElement({ tagName, isContentEditable: false })).toBe(true);
    }
    expect(isEditableElement({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("everything else, and nothing focused", () => {
    expect(isEditableElement(BODY)).toBe(false);
    expect(isEditableElement({ tagName: "BUTTON", isContentEditable: false })).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });
});

describe("shouldMoveTypingToBox", () => {
  it("a character typed with nothing focused, or a button focused, moves to the box", () => {
    expect(shouldMoveTypingToBox(LETTER, BODY)).toBe(true);
    expect(shouldMoveTypingToBox(LETTER, null)).toBe(true);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "?" }, BODY)).toBe(true);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "A" }, { tagName: "BUTTON", isContentEditable: false })).toBe(true);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "😀" }, BODY)).toBe(true);
  });

  it("Ctrl+C, Meta and Alt combinations stay with the page", () => {
    expect(shouldMoveTypingToBox({ ...LETTER, key: "c", ctrlKey: true }, BODY)).toBe(false);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "c", metaKey: true }, BODY)).toBe(false);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "c", altKey: true }, BODY)).toBe(false);
  });

  it("not while another field has focus", () => {
    expect(shouldMoveTypingToBox(LETTER, { tagName: "INPUT", isContentEditable: false })).toBe(false);
    expect(shouldMoveTypingToBox(LETTER, { tagName: "TEXTAREA", isContentEditable: false })).toBe(false);
    expect(shouldMoveTypingToBox(LETTER, { tagName: "DIV", isContentEditable: true })).toBe(false);
  });

  it("named keys, space and a key already handled do not move focus", () => {
    for (const key of ["Enter", "Tab", "Escape", "ArrowDown", "Shift", "Process", "F5", " "]) {
      expect(shouldMoveTypingToBox({ ...LETTER, key }, BODY)).toBe(false);
    }
    expect(shouldMoveTypingToBox({ ...LETTER, defaultPrevented: true }, BODY)).toBe(false);
  });
});

describe("input method keys", () => {
  it("a key pressed during a composition, Process or keyCode 229 is an input method key", () => {
    expect(isInputMethodKey({ ...LETTER, key: "ㅎ", isComposing: true })).toBe(true);
    expect(isInputMethodKey({ ...LETTER, key: "Process" })).toBe(true);
    expect(isInputMethodKey({ ...LETTER, key: "ㅎ", keyCode: 229 })).toBe(true);
    expect(isInputMethodKey({ ...LETTER, keyCode: 65, isComposing: false })).toBe(false);
    expect(isInputMethodKey(LETTER)).toBe(false);
  });

  it("does not move focus, even when its key value is one character", () => {
    expect(shouldMoveTypingToBox({ ...LETTER, key: "ㅎ", isComposing: true }, BODY)).toBe(false);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "ㅎ", keyCode: 229 }, BODY)).toBe(false);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "g", keyCode: 229 }, BODY)).toBe(false);
    expect(shouldMoveTypingToBox({ ...LETTER, key: "Process", keyCode: 229 }, BODY)).toBe(false);
  });

  it("a plain character with its own keyCode still moves", () => {
    expect(shouldMoveTypingToBox({ ...LETTER, keyCode: 65, isComposing: false }, BODY)).toBe(true);
  });
});

describe("shouldMoveTypingFromScreen", () => {
  const FINE = { pointerIsFine: true, isDialogOpen: () => false };
  const DIALOG = { ...FINE, isDialogOpen: () => true };

  it("a character on a fine pointer with no dialog moves to the box", () => {
    expect(shouldMoveTypingFromScreen(LETTER, BODY, FINE)).toBe(true);
  });

  it("not on a touch screen or other coarse pointer", () => {
    expect(shouldMoveTypingFromScreen(LETTER, BODY, { ...FINE, pointerIsFine: false })).toBe(false);
  });

  it("not while a dialog is open", () => {
    expect(shouldMoveTypingFromScreen(LETTER, BODY, DIALOG)).toBe(false);
    expect(
      shouldMoveTypingFromScreen(LETTER, { tagName: "BUTTON", isContentEditable: false }, DIALOG)
    ).toBe(false);
  });

  it("asks about a dialog last, only for a key every other check let through", () => {
    let asked = 0;
    const counting = (pointerIsFine: boolean) => ({
      pointerIsFine,
      isDialogOpen: () => {
        asked += 1;
        return false;
      },
    });
    shouldMoveTypingFromScreen({ ...LETTER, ctrlKey: true }, BODY, counting(true));
    shouldMoveTypingFromScreen({ ...LETTER, key: "ㅎ", keyCode: 229 }, BODY, counting(true));
    shouldMoveTypingFromScreen({ ...LETTER, key: "Tab" }, BODY, counting(true));
    shouldMoveTypingFromScreen(LETTER, { tagName: "INPUT", isContentEditable: false }, counting(true));
    shouldMoveTypingFromScreen(LETTER, BODY, counting(false));
    expect(asked).toBe(0);
    expect(shouldMoveTypingFromScreen(LETTER, BODY, counting(true))).toBe(true);
    expect(asked).toBe(1);
  });

  it("keeps every key rule of shouldMoveTypingToBox", () => {
    expect(shouldMoveTypingFromScreen({ ...LETTER, ctrlKey: true }, BODY, FINE)).toBe(false);
    expect(shouldMoveTypingFromScreen({ ...LETTER, key: "Tab" }, BODY, FINE)).toBe(false);
    expect(shouldMoveTypingFromScreen({ ...LETTER, key: " " }, BODY, FINE)).toBe(false);
    expect(shouldMoveTypingFromScreen({ ...LETTER, key: "ㅎ", keyCode: 229 }, BODY, FINE)).toBe(false);
    expect(
      shouldMoveTypingFromScreen(LETTER, { tagName: "INPUT", isContentEditable: false }, FINE)
    ).toBe(false);
  });

  it("the dialog selector covers native and ARIA dialogs", () => {
    for (const part of ["dialog[open]", '[role="dialog"]', '[role="alertdialog"]', '[aria-modal="true"]']) {
      expect(OPEN_DIALOG_SELECTOR).toContain(part);
    }
  });
});

describe("the key listener wires the screen decision", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );
  const handler = source.slice(
    source.indexOf("const onKeyDown = (e: KeyboardEvent)"),
    source.indexOf('document.addEventListener("keydown", onKeyDown)')
  );

  it("decides through shouldMoveTypingFromScreen with the shared pointer answer", () => {
    expect(handler).toMatch(
      /shouldMoveTypingFromScreen\(e, focused, \{\s*pointerIsFine: pointerIsFine\(\),\s*isDialogOpen: \(\) => document\.querySelector\(OPEN_DIALOG_SELECTOR\) !== null,?\s*\}\)/
    );
    expect(handler).not.toMatch(/shouldMoveTypingToBox\(/);
  });

  it("searches the page for a dialog only inside the function it passes", () => {
    expect(handler.split("querySelector(").length - 1).toBe(1);
    expect(handler).not.toContain(".closest(");
  });
});

describe("the message box wires the decisions", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );

  it("adds the key listener and removes it on unmount", () => {
    expect(view).toContain('document.addEventListener("keydown", onKeyDown)');
    expect(view).toContain('document.removeEventListener("keydown", onKeyDown)');
  });

  it("focuses on open through the fine pointer query", () => {
    expect(view).toMatch(/matchMedia\(FINE_POINTER_QUERY\)/);
    expect(view).toMatch(/shouldFocusOnOpen\(/);
  });

  it("asks the pointer through that one query, and no other", () => {
    expect(view.match(/matchMedia\(/g)).toHaveLength(1);
    expect(view).not.toMatch(/\(pointer:|\(hover:|ontouchstart|maxTouchPoints/);
  });

  it("decides Enter and focus after a send by the pointer", () => {
    expect(view).toMatch(/shouldSendOnEnter\(\s*\{[\s\S]*?\},\s*pointerIsFine\(\)\s*\)/);
    expect(view).not.toMatch(/shouldSendOnKey\(/);
    expect(view).toMatch(
      /focusAfterSend\(pointerIsFine\(\)\) === "keep"\) boxRef\.current\?\.focus\(\);\s*else boxRef\.current\?\.blur\(\);/
    );
  });

  it("prevents the default Enter only after the send decision", () => {
    const onKeyDown = view.slice(view.indexOf("onKeyDown={(e) =>"));
    const decision = onKeyDown.indexOf("shouldSendOnEnter(");
    const prevent = onKeyDown.indexOf("e.preventDefault()");
    expect(decision).toBeGreaterThan(-1);
    expect(prevent).toBeGreaterThan(decision);
  });
});
