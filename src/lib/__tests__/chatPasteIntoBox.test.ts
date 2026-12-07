import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  draftAfterPaste,
  draftRemainingNotice,
  isDraftSendable,
} from "../chatComposerKeys";
import { CHAT_MAX_LAST_USER_MESSAGE_CHARS } from "../chatInputLimits";
import { shouldTakePasteIntoBox } from "../chatTypeToFocus";

/** Text pasted outside the chat message box. */

const PASTE = { text: "hello", defaultPrevented: false };
const BODY = { tagName: "BODY", isContentEditable: false };
const CLOSED = { isDialogOpen: () => false };
const OPEN = { isDialogOpen: () => true };

describe("shouldTakePasteIntoBox", () => {
  it("takes plain text pasted with no field focused and no dialog open", () => {
    expect(shouldTakePasteIntoBox(PASTE, BODY, CLOSED)).toBe(true);
    expect(shouldTakePasteIntoBox(PASTE, null, CLOSED)).toBe(true);
    expect(shouldTakePasteIntoBox(PASTE, { tagName: "BUTTON", isContentEditable: false }, CLOSED)).toBe(
      true
    );
  });

  it("leaves a paste to the field that has focus", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(shouldTakePasteIntoBox(PASTE, { tagName, isContentEditable: false }, CLOSED)).toBe(false);
    }
    expect(shouldTakePasteIntoBox(PASTE, { tagName: "DIV", isContentEditable: true }, CLOSED)).toBe(
      false
    );
  });

  it("leaves a paste alone while a dialog is open", () => {
    expect(shouldTakePasteIntoBox(PASTE, BODY, OPEN)).toBe(false);
  });

  it("ignores a paste that carried no text or was already handled", () => {
    expect(shouldTakePasteIntoBox({ text: null, defaultPrevented: false }, BODY, CLOSED)).toBe(false);
    expect(shouldTakePasteIntoBox({ text: "", defaultPrevented: false }, BODY, CLOSED)).toBe(false);
    expect(shouldTakePasteIntoBox({ text: "x", defaultPrevented: true }, BODY, CLOSED)).toBe(false);
  });

  it("asks about a dialog only after every other check has let the paste through", () => {
    let asked = 0;
    const counting = {
      isDialogOpen: () => {
        asked += 1;
        return false;
      },
    };
    shouldTakePasteIntoBox({ text: null, defaultPrevented: false }, BODY, counting);
    shouldTakePasteIntoBox({ text: "x", defaultPrevented: true }, BODY, counting);
    shouldTakePasteIntoBox(PASTE, { tagName: "INPUT", isContentEditable: false }, counting);
    expect(asked).toBe(0);
    shouldTakePasteIntoBox(PASTE, BODY, counting);
    expect(asked).toBe(1);
  });
});

describe("draftAfterPaste", () => {
  it("puts the pasted text after the draft, unchanged", () => {
    expect(draftAfterPaste("", "abc")).toBe("abc");
    expect(draftAfterPaste("one ", "two\n\nthree ")).toBe("one two\n\nthree ");
  });

  it("does not cut a result over the send limit, as a paste into the box does not", () => {
    const draft = "a".repeat(CHAT_MAX_LAST_USER_MESSAGE_CHARS - 1);
    const next = draftAfterPaste(draft, "bcd");
    expect(next.length).toBe(CHAT_MAX_LAST_USER_MESSAGE_CHARS + 2);
    // The box then counts it as over and refuses to send it, as for a typed draft.
    expect(isDraftSendable(next)).toBe(false);
    expect(draftRemainingNotice(next)).toBe(-2);
  });

  it("leaves a result at the limit sendable", () => {
    const next = draftAfterPaste("a".repeat(CHAT_MAX_LAST_USER_MESSAGE_CHARS - 1), "b");
    expect(isDraftSendable(next)).toBe(true);
  });
});

describe("the message box wires the paste", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );
  const handler = view.slice(
    view.indexOf("const onPaste = (e: ClipboardEvent)"),
    view.indexOf('document.addEventListener("paste", onPaste)')
  );

  it("adds the paste listener to the document and removes it on unmount", () => {
    expect(view).toContain('document.addEventListener("paste", onPaste)');
    expect(view).toContain('document.removeEventListener("paste", onPaste)');
  });

  it("reads the text from the event, not from the clipboard API", () => {
    expect(handler).toContain('e.clipboardData?.getData("text/plain")');
    expect(view).not.toContain("navigator.clipboard");
  });

  it("decides through shouldTakePasteIntoBox with the dialog selector", () => {
    expect(handler).toMatch(
      /shouldTakePasteIntoBox\(\{ text, defaultPrevented: e\.defaultPrevented \}, focused, \{\s*isDialogOpen: \(\) => document\.querySelector\(OPEN_DIALOG_SELECTOR\) !== null,?\s*\}\)/
    );
  });

  it("appends through draftAfterPaste and then focuses the box", () => {
    expect(handler).toMatch(/setDraft\(\(current\) => draftAfterPaste\(current, text as string\)\)/);
    expect(handler.indexOf("draftAfterPaste(")).toBeLessThan(handler.indexOf("boxRef.current?.focus()"));
    expect(handler).toContain("e.preventDefault()");
  });
});
