import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two public pages, /landing and /waitlist, rendered and pressed.
 *
 * There is no DOM here. The page's own useState is replaced with a store this
 * file holds, so a handler found in the page's element tree can be called and
 * the page rendered again with what it set. Effects do not run: the menu's
 * marking of the section being read is not covered.
 *
 * Mutations and the tests each one turns red:
 *   any visible word changed, added or removed        -> L1, L2, W1, W2, W3
 *   a word that promises what the app does not do     -> L3, W4
 *   an amount written by hand instead of worked out   -> L4
 *   a menu link to an id the page does not have       -> L5
 *   an early-access link elsewhere, or unstyled       -> L6
 *   an always-on transition or smooth scroll          -> L7
 *   the request, or a state's sentence, changed       -> W2, W3
 *   an example question the chat gives no figures for -> L9
 *   the focus not moved to the message, or moved again
 *     on every render                                 -> W5
 */

const store = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = (initial: unknown) => {
    const i = store.at++;
    if (!(i in store.slots)) {
      store.slots[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    }
    const set = (next: unknown) => {
      store.slots[i] =
        typeof next === "function" ? (next as (v: unknown) => unknown)(store.slots[i]) : next;
    };
    return [store.slots[i], set];
  };
  return { ...actual, useState, useEffect: () => undefined };
});

vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return { default: (props: Record<string, unknown>) => h("a", props) };
});

import LandingPage from "@/app/landing/page";
import WaitlistPage from "@/app/waitlist/page";
import { isFinancialPlanningQuestion } from "@/lib/plaidChatContext";
import tailwindConfig from "../../../tailwind.config";

type Page = () => ReactElement;
type Props = Record<string, unknown> & { children?: ReactNode };

beforeEach(() => {
  store.slots = [];
  store.at = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function html(page: Page): string {
  store.at = 0;
  return renderToStaticMarkup(createElement(page));
}

/** Every host element of the page as it stands, components opened up. */
function elements(page: Page): Array<{ type: string; props: Props }> {
  store.at = 0;
  const out: Array<{ type: string; props: Props }> = [];
  const visit = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      const { type } = child;
      const props = child.props as Props;
      if (typeof type === "function") {
        visit((type as (p: Props) => ReactNode)(props));
        return;
      }
      if (typeof type === "string") out.push({ type, props });
      visit(props.children);
    });
  };
  visit(page());
  return out;
}

function decode(s: string): string {
  return s
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\u00a0/g, " ");
}

/** The visible text, one entry per run of text between tags. */
function lines(markup: string): string[] {
  return markup
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .split(/<[^>]+>/)
    .map((t) => decode(t).trim())
    .filter((t) => t !== "");
}

/** What is read out or shown but is not text: names and placeholders. */
function spokenAttributes(markup: string): string[] {
  const out: string[] = [];
  const re = /\b(?:aria-label|placeholder|title|alt)="([^"]*)"/g;
  for (let m = re.exec(markup); m; m = re.exec(markup)) out.push(decode(m[1]));
  return out;
}

function press(page: Page, label: string): void {
  const found = elements(page).filter(
    (e) => e.type === "button" && lines(renderToStaticMarkup(createElement("p", null, e.props.children))).join(" ") === label
  );
  expect(found, label).toHaveLength(1);
  (found[0].props.onClick as () => void)();
}

/**
 * "safe" and "never" are matched as whole words: the example Plan screen
 * draws the app's own label "Safety floor", and "whenever" is on the page.
 * Every other entry is matched anywhere.
 */
const NOT_SAID: RegExp[] = [
  /sweep/i,
  /automatically/i,
  /saves for you/i,
  /\bsafe\b/i,
  /\bnever\b/i,
  /perks/i,
  /drops/i,
  /guaranteed/i,
  /closed alpha/i,
  /invites/i,
  /we['’]ll handle the rest/i,
];

function expectNoneSaid(markup: string): void {
  const said = lines(markup).concat(spokenAttributes(markup)).join(" ");
  expect(said.length).toBeGreaterThan(100);
  for (const word of NOT_SAID) expect(said).not.toMatch(word);
}

const FLOORS = [
  { button: "$500", floor: 500, free: 865 },
  { button: "$750", floor: 750, free: 615 },
  { button: "$1,000", floor: 1000, free: 365 },
];

const QUESTIONS = [
  "how much can I spend right now?",
  "what do I spend in a month?",
  "can I afford cabo in march?",
  "how much are my recurring charges?",
];

const ANSWERS = [
  "About $615 until September 11. That’s an estimate, after setting aside what you’re likely to need until then.",
  "About $2,960 a month on average, over the last three full months.",
  "I can’t tell yet. I can see about $615 left until September 11, but not what March looks like. What would the trip cost?",
  "You have 4, about $1,720 a month in total. The next one is expected September 1.",
];

const LANDING_TEXT = [
  "NOOR",
  "What’s left",
  "The app",
  "Ask it",
  "What it can’t do",
  "Get early access",
  "Money, made easy.",
  "You got paid on Friday. Noor takes out rent, bills and what you usually spend, and shows an estimate of what’s left.",
  "Get early access",
  "Not open yet. We’ll email you when it is.",
  "Rent",
  "$1,450",
  "Bills",
  "$245",
  "Usual spending",
  "$420",
  "Stays in checking",
  "$750",
  "Free to spend",
  "$615",
  "$3,480 in checking on August 29, to last until September 11. Example figures.",
  "Keep at least",
  "$500",
  "$750",
  "$1,000",
  "There isn’t much to learn.",
  "Most days the dashboard is the only screen you need. Plan shows how it got to that number.",
  "Example screens and figures.",
  "NOOR",
  "Updated Aug 29",
  "$615.00 free to spend until Sep 11",
  "Coming up",
  "Rent",
  "Sep 1",
  "$1,450.00 a month",
  "Electricity",
  "Sep 3",
  "$120.00 a month",
  "Phone and internet",
  "Sep 4",
  "$125.00 a month",
  "Net worth",
  "$5,880.00",
  "Plan",
  "Until Sep 11",
  "Going out",
  "Upcoming recurring bills",
  "$1,695.00",
  "Essential spending, including a share of taxes and insurance",
  "$260.00",
  "Your usual other spending",
  "$160.00",
  "Safety floor",
  "$750.00",
  "Left over",
  "Free to spend",
  "$615.00",
  ...QUESTIONS,
  ANSWERS[2],
  "Example answers. Noor AI works from your connected accounts and can get things wrong, so check anything important.",
  "What Noor can’t do",
  "Move your money",
  "It reads your accounts. It has no way to make a transfer or a payment.",
  "See your bank password",
  "You sign in through Plaid, the service that connects your bank. The key it gives us is encrypted.",
  "Stop you from leaving",
  "Disconnect a bank or delete your account whenever you like.",
  "Noor isn’t open yet.",
  "Get early access",
  "© 2026 Rindaman Inc. Made in Seoul and Berkeley.",
  "Privacy",
  "Terms",
];

/** The compiled rules of a page's own classes, as the build's Tailwind writes them. */
async function css(markup: string): Promise<string> {
  const result = await postcss([
    tailwindcss({ ...tailwindConfig, content: [{ raw: markup, extension: "html" }] }),
  ]).process("@tailwind utilities;", { from: undefined });
  return result.css;
}

describe("/landing", () => {
  it("L1 says exactly this", () => {
    const markup = html(LandingPage);
    expect(lines(markup)).toEqual(LANDING_TEXT);
    expect(spokenAttributes(markup)).toEqual([
      "Sections",
      "Example: $3,480 in checking, divided up",
      "Amount to keep in checking",
      "Questions to try",
    ]);
  });

  it("L2 each question shows its own answer, and only that one", () => {
    QUESTIONS.forEach((question, i) => {
      press(LandingPage, question);
      const text = lines(html(LandingPage));
      expect(ANSWERS.filter((a) => text.indexOf(a) >= 0)).toEqual([ANSWERS[i]]);
    });
  });

  it("L3 promises nothing the app does not do, whatever is pressed", () => {
    for (const { button } of FLOORS) {
      press(LandingPage, button);
      for (const question of QUESTIONS) {
        press(LandingPage, question);
        expectNoneSaid(html(LandingPage));
      }
    }
  });

  it.each(FLOORS)("L4 with $floor kept, every amount agrees", ({ button, floor, free }) => {
    const usd = (n: number) => "$" + n.toLocaleString("en-US");
    press(LandingPage, button);

    const all = elements(LandingPage);
    const bar = all.find((e) => String(e.props["aria-label"] ?? "").indexOf("Example: ") === 0);
    const text = lines(renderToStaticMarkup(createElement("div", null, bar?.props.children)));
    const amounts = text.filter((_, i) => i % 2 === 1).map((t) => Number(t.replace(/[$,]/g, "")));
    expect(amounts).toEqual([1450, 245, 420, floor, free]);
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(3480);
    // The widths drawn are the amounts written.
    const widths = all
      .map((e) => (e.props.style as { flexGrow?: number } | undefined)?.flexGrow)
      .filter((n) => n !== undefined);
    expect(widths).toEqual(amounts);

    const page = lines(html(LandingPage));
    expect(page).toContain(`${usd(free)}.00 free to spend until Sep 11`);
    const plan = page.slice(page.indexOf("Going out"), page.indexOf(QUESTIONS[0]));
    expect(plan[plan.indexOf("Safety floor") + 1]).toBe(`${usd(floor)}.00`);
    expect(plan[plan.indexOf("Free to spend") + 1]).toBe(`${usd(free)}.00`);
    const planCents = plan.filter((t) => t[0] === "$").map((t) => Number(t.replace(/[$,]/g, "")));
    expect(planCents.reduce((a, b) => a + b, 0)).toBe(3480);

    press(LandingPage, QUESTIONS[0]);
    expect(lines(html(LandingPage))).toContain(ANSWERS[0].replace("$615", usd(free)));
    press(LandingPage, QUESTIONS[2]);
    expect(lines(html(LandingPage))).toContain(ANSWERS[2].replace("$615", usd(free)));

    const pressed = elements(LandingPage)
      .filter((e) => e.type === "button" && e.props["aria-pressed"] === true)
      .map((e) => lines(renderToStaticMarkup(createElement("p", null, e.props.children))).join(" "));
    expect(pressed).toEqual([button, QUESTIONS[2]]);
  });

  it("L5 every link inside the page has the section it names", () => {
    const all = elements(LandingPage);
    const ids = all.map((e) => e.props.id).filter((id) => id !== undefined);
    const hrefs = all.filter((e) => e.type === "a").map((e) => String(e.props.href));
    const inPage = hrefs.filter((h) => h[0] === "#");
    expect(inPage).toEqual(["#top", "#left", "#app", "#ask", "#cant"]);
    for (const h of inPage) expect(ids.filter((id) => id === h.slice(1)), h).toHaveLength(1);
    expect(hrefs.filter((h) => h[0] !== "#")).toEqual([
      "/waitlist",
      "/waitlist",
      "/waitlist",
      "/privacy?back=/landing",
      "/terms?back=/landing",
    ]);
  });

  it("L6 every early-access link goes to /waitlist and is drawn as a button", async () => {
    const markup = html(LandingPage);
    expect(markup).not.toMatch(/<style[^>]*\bjsx\b/);
    const links = elements(LandingPage).filter(
      (e) => e.type === "a" && e.props.children === "Get early access"
    );
    expect(links).toHaveLength(3);
    for (const { props } of links) {
      expect(props.href).toBe("/waitlist");
      const rules = await css(`<a class="${String(props.className)}"></a>`);
      expect(rules).toMatch(/background-color: rgb\(0 0 0/);
      expect(rules).toMatch(/color: rgb\(255 255 255/);
      expect(rules).toMatch(/border-radius: 12px/);
      expect(rules).toMatch(/min-height: (44|54)px/);
      expect(rules).toMatch(/padding-left: (18|26)px/);
    }
  });

  it("L7 with reduced motion nothing moves", async () => {
    const markup = html(LandingPage);
    const styles = markup.match(/<style>[\s\S]*?<\/style>/g) ?? [];
    expect(styles).toEqual([
      "<style>@media (prefers-reduced-motion: no-preference){html{scroll-behavior:smooth}}</style>",
    ]);
    const moving = elements(LandingPage).filter((e) =>
      /\b(transition|animate)-/.test(String(e.props.className ?? ""))
    );
    expect(moving).toHaveLength(5);
    for (const e of moving) expect(e.props.className).toMatch(/motion-reduce:transition-none/);
    expect(await css(markup)).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*transition-property: none/
    );
  });

  it("L8 every link and button shows where the keyboard is, and none is out of its reach", () => {
    for (const page of [LandingPage, WaitlistPage] as Page[]) {
      store.slots = [];
      const controls = elements(page).filter((e) => /^(a|button|input)$/.test(e.type));
      expect(controls.length).toBeGreaterThan(4);
      for (const { type, props } of controls) {
        expect(props.className, type).toMatch(/focus-visible:outline-2/);
        expect(props.tabIndex, type).toBeUndefined();
        if (type === "a") expect(props.href).toBeTruthy();
      }
    }
  });
});

describe("/landing's example questions", () => {
  it("L9 each one is a question the chat may be given figures for", () => {
    const group = elements(LandingPage).filter(
      (e) => e.props["aria-label"] === "Questions to try"
    )[0];
    const asked = lines(renderToStaticMarkup(createElement("div", null, group.props.children)));
    expect(asked).toHaveLength(4);
    expect(asked.filter((q) => !isFinancialPlanningQuestion(q))).toEqual([]);
  });
});

const WAITLIST_TOP = [
  "NOOR",
  "Money, finally on your side.",
  "Not open yet. Join the waitlist.",
  "Noor is for the rest of us, the ones who don’t know where to start. It shows an estimate of what’s left after your bills and usual spending.",
];
const FORM_TEXT = [...WAITLIST_TOP, "Email", "Join waitlist", "Try demo", "How Noor works"];
const withMessage = (message: string) => [
  ...WAITLIST_TOP,
  "Email",
  message,
  "Join waitlist",
  "Try demo",
  "How Noor works",
];

function type(value: string): void {
  const input = elements(WaitlistPage).filter((e) => e.type === "input")[0];
  (input.props.onChange as (e: unknown) => void)({ target: { value } });
}

function submit(): Promise<void> {
  const form = elements(WaitlistPage).filter((e) => e.type === "form")[0];
  return (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => undefined });
}

const answer = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status });

describe("/waitlist", () => {
  it("W1 says exactly this, and its links go where they did", () => {
    const markup = html(WaitlistPage);
    expect(lines(markup)).toEqual(FORM_TEXT);
    expect(spokenAttributes(markup)).toEqual(["you@email.com"]);
    const links = elements(WaitlistPage).filter((e) => e.type === "a");
    expect(links.map((e) => [e.props.children, e.props.href])).toEqual([
      ["NOOR", "/landing"],
      ["Try demo", "/demo"],
      ["How Noor works", "/landing"],
    ]);
  });

  it("W2 sends one POST with the trimmed address, says Joining…, then the list line", async () => {
    let finish: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      () => new Promise<Response>((resolve) => { finish = resolve; })
    );
    vi.stubGlobal("fetch", fetchMock);
    type("  Person@Example.com ");
    const sent = submit();

    expect(fetchMock.mock.calls).toEqual([
      [
        "/api/waitlist",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "Person@Example.com" }),
        },
      ],
    ]);
    expect(lines(html(WaitlistPage))).toEqual([
      ...WAITLIST_TOP, "Email", "Joining…", "Try demo", "How Noor works",
    ]);
    const busy = elements(WaitlistPage).filter((e) => e.type === "input" || e.type === "button");
    expect(busy.map((e) => e.props.disabled)).toEqual([true, true]);

    finish(new Response("{}", { status: 200 }));
    await sent;
    expect(lines(html(WaitlistPage))).toEqual([
      ...WAITLIST_TOP,
      "You’re on the list.",
      "We’ll email you when Noor opens.",
      "Try demo",
      "How Noor works",
    ]);
    expectNoneSaid(html(WaitlistPage));
  });

  it.each([
    ["a duplicate", answer(409, { message: "already_registered" }), "You're already on the list!"],
    ["the server's own message", answer(429, { message: "Slow down." }), "Slow down."],
    ["an answer with no message", answer(500, {}), "Something went wrong. Please try again."],
    [
      "no connection",
      async () => { throw new TypeError("offline"); },
      "Network error. Please check your connection and try again.",
    ],
  ])("W3 %s keeps the form and says so", async (_name, reply, message) => {
    vi.stubGlobal("fetch", vi.fn(reply));
    type("person@example.com");
    await submit();
    expect(lines(html(WaitlistPage))).toEqual(withMessage(message));
    // Typing again clears it.
    type("person@example.co");
    expect(lines(html(WaitlistPage))).toEqual(FORM_TEXT);
  });

  it("W3 a mistyped address is refused before anything is sent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    type("person");
    await submit();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lines(html(WaitlistPage))).toEqual(withMessage("Please enter a valid email address"));
  });

  it("W5 a saved address moves the focus to the message, once", async () => {
    const targets = () => elements(WaitlistPage).filter((e) => typeof e.props.ref === "function");
    expect(targets()).toEqual([]);
    vi.stubGlobal("fetch", vi.fn(answer(200, { success: true })));
    type("person@example.com");
    await submit();

    const [message, ...others] = targets();
    expect(others).toEqual([]);
    expect(message.props.role).toBe("status");
    expect(message.props.tabIndex).toBe(-1);
    const ref = message.props.ref as (el: unknown) => void;
    const focus = vi.fn();
    ref({ focus });
    expect(focus).toHaveBeenCalledTimes(1);
    // React calls a ref with null when the element goes away.
    expect(() => ref(null)).not.toThrow();
    // The same function on the next render, so React does not call it again.
    expect(targets()[0].props.ref).toBe(ref);
  });

  it("W4 promises nothing the app does not do", () => {
    expectNoneSaid(html(WaitlistPage));
  });
});
