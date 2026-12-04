import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CHAT_COMPOSER_MAX_HEIGHT_PX,
  CHAT_REMAINING_NOTICE_AT,
  composerHeight,
  isAtConversationEnd,
  remainingCharsNotice,
  shouldSendOnEnter,
  shouldSendOnKey,
} from "../chatComposerKeys";
import { CHAT_MAX_LAST_USER_MESSAGE_CHARS } from "../chatInputLimits";
import { ChatComposer } from "@/app/chat/ChatView";

/** Decisions behind the chat message box (chatComposerKeys.ts). */

const ENTER = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };

describe("shouldSendOnKey", () => {
  it("Enter sends", () => {
    expect(shouldSendOnKey(ENTER)).toBe(true);
  });

  it("Shift+Enter adds a line instead", () => {
    expect(shouldSendOnKey({ ...ENTER, shiftKey: true })).toBe(false);
  });

  it("Enter while an input method is composing does not send", () => {
    expect(shouldSendOnKey({ ...ENTER, isComposing: true })).toBe(false);
    expect(shouldSendOnKey({ ...ENTER, keyCode: 229 })).toBe(false);
  });

  it("other keys do not send", () => {
    expect(shouldSendOnKey({ ...ENTER, key: "a", keyCode: 65 })).toBe(false);
    expect(shouldSendOnKey({ ...ENTER, key: "c", keyCode: 67 })).toBe(false);
  });
});

describe("shouldSendOnEnter", () => {
  it("on a touch screen Enter does not send; its line break stays", () => {
    expect(shouldSendOnEnter(ENTER, false)).toBe(false);
  });

  it("on a touch screen Shift+Enter does not send either", () => {
    expect(shouldSendOnEnter({ ...ENTER, shiftKey: true }, false)).toBe(false);
  });

  it("on a mouse or trackpad Enter sends, Shift+Enter and composing do not", () => {
    expect(shouldSendOnEnter(ENTER, true)).toBe(true);
    expect(shouldSendOnEnter({ ...ENTER, shiftKey: true }, true)).toBe(false);
    expect(shouldSendOnEnter({ ...ENTER, isComposing: true }, true)).toBe(false);
    expect(shouldSendOnEnter({ ...ENTER, keyCode: 229 }, true)).toBe(false);
  });
});

describe("remainingCharsNotice", () => {
  it("uses the send limit", () => {
    expect(remainingCharsNotice(0)).toBeNull();
    expect(remainingCharsNotice(CHAT_MAX_LAST_USER_MESSAGE_CHARS - CHAT_REMAINING_NOTICE_AT)).toBe(
      CHAT_REMAINING_NOTICE_AT
    );
  });

  it("shows nothing above the notice point, the count at or below it", () => {
    expect(CHAT_REMAINING_NOTICE_AT).toBe(500);
    expect(remainingCharsNotice(499, 1000)).toBeNull();
    expect(remainingCharsNotice(500, 1000)).toBe(500);
    expect(remainingCharsNotice(1000, 1000)).toBe(0);
    expect(remainingCharsNotice(1010, 1000)).toBe(-10);
  });
});

describe("composerHeight", () => {
  it("starts at 44px and stops at six lines", () => {
    expect(composerHeight(0)).toBe(44);
    expect(composerHeight(68)).toBe(68);
    expect(CHAT_COMPOSER_MAX_HEIGHT_PX).toBe(6 * 24 + 20);
    expect(composerHeight(5000)).toBe(CHAT_COMPOSER_MAX_HEIGHT_PX);
  });
});

describe("isAtConversationEnd", () => {
  it("at the end, and within the tolerance of it", () => {
    expect(isAtConversationEnd(1200, 800, 2000)).toBe(true);
    expect(isAtConversationEnd(1180, 800, 2000)).toBe(true);
  });

  it("reading higher up is not at the end", () => {
    expect(isAtConversationEnd(1100, 800, 2000)).toBe(false);
    expect(isAtConversationEnd(0, 800, 2000)).toBe(false);
  });

  it("a page shorter than the window is always at its end", () => {
    expect(isAtConversationEnd(0, 800, 600)).toBe(true);
  });
});

describe("the message box as drawn", () => {
  const html = renderToStaticMarkup(
    createElement(ChatComposer, { disabled: false, onSend: () => {} })
  );

  it("is a one-line textarea with no count while far from the limit", () => {
    expect(html).toMatch(/<textarea\b[^>]*\srows="1"/);
    expect(html).not.toMatch(/<input\b/);
    expect(html).not.toContain("characters left");
  });
});
