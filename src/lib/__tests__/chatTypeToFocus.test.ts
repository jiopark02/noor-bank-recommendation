import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FINE_POINTER_QUERY,
  focusAfterSend,
  isEditableElement,
  shouldFocusOnOpen,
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
