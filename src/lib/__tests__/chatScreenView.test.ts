import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import {
  CHAT_DOCK_ROW_REM,
  CHAT_MESSAGES_BOTTOM_PADDING,
  CHAT_MESSAGES_GAP_REM,
  ChatScreen,
  type ChatScreenProps,
  type ChatViewMessage,
} from "@/app/chat/ChatView";
import { BOTTOM_NAV_CLEARANCE } from "@/components/layout/BottomNav";

/**
 * The chat screen, rendered to markup from props (ChatView.tsx). There is no
 * DOM here, so this shows what is drawn, not what a tap does, nor how tall
 * anything really is; the preview shows that.
 *
 * Mutations and the tests each one turns red:
 *   a Clear button in the header or anywhere on the screen           -> S1
 *   a function in the hook that empties only the screen              -> S1b
 *   a background or style on Noor's answers, or a speaker name read
 *     into the message with no separator                             -> S2
 *   the user's bubble without its ink background                     -> S2b
 *   a badge, subtitle or button in the header                        -> S3
 *   more than four prompt rows, a prompt chip row in the dock, or the
 *     wordmark or the profile claim back                             -> S4
 *   the page or view going back through history or to the dashboard -> S5
 *   a button or input shorter than 44px                              -> S6
 *   a colour literal, a shadow, a gradient, a font stack, an off-token
 *     colour class or radius                                         -> S7
 *   the dock lifted off the bottom or without its white background   -> S8
 *   the error row moved inside one of the two branches               -> S10
 *   the messages area cleared by a class, or by less than the dock   -> S11, S11b
 *   any text but the input at 16px, or the input under 16px          -> S12
 *   the writing line moved inside one of the two branches, or the
 *     prompt rows left pressable while a request is in flight        -> S13
 */

const PROMPTS = [
  { label: "First prompt", prompt: "first?" },
  { label: "Second prompt", prompt: "second?" },
  { label: "Third prompt", prompt: "third?" },
  { label: "Fourth prompt", prompt: "fourth?" },
  { label: "Fifth prompt", prompt: "fifth?" },
  { label: "Sixth prompt", prompt: "sixth?" },
];

const PAIR: ChatViewMessage[] = [
  { id: "u1", role: "user", content: "How do I budget?" },
  { id: "a1", role: "assistant", content: "Start with **income**.\n- rent\n- food" },
];

function render(overrides: Partial<ChatScreenProps> = {}): string {
  const props: ChatScreenProps = {
    userName: "Ada",
    prompts: PROMPTS,
    messages: [],
    isLoading: false,
    error: null,
    onSend: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ChatScreen, props));
}

const EMPTY = render();
const TALK = render({ messages: PAIR, isLoading: true });

/** Every opening tag of the given element name. */
function tags(html: string, name: string): string[] {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, "g")) ?? [];
}

/**
 * The first element whose opening tag carries the attribute (a name, or
 * name="value"), with its contents.
 */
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

function classOf(tag: string): string {
  return /\bclass="([^"]*)"/.exec(tag)?.[1] ?? "";
}

function styleOf(tag: string): string {
  return /\bstyle="([^"]*)"/.exec(tag)?.[1] ?? "";
}

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const PAGE_SOURCE = read("../../app/chat/page.tsx");
const VIEW_SOURCE = read("../../app/chat/ChatView.tsx");

describe("S1 nothing on the screen clears the conversation", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("no button says clear (%s)", (_state, html) => {
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.replace(/<[^>]*>/g, "")).not.toMatch(/clear/i);
      expect(openingTag(button)).not.toMatch(/aria-label="[^"]*clear/i);
    }
  });

  it("S1b the hook has no function that empties only the screen", () => {
    expect(read("../../hooks/useChat.ts")).not.toMatch(/\bclearMessages\b/);
  });
});

describe("S2 only the user's messages sit in a bubble", () => {
  const user = openingTag(elementWith(TALK, 'data-chat-role="user"'));
  const noor = openingTag(elementWith(TALK, 'data-chat-role="assistant"'));

  it("S2b the user's message has the ink bubble", () => {
    expect(user).not.toBe("");
    expect(classOf(user)).toMatch(/(^|\s)bg-ui-ink(\s|$)/);
    expect(classOf(user)).toMatch(/(^|\s)text-white(\s|$)/);
  });

  it("Noor's answer has no background and no style", () => {
    expect(noor).not.toBe("");
    expect(classOf(noor)).not.toMatch(/(^|\s)bg-/);
    expect(noor).not.toMatch(/\bstyle=/);
  });

  it("each message names its speaker for screen readers, set off from the text", () => {
    expect(elementWith(TALK, 'data-chat-role="user"')).toContain(
      '<span class="sr-only">You: </span><span>How do I budget?</span>'
    );
    expect(elementWith(TALK, 'data-chat-role="assistant"')).toContain(
      '<span class="sr-only">Noor: </span><span class="block">Start with'
    );
  });
});

describe("S3 the header is the title alone", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("one h1, Noor AI, in the display face, no button (%s)", (_state, html) => {
    const h1s = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/g) ?? [];
    expect(h1s).toHaveLength(1);
    expect(h1s[0].replace(/<[^>]*>/g, "")).toBe("Noor AI");
    expect(classOf(openingTag(h1s[0]))).toMatch(/(^|\s)font-display(\s|$)/);
    const headers = html.match(/<header\b[\s\S]*?<\/header>/g) ?? [];
    expect(headers).toHaveLength(1);
    expect(tags(headers[0], "button")).toHaveLength(0);
    expect(headers[0]).toContain(h1s[0]);
    expect(html).not.toContain("AI assistant");
    expect(html).not.toContain("Foundations");
    expect(html).not.toContain('aria-label="Back"');
  });
});

describe("S4 at most four prompt rows, and none in the dock", () => {
  it("six prompts draw four rows", () => {
    const rows = PROMPTS.filter((p) => EMPTY.includes(`>${p.label}</button>`));
    expect(rows.map((p) => p.label)).toEqual(PROMPTS.slice(0, 4).map((p) => p.label));
  });

  it("the conversation shows no prompt anywhere", () => {
    for (const p of PROMPTS) expect(TALK).not.toContain(p.label);
  });

  it("no wordmark and no claim about the profile", () => {
    for (const html of [EMPTY, TALK]) {
      expect(html).not.toContain("NOOR");
      expect(html).not.toContain("I know");
    }
  });

  it("greets by name, or plainly without one", () => {
    expect(EMPTY).toContain("Hi, Ada.");
    expect(render({ userName: "" })).toContain(">Hi.</h2>");
  });
});

describe("S5 the chat never navigates back through history", () => {
  it.each([
    ["page", PAGE_SOURCE],
    ["view", VIEW_SOURCE],
  ])("%s", (_name, source) => {
    expect(source).not.toMatch(/router\.back\(/);
    expect(source).not.toMatch(/router\.replace\(\s*["']\/dashboard["']\s*\)/);
  });
});

describe("S6 every control is at least 44px tall", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("buttons and inputs (%s)", (_state, html) => {
    const controls = [...tags(html, "button"), ...tags(html, "input")];
    expect(controls.length).toBeGreaterThan(0);
    for (const tag of controls) {
      expect(classOf(tag)).toMatch(/(^|\s)(min-h-\[44px\]|h-11)(\s|$)/);
    }
  });
});

describe("S7 the page and view use the design tokens only", () => {
  it.each([
    ["page", PAGE_SOURCE],
    ["view", VIEW_SOURCE],
  ])("%s has no literal colour, shadow, gradient or font stack", (_name, source) => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/rgba?\(/);
    expect(source).not.toMatch(/fontFamily/);
    expect(source).not.toMatch(/shadow/);
    expect(source).not.toMatch(/gradient/i);
    expect(source).not.toMatch(/\b(text|bg|border)-(gray|red|black|slate|zinc|neutral)\b/);
    const radii = source.match(/\brounded-[\w-]+/g) ?? [];
    for (const radius of radii) {
      expect(["rounded-ui-lg", "rounded-ui-sm", "rounded-full"]).toContain(radius);
    }
  });

  it("the only full rounds are the boot spinner and the error dot", () => {
    const count = (s: string) => (s.match(/\brounded-full\b/g) ?? []).length;
    expect(count(PAGE_SOURCE) + count(VIEW_SOURCE)).toBe(2);
    expect(PAGE_SOURCE).toMatch(/rounded-full[^"]*border-t-ui-ink|border-t-ui-ink[^"]*rounded-full/);
  });
});

describe("S8 the dock is white down to the bottom of the screen", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("%s", (_state, html) => {
    const dock = openingTag(elementWith(html, "data-chat-dock"));
    expect(dock).not.toBe("");
    expect(classOf(dock)).toMatch(/(^|\s)bottom-0(\s|$)/);
    expect(classOf(dock)).toMatch(/(^|\s)bg-white(\s|$)/);
    expect(styleOf(dock)).toBe(`padding-bottom:${BOTTOM_NAV_CLEARANCE}`);
  });
});

describe("S10 an error is shown in both states", () => {
  function expectOneAlertWith(html: string, text: string): void {
    expect(html.split('role="alert"')).toHaveLength(2);
    expect(elementWith(html, 'role="alert"')).toContain(text);
  }

  it("with no messages", () => {
    expectOneAlertWith(render({ error: "x-error-text" }), "x-error-text");
  });

  it("with messages", () => {
    expectOneAlertWith(render({ messages: PAIR, error: "x-error-text" }), "x-error-text");
  });

  it("none without an error", () => {
    expect(EMPTY).not.toContain('role="alert"');
    expect(render({ messages: PAIR })).not.toContain('role="alert"');
  });
});

describe("S13 a request in flight is shown in both states", () => {
  const WAITING = render({ isLoading: true });

  /** The starter prompt rows: every button but the dock's send button. */
  function promptRows(html: string): string[] {
    return tags(html, "button").filter((tag) => !/\stype="submit"/.test(tag));
  }

  it("one writing line with no messages and with messages, none when idle", () => {
    for (const html of [WAITING, TALK]) {
      expect(html.split('role="status"')).toHaveLength(2);
      expect(elementWith(html, 'role="status"')).toContain("Noor is writing");
    }
    expect(EMPTY).not.toContain('role="status"');
    expect(render({ messages: PAIR })).not.toContain('role="status"');
  });

  it("the prompt rows are disabled while a request is in flight, and only then", () => {
    expect(promptRows(WAITING)).toHaveLength(4);
    for (const row of promptRows(WAITING)) expect(row).toMatch(/\sdisabled=""/);
    expect(promptRows(EMPTY)).toHaveLength(4);
    for (const row of promptRows(EMPTY)) expect(row).not.toMatch(/\sdisabled=/);
  });
});

describe("S11 the messages area clears the whole dock", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("by its own padding (%s)", (_state, html) => {
    const area = openingTag(elementWith(html, "data-chat-messages"));
    expect(area).not.toBe("");
    const padding = /padding-bottom:([^;"]*)/.exec(styleOf(area))?.[1] ?? "";
    expect(padding).toContain(BOTTOM_NAV_CLEARANCE);
    expect(padding).toBe(CHAT_MESSAGES_BOTTOM_PADDING);
    expect(classOf(area)).not.toMatch(/(^|\s)pb-/);
  });

  it("S11b the padding above the clearance covers the dock's row", () => {
    expect(CHAT_DOCK_ROW_REM + CHAT_MESSAGES_GAP_REM).toBeGreaterThanOrEqual(CHAT_DOCK_ROW_REM);
    const dock = elementWith(EMPTY, "data-chat-dock");
    const row = openingTag(/<form\b[\s\S]*$/.exec(dock)?.[0] ?? "");
    const topPadding = Number(/(?:^|\s)pt-(\d+)(?:\s|$)/.exec(classOf(row))?.[1] ?? NaN) * 4;
    const input = tags(dock, "input")[0] ?? "";
    const inputHeight = Number(/min-h-\[(\d+)px\]/.exec(classOf(input))?.[1] ?? NaN);
    expect(topPadding).toBe(12);
    expect(inputHeight).toBe(44);
    expect(CHAT_DOCK_ROW_REM * 16).toBeGreaterThanOrEqual(topPadding + inputHeight);
  });
});

describe("S12 only the message input is 16px", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("%s", (_state, html) => {
    const inputs = tags(html, "input");
    expect(inputs).toHaveLength(1);
    expect(classOf(inputs[0])).toMatch(/(^|\s)text-\[16px\](\s|$)/);
    const sixteen = (html.match(/<\w+\b[^>]*\btext-\[16px\][^>]*>/g) ?? []);
    expect(sixteen).toEqual(inputs);
    const user = openingTag(elementWith(TALK, 'data-chat-role="user"'));
    expect(classOf(user)).toMatch(/(^|\s)text-\[15px\](\s|$)/);
  });
});
