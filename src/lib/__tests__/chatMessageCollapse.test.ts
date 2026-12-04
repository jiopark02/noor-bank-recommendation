import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import {
  CHAT_FOLD_ROUNDING_TOLERANCE_PX,
  CHAT_FOLD_SCROLL_GAP_PX,
  CHAT_HEADER_HEIGHT_PX,
  CHAT_USER_MESSAGE_FOLDED_LINES,
  isFoldedTextCut,
  scrollAfterFold,
  visibleTopBelowHeader,
} from "../chatMessageCollapse";
import { ChatFoldButton, ChatHeader, ChatScreen } from "@/app/chat/ChatView";

/**
 * Folding a long message in the user's chat bubble (chatMessageCollapse.ts,
 * ChatUserBubble in ChatView.tsx). There is no DOM here: the heights are
 * tested as numbers, the bubble as markup and source. How many lines really
 * show, and where the page scrolls, is checked in a preview.
 *
 * Mutations and the tests each one turns red:
 *   the cut check with no tolerance, or a tolerance of a line or more    -> F1
 *   the cut check calling a box of zero height cut                       -> F1
 *   the cut check comparing the wrong way round                          -> F1
 *   a fold that scrolls when the bubble's top is still in view, or that
 *     scrolls by less than the distance under the header plus the gap    -> F2
 *   the header's edge ignored for the constant, or a missing, zero or
 *     non-finite edge used instead of the constant                       -> F2
 *   the folded line count changed in one place but not the other         -> F3
 *   the fold class missing from the user's bubble body, or put on the
 *     bubble itself or on Noor's answer                                  -> F3
 *   the speaker name or the text moved out of the folded body            -> F3
 *   the button's words or aria-expanded swapped or missing, the button
 *     under 44px, outside 13-14px, or not white                          -> F4
 *   the button drawn before the bubble has been measured                 -> F5
 *   the measurement taken while open, by a plain effect, or without a
 *     resize trigger                                                     -> F5
 *   no measurement after the fonts load, no check that the browser has
 *     the font interface, or a late font load that can still set the
 *     state after opening or unmount                                     -> F5
 *   a scroll on opening, or a fold scroll not guarded by the press       -> F6
 *   the fold scroll not reading the header's edge, or the header without
 *     its marker                                                         -> F6
 *   the header's height changed without the fallback constant           -> F6
 */

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const VIEW_SOURCE = read("../../app/chat/ChatView.tsx");
const BUBBLE_SOURCE = VIEW_SOURCE.slice(
  VIEW_SOURCE.indexOf("function ChatUserBubble("),
  VIEW_SOURCE.indexOf("export function ChatMessageList(")
);

/** The first element whose opening tag carries the attribute, with its contents. */
function elementWith(html: string, attribute: string): string {
  const open = new RegExp(`<(\\w+)\\b[^>]*\\s${attribute}(?=[\\s=>])[^>]*>`).exec(html);
  if (!open) return "";
  const name = open[1];
  let depth = 0;
  const re = new RegExp(`<(/?)${name}\\b[^>]*>`, "g");
  re.lastIndex = open.index;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index, m.index + m[0].length);
  }
  return "";
}

function openingTag(element: string): string {
  return /^<[^>]*>/.exec(element)?.[0] ?? "";
}

function classes(tag: string): string[] {
  return (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
}

describe("F1 isFoldedTextCut", () => {
  it("content taller than the folded box is cut", () => {
    expect(isFoldedTextCut(171, 146)).toBe(true);
    expect(isFoldedTextCut(2000, 146)).toBe(true);
  });

  it("content that fits exactly is not cut", () => {
    expect(isFoldedTextCut(146, 146)).toBe(false);
    expect(isFoldedTextCut(40, 40)).toBe(false);
  });

  it("a rounding difference within the tolerance is not cut, one past it is", () => {
    expect(CHAT_FOLD_ROUNDING_TOLERANCE_PX).toBe(1);
    expect(isFoldedTextCut(147, 146)).toBe(false);
    expect(isFoldedTextCut(148, 146)).toBe(true);
  });

  it("a box not laid out yet (zero height) is never cut", () => {
    expect(isFoldedTextCut(0, 0)).toBe(false);
    expect(isFoldedTextCut(300, 0)).toBe(false);
    expect(isFoldedTextCut(300, Number.NaN)).toBe(false);
  });

  it("content shorter than the box is not cut", () => {
    expect(isFoldedTextCut(100, 146)).toBe(false);
  });
});

describe("F2 scrollAfterFold", () => {
  it("leaves the page alone while the bubble's top is below the header", () => {
    expect(scrollAfterFold(300)).toBe(0);
    expect(scrollAfterFold(CHAT_HEADER_HEIGHT_PX)).toBe(0);
  });

  it("moves up just far enough to show the top under the header with the gap", () => {
    expect(CHAT_FOLD_SCROLL_GAP_PX).toBe(12);
    expect(scrollAfterFold(CHAT_HEADER_HEIGHT_PX - 1)).toBe(-1 - CHAT_FOLD_SCROLL_GAP_PX);
    expect(scrollAfterFold(-500)).toBe(-500 - CHAT_HEADER_HEIGHT_PX - CHAT_FOLD_SCROLL_GAP_PX);
  });

  it("follows a header that ends lower than 64px (a larger root font size)", () => {
    // 4rem at a 20px root font size.
    const visibleTop = visibleTopBelowHeader(80);
    expect(visibleTop).toBe(80);
    expect(scrollAfterFold(80, visibleTop)).toBe(0);
    expect(scrollAfterFold(70, visibleTop)).toBe(-10 - CHAT_FOLD_SCROLL_GAP_PX);
    expect(scrollAfterFold(-500, visibleTop)).toBe(-580 - CHAT_FOLD_SCROLL_GAP_PX);
  });

  it("follows a header that ends higher than 64px (a smaller root font size)", () => {
    const visibleTop = visibleTopBelowHeader(48);
    expect(scrollAfterFold(50, visibleTop)).toBe(0);
    expect(scrollAfterFold(40, visibleTop)).toBe(-8 - CHAT_FOLD_SCROLL_GAP_PX);
  });

  it("falls back to the header constant when the header's edge cannot be read", () => {
    expect(visibleTopBelowHeader(null)).toBe(CHAT_HEADER_HEIGHT_PX);
    expect(visibleTopBelowHeader(undefined)).toBe(CHAT_HEADER_HEIGHT_PX);
    expect(visibleTopBelowHeader(0)).toBe(CHAT_HEADER_HEIGHT_PX);
    expect(visibleTopBelowHeader(-20)).toBe(CHAT_HEADER_HEIGHT_PX);
    expect(visibleTopBelowHeader(Number.NaN)).toBe(CHAT_HEADER_HEIGHT_PX);
    expect(visibleTopBelowHeader(Number.POSITIVE_INFINITY)).toBe(CHAT_HEADER_HEIGHT_PX);
  });
});

describe("F3 the user's message is folded, Noor's answer is not", () => {
  const html = renderToStaticMarkup(
    createElement(ChatScreen, {
      userName: "Ada",
      prompts: [],
      messages: [
        { id: "u1", role: "user", content: "line\n".repeat(12) + "end" },
        { id: "a1", role: "assistant", content: "answer\n".repeat(12) + "end" },
      ],
      isLoading: false,
      error: null,
      onSend: () => {},
    })
  );
  const user = elementWith(html, 'data-chat-role="user"');
  const body = elementWith(user, "data-chat-user-body");
  const noor = elementWith(html, 'data-chat-role="assistant"');

  it("six lines, and the class says the same number", () => {
    expect(CHAT_USER_MESSAGE_FOLDED_LINES).toBe(6);
    expect(classes(openingTag(body))).toContain(`line-clamp-${CHAT_USER_MESSAGE_FOLDED_LINES}`);
  });

  it("the fold is on the body, not on the bubble, and holds the name and the text", () => {
    expect(classes(openingTag(user)).some((c) => c.startsWith("line-clamp"))).toBe(false);
    expect(body).toContain('<span class="sr-only">You: </span><span>line\n');
  });

  it("nothing in Noor's answer is folded", () => {
    expect(noor).not.toBe("");
    expect(noor).not.toContain("line-clamp");
    expect(html.split("line-clamp")).toHaveLength(2);
  });
});

describe("F4 the fold button", () => {
  const folded = renderToStaticMarkup(
    createElement(ChatFoldButton, { expanded: false, onToggle: () => {} })
  );
  const open = renderToStaticMarkup(
    createElement(ChatFoldButton, { expanded: true, onToggle: () => {} })
  );

  it("says Show more while folded and Show less while open, with aria-expanded", () => {
    expect(folded).toMatch(/^<button\b[^>]*\saria-expanded="false"[^>]*>Show more<\/button>$/);
    expect(open).toMatch(/^<button\b[^>]*\saria-expanded="true"[^>]*>Show less<\/button>$/);
    expect(folded).toMatch(/\stype="button"/);
  });

  it("is at least 44px tall, 13-14px, white", () => {
    for (const html of [folded, open]) {
      const cls = classes(openingTag(html));
      expect(cls).toContain("min-h-[44px]");
      expect(cls.some((c) => /^text-\[1[34]px\]$/.test(c))).toBe(true);
      expect(cls).toContain("text-white");
      expect(cls).toContain("focus-visible:outline-white");
    }
  });
});

describe("F5 the button appears only after a measurement says the text is cut", () => {
  it("no button before the bubble is measured (server markup)", () => {
    const html = renderToStaticMarkup(
      createElement(ChatScreen, {
        userName: "",
        prompts: [],
        messages: [{ id: "u1", role: "user", content: "x\n".repeat(40) + "x" }],
        isLoading: false,
        error: null,
        onSend: () => {},
      })
    );
    expect(html).not.toContain("Show more");
    expect(html).not.toContain("aria-expanded");
  });

  it("the bubble draws the button on the measured flag only", () => {
    expect(BUBBLE_SOURCE).toContain(
      "{cut ? <ChatFoldButton expanded={expanded} onToggle={toggle} /> : null}"
    );
    expect(BUBBLE_SOURCE).toContain('className={expanded ? "relative" : "relative line-clamp-6"}');
  });

  it("measures before paint, only while folded, again on a size change", () => {
    const measureEffect = BUBBLE_SOURCE.slice(
      BUBBLE_SOURCE.indexOf("useLayoutEffect(() => {"),
      BUBBLE_SOURCE.indexOf("}, [expanded]);")
    );
    expect(measureEffect).toMatch(/^useLayoutEffect\(\(\) => \{\s*if \(expanded\) return;/);
    expect(measureEffect).toContain("isFoldedTextCut(body.scrollHeight, body.clientHeight)");
    expect(measureEffect).toContain("new ResizeObserver(measure)");
    expect(measureEffect).toContain("observer.disconnect()");
    expect(measureEffect).toContain('window.addEventListener("resize", measure)');
    expect(measureEffect).toContain('window.removeEventListener("resize", measure)');
  });

  it("measures again once the fonts have loaded, never after opening or unmount", () => {
    const measureEffect = BUBBLE_SOURCE.slice(
      BUBBLE_SOURCE.indexOf("useLayoutEffect(() => {"),
      BUBBLE_SOURCE.indexOf("}, [expanded]);")
    );
    expect(measureEffect).toContain('typeof document.fonts === "undefined" ? null : document.fonts');
    expect(measureEffect).toContain("fonts.ready.then(measure, () => undefined)");
    expect(measureEffect).toMatch(
      /const measure = \(\) => \{\s*if \(!live\) return;\s*setCut\(isFoldedTextCut\(body\.scrollHeight, body\.clientHeight\)\);/
    );
    expect(measureEffect).toMatch(/return \(\) => \{\s*live = false;\s*stopWatching\(\);\s*\};\s*$/);
    expect(measureEffect.match(/setCut\(/g)).toHaveLength(1);
  });
});

describe("F6 only a fold scrolls, and only by scrollAfterFold", () => {
  it("one scroll call in the bubble, after a fold the press asked for", () => {
    expect(BUBBLE_SOURCE.match(/window\.scroll/g)).toHaveLength(1);
    expect(BUBBLE_SOURCE).toMatch(
      /if \(expanded \|\| !foldedByPressRef\.current\) return;\s*foldedByPressRef\.current = false;[\s\S]*?scrollAfterFold\(bubble\.getBoundingClientRect\(\)\.top, visibleTop\)/
    );
    expect(BUBBLE_SOURCE).toMatch(/if \(expanded\) foldedByPressRef\.current = true;/);
    expect(BUBBLE_SOURCE).not.toContain("scrollIntoView");
  });

  it("the fold reads the header's bottom edge at that moment, found by its marker", () => {
    expect(BUBBLE_SOURCE).toMatch(
      /const header = document\.querySelector\("\[data-chat-header\]"\);\s*const visibleTop = visibleTopBelowHeader\(\s*header \? header\.getBoundingClientRect\(\)\.bottom : null\s*\);/
    );
    const header = openingTag(renderToStaticMarkup(createElement(ChatHeader)));
    expect(header).toMatch(/^<header\b[^>]*\sdata-chat-header=""/);
    expect(VIEW_SOURCE.match(/data-chat-header=/g)).toHaveLength(1);
  });

  it("the fallback constant is the fixed header's height at a 16px root", () => {
    const header = openingTag(renderToStaticMarkup(createElement(ChatHeader)));
    expect(classes(header)).toContain("fixed");
    expect(classes(header)).toContain("h-16");
    expect(CHAT_HEADER_HEIGHT_PX).toBe(16 * 4);
  });
});
