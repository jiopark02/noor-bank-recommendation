import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CHAT_COMPOSER_MAX_HEIGHT_PX,
  CHAT_REMAINING_NOTICE_AT,
  composerHeight,
  draftRemainingNotice,
  draftSendLength,
  isAtConversationEnd,
  isDraftSendable,
  normalizeOutgoingMessage,
  remainingCharsLabel,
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

describe("remainingCharsLabel", () => {
  it("one character over says so, in the singular and with no minus sign", () => {
    expect(remainingCharsLabel(-1)).toEqual({
      shown: "1 character over the limit",
      spoken: "1 character over the limit",
      over: true,
    });
  });

  it("several characters over says how many", () => {
    const label = remainingCharsLabel(-37);
    expect(label).toEqual({
      shown: "37 characters over the limit",
      spoken: "37 characters over the limit",
      over: true,
    });
    expect(label.spoken).not.toContain("-");
  });

  it("exactly at the limit is a count of zero, not over", () => {
    expect(remainingCharsLabel(0)).toEqual({
      shown: "0",
      spoken: "0 characters left",
      over: false,
    });
  });

  it("while the count is shown it is the bare number, read as characters left", () => {
    expect(remainingCharsLabel(CHAT_REMAINING_NOTICE_AT)).toEqual({
      shown: "500",
      spoken: "500 characters left",
      over: false,
    });
    expect(remainingCharsLabel(1)).toEqual({
      shown: "1",
      spoken: "1 character left",
      over: false,
    });
  });
});

describe("the count as drawn", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );

  it("uses the label, drawn in ink once over the limit", () => {
    expect(view).toContain("remainingCharsLabel(remaining)");
    expect(view).toMatch(/remainingLabel\.over \? "text-ui-ink" : "text-ui-muted"/);
    expect(view).not.toMatch(/remaining < 0/);
  });

  it("a screen reader reads the label's words, never the bare number", () => {
    expect(view).toContain('<span aria-hidden="true">{remainingLabel.shown}</span>');
    expect(view).toContain('<span className="sr-only">{remainingLabel.spoken}</span>');
  });
});

describe("a draft measured as it will be sent", () => {
  it("spaces and line breaks around the text do not count toward the limit", () => {
    const padded = `a${" ".repeat(CHAT_MAX_LAST_USER_MESSAGE_CHARS)}\n\n`;
    expect(draftSendLength(padded)).toBe(1);
    expect(draftRemainingNotice(padded)).toBeNull();
    expect(isDraftSendable(padded)).toBe(true);
    expect(draftRemainingNotice(`  ${"a".repeat(600)}  `, 1000)).toBe(400);
  });

  it("spaces alone are not sendable", () => {
    expect(isDraftSendable("   \n ")).toBe(false);
    expect(isDraftSendable("")).toBe(false);
  });

  it("at the limit is sendable; one over is not, and the count goes below zero", () => {
    const atLimit = "a".repeat(CHAT_MAX_LAST_USER_MESSAGE_CHARS);
    expect(isDraftSendable(atLimit)).toBe(true);
    expect(draftRemainingNotice(atLimit)).toBe(0);
    expect(isDraftSendable(`${atLimit}a`)).toBe(false);
    expect(draftRemainingNotice(`${atLimit}a`)).toBe(-1);
  });
});

/**
 * The text a draft is sent as, and the count measured on that same text.
 * Mutations and the tests each one turns red:
 *   only the end trimmed, or nothing trimmed                     -> N1, N2
 *   inner blank lines collapsed                                  -> N2
 *   the count measured on the raw draft                          -> N3, N4
 *   the box sending the raw draft, or the count taken elsewhere  -> N5
 */
describe("normalizeOutgoingMessage", () => {
  it("N1 leading blank lines are dropped", () => {
    expect(normalizeOutgoingMessage("\n\n\n\n\nS")).toBe("S");
    expect(normalizeOutgoingMessage("  \n \n\tS")).toBe("S");
  });

  it("N2 trailing spaces and line breaks are dropped; inner blank lines stay as written", () => {
    expect(normalizeOutgoingMessage("a\n\n\nb  \n\n ")).toBe("a\n\n\nb");
    expect(normalizeOutgoingMessage("a\n\n\nb")).toBe("a\n\n\nb");
    expect(normalizeOutgoingMessage("  a  b  ")).toBe("a  b");
  });

  it("N3 a draft of spaces and line breaks only is empty and not sendable", () => {
    expect(normalizeOutgoingMessage(" \n\n \t\n")).toBe("");
    expect(draftSendLength(" \n\n \t\n")).toBe(0);
    expect(isDraftSendable(" \n\n \t\n")).toBe(false);
  });

  it("N4 the limit exactly, with blank lines around it, is within the limit", () => {
    const atLimit = "a".repeat(CHAT_MAX_LAST_USER_MESSAGE_CHARS);
    const padded = `\n\n\n${atLimit}\n\n  `;
    expect(normalizeOutgoingMessage(padded)).toBe(atLimit);
    expect(draftSendLength(padded)).toBe(CHAT_MAX_LAST_USER_MESSAGE_CHARS);
    expect(isDraftSendable(padded)).toBe(true);
    expect(draftRemainingNotice(padded)).toBe(0);
  });

  it("N5 the box sends the normalized text, and the count measures the same function", () => {
    const view = readFileSync(
      fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
      "utf8"
    );
    const send = view.slice(view.indexOf("const send = () => {"));
    expect(send).toContain("onSend(normalizeOutgoingMessage(draft));");
    expect(view).not.toMatch(/onSend\(draft\)/);
    const keys = readFileSync(
      fileURLToPath(new URL("../chatComposerKeys.ts", import.meta.url)),
      "utf8"
    );
    expect(keys).toContain("return normalizeOutgoingMessage(draft).length;");
  });
});

describe("the box refuses a draft over the limit", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );

  it("decides send and the count from the trimmed draft and the shared limit", () => {
    expect(view).toContain("const canSend = isDraftSendable(draft) && !disabled;");
    expect(view).toContain("const remaining = draftRemainingNotice(draft);");
    expect(view).not.toMatch(/draft\.length/);
  });

  it("the button and Enter both go through the check, which keeps the draft", () => {
    expect(view).toContain("disabled={!canSend}");
    const send = view.slice(view.indexOf("const send = () => {"));
    expect(send.indexOf("if (!canSend) return;")).toBeGreaterThan(-1);
    expect(send.indexOf("if (!canSend) return;")).toBeLessThan(send.indexOf('setDraft("")'));
  });

  it("the module uses the send path's limit, not its own", () => {
    const keys = readFileSync(
      fileURLToPath(new URL("../chatComposerKeys.ts", import.meta.url)),
      "utf8"
    );
    expect(keys).toContain('import { CHAT_MAX_LAST_USER_MESSAGE_CHARS } from "@/lib/chatInputLimits";');
    expect(keys).not.toMatch(/\b4000\b/);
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

describe("the count sits level with the send button", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );

  it("the row aligns to its bottom, and the count is as tall as the button", () => {
    expect(view).toMatch(/<form\s+className=\{`[^`]*\bitems-end\b/);
    expect(view).toMatch(/aria-label="Send"[\s\S]*?className=\{`w-11 h-11 /);
    const count = view.slice(view.indexOf('id="chat-remaining"'));
    const className = count.slice(0, count.indexOf(">"));
    expect(className).toContain("h-11 flex items-center");
    expect(className).not.toContain("self-center");
  });
});

describe("the box refits when the window changes size", () => {
  const view = readFileSync(
    fileURLToPath(new URL("../../app/chat/ChatView.tsx", import.meta.url)),
    "utf8"
  );

  it("one fit, run on a text change and on a resize", () => {
    expect(view).toMatch(/const fitBox = useCallback\(/);
    expect(view).toMatch(/useEffect\(\(\) => \{\s*fitBox\(\);\s*\}, \[draft, fitBox\]\);/);
    expect(view).toContain('window.addEventListener("resize", fitBox)');
  });

  it("the fit tells the conversation how much the box grew", () => {
    const fit = view.slice(view.indexOf("const fitBox = useCallback("));
    expect(fit.slice(0, fit.indexOf("}, [onGrow]);"))).toContain(
      "onGrow?.(height - composerHeight(0));"
    );
  });

  it("removes the resize listener on unmount", () => {
    expect(view).toContain('return () => window.removeEventListener("resize", fitBox);');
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
