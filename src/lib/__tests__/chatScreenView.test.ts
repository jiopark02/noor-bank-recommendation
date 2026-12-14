import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import {
  CHAT_COLUMN_WIDTH,
  CHAT_DOCK_ROW_REM,
  CHAT_MESSAGES_BOTTOM_PADDING,
  CHAT_MESSAGES_GAP_REM,
  CHAT_USER_BUBBLE_WIDTH,
  CHAT_WRAP_ANYWHERE,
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
 *   a badge or button in the header, or the subtitle missing, moved
 *     off the title, or out of the muted UI face                     -> S3
 *   more than four prompt rows, a prompt chip row in the dock, or the
 *     wordmark or the profile claim back                             -> S4
 *   the page or view going back through history (the router's or the
 *     browser's) or to the dashboard                                 -> S5
 *   a button or input shorter than 44px                              -> S6
 *   a colour literal, a shadow, a gradient, a font stack, a colour
 *     class naming anything but a ui-* token, white or transparent,
 *     or an off-token radius                                         -> S7
 *   the dock lifted off the bottom or without its white background   -> S8
 *   the error row moved inside one of the two branches               -> S10
 *   the messages area cleared by a class, by less than the dock's
 *     row plus the gap, or with no gap                               -> S11, S11b
 *   any text but the input at 16px, or the input under 16px          -> S12
 *   the writing line moved inside one of the two branches, or the
 *     prompt rows left pressable while a request is in flight        -> S13
 *   the header, the conversation or the dock given a width of its
 *     own, or the shared width set to anything but max-w-2xl         -> S14
 *   the user's bubble without its 32rem ceiling or its 85% share     -> S14b
 *   marks read in the user's bubble, its line breaks collapsed, or
 *     the bubble or the answer without the anywhere line break       -> S15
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

describe("S3 the header is the title and its subtitle", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("one h1, Noor AI, in the display face, the subtitle under it, no button (%s)", (_state, html) => {
    const h1s = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/g) ?? [];
    expect(h1s).toHaveLength(1);
    expect(h1s[0].replace(/<[^>]*>/g, "")).toBe("Noor AI");
    expect(classOf(openingTag(h1s[0]))).toMatch(/(^|\s)font-display(\s|$)/);
    const headers = html.match(/<header\b[\s\S]*?<\/header>/g) ?? [];
    expect(headers).toHaveLength(1);
    expect(tags(headers[0], "button")).toHaveLength(0);
    expect(headers[0]).toContain(h1s[0]);
    const subtitle = /<\/h1>\s*(<p\b[^>]*>)([^<]*)<\/p>/.exec(headers[0]);
    expect(subtitle?.[2]).toBe("AI assistant");
    const subtitleClass = classOf(subtitle?.[1] ?? "");
    expect(subtitleClass).toMatch(/(^|\s)font-ui(\s|$)/);
    expect(subtitleClass).toMatch(/(^|\s)text-ui-muted(\s|$)/);
    expect(subtitleClass).toMatch(/(^|\s)text-\[1[34]px\](\s|$)/);
    expect(html.split("AI assistant")).toHaveLength(2);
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
    expect(source).not.toMatch(/\bhistory\.(?:back|go)\s*\(/);
    expect(source).not.toMatch(/router\.replace\(\s*["']\/dashboard["']\s*\)/);
  });
});

describe("S6 every control is at least 44px tall", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("buttons and inputs (%s)", (_state, html) => {
    const controls = [...tags(html, "button"), ...tags(html, "input"), ...tags(html, "textarea")];
    expect(controls.length).toBeGreaterThan(0);
    for (const tag of controls) {
      expect(classOf(tag)).toMatch(/(^|\s)(min-h-\[44px\]|h-11)(\s|$)/);
    }
  });
});

describe("S7 the page and view use the design tokens only", () => {
  // Colour utilities may name a ui-* token, white or transparent (text: a
  // ui-* token or white). Every other class with one of these prefixes must
  // be a width, a size, an alignment or a reset.
  const COLOUR = String.raw`(?:ui-[A-Za-z]+|white|transparent)`;
  const ALLOWED = [
    new RegExp(`^bg-${COLOUR}$`),
    new RegExp(`^border(?:-[trblxy])?-${COLOUR}$`),
    /^border(?:-[trblxy])?(?:-\d+)?$/,
    new RegExp(`^(?:ring|outline|fill|stroke)-${COLOUR}$`),
    /^(?:ring|outline|stroke)-\d+$/,
    /^(?:ring|outline)-offset-\d+$/,
    /^outline-none$/,
    /^text-(?:ui-[A-Za-z]+|white)$/,
    /^text-(?:\[\d+(?:\.\d+)?(?:px|rem)\]|xs|sm|base|lg|xl|[2-9]xl)$/,
    /^text-(?:left|center|right|justify|start|end)$/,
  ];

  /** Every class in the source with a colour-bearing prefix, variants removed. */
  function colourPrefixed(source: string): string[] {
    return source
      .split(/[\s"'`{}$]+/)
      .map((token) => token.replace(/^(?:[\w-]+:)+/, ""))
      .filter((token) => /^(?:bg|border|ring|outline|fill|stroke|text)-/.test(token));
  }

  it.each([
    ["page", PAGE_SOURCE],
    ["view", VIEW_SOURCE],
  ])("%s has no literal colour, shadow, gradient or font stack", (_name, source) => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/rgba?\(/);
    expect(source).not.toMatch(/fontFamily/);
    expect(source).not.toMatch(/shadow/);
    expect(source).not.toMatch(/gradient/i);
    const classes = colourPrefixed(source);
    expect(classes).toContain("bg-ui-ink");
    expect(classes).toContain("text-ui-ink");
    const outside = classes.filter((c) => !ALLOWED.some((re) => re.test(c)));
    expect(outside).toEqual([]);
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
    expect(padding).toBe(CHAT_MESSAGES_BOTTOM_PADDING);
    const parts = /^calc\(([\d.]+)rem \+ (.+)\)$/.exec(padding);
    expect(parts).not.toBeNull();
    expect(Number(parts?.[1])).toBe(CHAT_DOCK_ROW_REM + CHAT_MESSAGES_GAP_REM);
    expect(parts?.[2]).toBe(BOTTOM_NAV_CLEARANCE);
    expect(classOf(area)).not.toMatch(/(^|\s)pb-/);
  });

  it("S11b the padding above the clearance covers the dock's row and a gap", () => {
    expect(CHAT_MESSAGES_GAP_REM).toBeGreaterThan(0);
    const dock = elementWith(EMPTY, "data-chat-dock");
    const row = openingTag(/<form\b[\s\S]*$/.exec(dock)?.[0] ?? "");
    const topPadding = Number(/(?:^|\s)pt-(\d+)(?:\s|$)/.exec(classOf(row))?.[1] ?? NaN) * 4;
    const input = [...tags(dock, "input"), ...tags(dock, "textarea")][0] ?? "";
    const inputHeight = Number(/min-h-\[(\d+)px\]/.exec(classOf(input))?.[1] ?? NaN);
    expect(topPadding).toBe(12);
    expect(inputHeight).toBe(44);
    expect(CHAT_DOCK_ROW_REM * 16).toBeGreaterThanOrEqual(topPadding + inputHeight);
  });
});

describe("S14 the header, the conversation and the dock share one width", () => {
  /** Every max-w-* class on the tag. */
  function maxWidths(tag: string): string[] {
    return classOf(tag).split(/\s+/).filter((c) => c.startsWith("max-w-"));
  }

  it("the shared width is max-w-2xl", () => {
    expect(CHAT_COLUMN_WIDTH).toBe("max-w-2xl");
  });

  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("each of the three carries it and no other width (%s)", (_state, html) => {
    const header = /<header\b[^>]*>\s*(<div\b[^>]*>)/.exec(html)?.[1] ?? "";
    const area = elementWith(html, "data-chat-messages");
    const messages = tags(area.slice(openingTag(area).length), "div")[0] ?? "";
    const dock = tags(elementWith(html, "data-chat-dock"), "form")[0] ?? "";
    for (const tag of [header, messages, dock]) {
      expect(tag).not.toBe("");
      expect(maxWidths(tag)).toEqual([CHAT_COLUMN_WIDTH]);
    }
  });

  it("S14b the user's bubble takes 85% of the column, up to 32rem", () => {
    expect(CHAT_USER_BUBBLE_WIDTH).toBe("max-w-[min(85%,32rem)]");
    const user = openingTag(elementWith(TALK, 'data-chat-role="user"'));
    expect(maxWidths(user)).toEqual([CHAT_USER_BUBBLE_WIDTH]);
  });
});

describe("S15 the user's message is drawn as typed, and nothing overflows sideways", () => {
  const TYPED = "**not bold**\n- not a bullet\n# not a heading\nhttps://example.com/" + "a".repeat(80);
  const html = render({
    messages: [
      { id: "u1", role: "user", content: TYPED },
      { id: "a1", role: "assistant", content: "x".repeat(120) },
    ],
  });
  const user = elementWith(html, 'data-chat-role="user"');
  const noor = elementWith(html, 'data-chat-role="assistant"');

  it("no mark is read in the user's bubble, and its line breaks are kept", () => {
    expect(user).toContain(`<span class="sr-only">You: </span><span>${TYPED}</span>`);
    expect(user).not.toContain("<strong");
    expect(user).not.toContain("•");
    expect(classOf(openingTag(user))).toMatch(/(^|\s)whitespace-pre-wrap(\s|$)/);
  });

  it("both the bubble and the answer break a long word anywhere", () => {
    expect(CHAT_WRAP_ANYWHERE).toBe("[overflow-wrap:anywhere]");
    for (const element of [user, noor]) {
      expect(classOf(openingTag(element)).split(/\s+/)).toContain(CHAT_WRAP_ANYWHERE);
    }
  });
});

// Mutation: the bubble drawing msg.content raw -> S15b red.
describe("S15b a user message with blank lines around it is drawn without them", () => {
  it("leading and trailing blank lines are dropped, inner ones kept", () => {
    const html = render({
      messages: [
        { id: "u1", role: "user", content: "\n\n\n\n\nS" },
        { id: "u2", role: "user", content: "  \na\n\n\nb\n\n  " },
      ],
    });
    expect(html).toContain('<span class="sr-only">You: </span><span>S</span>');
    expect(html).toContain('<span class="sr-only">You: </span><span>a\n\n\nb</span>');
  });
});

describe("S12 only the message input is 16px", () => {
  it.each([
    ["empty", EMPTY],
    ["conversation", TALK],
  ])("%s", (_state, html) => {
    const inputs = [...tags(html, "input"), ...tags(html, "textarea")];
    expect(inputs).toHaveLength(1);
    expect(classOf(inputs[0])).toMatch(/(^|\s)text-\[16px\](\s|$)/);
    const sixteen = (html.match(/<\w+\b[^>]*\btext-\[16px\][^>]*>/g) ?? []);
    expect(sixteen).toEqual(inputs);
    const user = openingTag(elementWith(TALK, 'data-chat-role="user"'));
    expect(classOf(user)).toMatch(/(^|\s)text-\[15px\](\s|$)/);
  });
});
