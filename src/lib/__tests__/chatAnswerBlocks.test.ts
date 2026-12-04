import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { classifyAnswerLine, parseAnswerBlocks } from "../chatAnswerBlocks";
import { ChatScreen } from "@/app/chat/ChatView";

/**
 * How an answer is cut into blocks (chatAnswerBlocks.ts), and how the chat
 * screen draws them.
 */

describe("classifyAnswerLine", () => {
  it("one or two digits, a dot and a space start a numbered item", () => {
    expect(classifyAnswerLine("1. Pay rent")).toEqual({ kind: "numbered", text: "1. Pay rent" });
    expect(classifyAnswerLine("10. Save")).toEqual({ kind: "numbered", text: "10. Save" });
  });

  it("a longer number, or no space after the dot, is ordinary text", () => {
    expect(classifyAnswerLine("2025. was a good year")).toEqual({
      kind: "text",
      text: "2025. was a good year",
    });
    expect(classifyAnswerLine("100. items")).toEqual({ kind: "text", text: "100. items" });
    expect(classifyAnswerLine("3.5% interest")).toEqual({ kind: "text", text: "3.5% interest" });
    expect(classifyAnswerLine(" 1. indented")).toEqual({ kind: "text", text: " 1. indented" });
  });

  it("a heading loses its marks, one to six of them", () => {
    expect(classifyAnswerLine("# Budget")).toEqual({ kind: "text", text: "Budget" });
    expect(classifyAnswerLine("###### Deep")).toEqual({ kind: "text", text: "Deep" });
    expect(classifyAnswerLine("####### seven")).toEqual({ kind: "text", text: "####### seven" });
    expect(classifyAnswerLine("#hashtag")).toEqual({ kind: "text", text: "#hashtag" });
  });

  it("each bullet mark starts a bullet, and two to four spaces before it one level deeper", () => {
    for (const mark of ["-", "•", "*"]) {
      expect(classifyAnswerLine(`${mark} rent`)).toEqual({ kind: "bullet", text: "rent", level: 0 });
      for (const indent of ["  ", "   ", "    "]) {
        expect(classifyAnswerLine(`${indent}${mark} food`)).toEqual({
          kind: "bullet",
          text: "food",
          level: 1,
        });
      }
    }
    expect(classifyAnswerLine("     - five spaces")).toEqual({ kind: "text", text: "     - five spaces" });
    expect(classifyAnswerLine(" - one space")).toEqual({ kind: "text", text: " - one space" });
  });

  it("bold, italics, code and links are not bullets or headings", () => {
    expect(classifyAnswerLine("**Rent** first")).toEqual({ kind: "text", text: "**Rent** first" });
    expect(classifyAnswerLine("*maybe* later")).toEqual({ kind: "text", text: "*maybe* later" });
    expect(classifyAnswerLine("-5 dollars")).toEqual({ kind: "text", text: "-5 dollars" });
    expect(classifyAnswerLine("[site](https://x.example)")).toEqual({
      kind: "text",
      text: "[site](https://x.example)",
    });
  });

  it("a divider line of each form is blank", () => {
    for (const line of ["---", "***", "* * *", "- - -", "-----", "  ***"]) {
      expect(classifyAnswerLine(line)).toEqual({ kind: "blank" });
    }
  });

  it("a line of underscores is not a divider and stays as written", () => {
    for (const line of ["____", "___", "_ _ _", "_ _ _ ", "Name: ____"]) {
      expect(classifyAnswerLine(line)).toEqual({ kind: "text", text: line });
    }
  });

  it("a divider is never a bullet", () => {
    expect(classifyAnswerLine("* * *")).not.toMatchObject({ kind: "bullet" });
    expect(classifyAnswerLine("- - -")).not.toMatchObject({ kind: "bullet" });
    expect(classifyAnswerLine("  - - -")).not.toMatchObject({ kind: "bullet" });
  });

  it("fewer than three marks, mixed marks, or other text is not a divider", () => {
    expect(classifyAnswerLine("--")).toEqual({ kind: "text", text: "--" });
    expect(classifyAnswerLine("-*-")).toEqual({ kind: "text", text: "-*-" });
    expect(classifyAnswerLine("--- end")).toEqual({ kind: "text", text: "--- end" });
    expect(classifyAnswerLine("- - x")).toEqual({ kind: "bullet", text: "- x", level: 0 });
  });

  it("one or two digits and a closing parenthesis start a numbered item", () => {
    expect(classifyAnswerLine("1) Pay rent")).toEqual({ kind: "numbered", text: "1) Pay rent" });
    expect(classifyAnswerLine("12) Save")).toEqual({ kind: "numbered", text: "12) Save" });
    expect(classifyAnswerLine("123) items")).toEqual({ kind: "text", text: "123) items" });
    expect(classifyAnswerLine("1)no space")).toEqual({ kind: "text", text: "1)no space" });
  });

  it("a quoted line loses its mark and is an ordinary line", () => {
    expect(classifyAnswerLine("> Pay yourself first")).toEqual({
      kind: "text",
      text: "Pay yourself first",
    });
    expect(classifyAnswerLine("> - rent")).toEqual({ kind: "text", text: "- rent" });
    expect(classifyAnswerLine(">no space")).toEqual({ kind: "text", text: ">no space" });
  });

  it("a quote or heading mark with nothing after it is blank", () => {
    expect(classifyAnswerLine("> ")).toEqual({ kind: "blank" });
    expect(classifyAnswerLine("#  ")).toEqual({ kind: "blank" });
  });

  it("table rows, their divider row included, stay as written", () => {
    expect(classifyAnswerLine("| a | b |")).toEqual({ kind: "text", text: "| a | b |" });
    expect(classifyAnswerLine("|---|---|")).toEqual({ kind: "text", text: "|---|---|" });
  });

  it("an empty or whitespace-only line is blank", () => {
    expect(classifyAnswerLine("")).toEqual({ kind: "blank" });
    expect(classifyAnswerLine("   \t")).toEqual({ kind: "blank" });
  });
});

describe("parseAnswerBlocks", () => {
  it("several blank lines in a row make one gap, and none at the ends", () => {
    expect(parseAnswerBlocks("\n\nFirst\n\n\n \nSecond\nThird\n\n")).toEqual([
      { kind: "text", text: "First", gapBefore: false },
      { kind: "text", text: "Second", gapBefore: true },
      { kind: "text", text: "Third", gapBefore: false },
    ]);
  });

  it("a gap carries over to a list after it", () => {
    expect(parseAnswerBlocks("Steps:\n\n1. Save\n- rent\n  - food")).toEqual([
      { kind: "text", text: "Steps:", gapBefore: false },
      { kind: "numbered", text: "1. Save", gapBefore: true },
      { kind: "bullet", text: "rent", level: 0, gapBefore: false },
      { kind: "bullet", text: "food", level: 1, gapBefore: false },
    ]);
  });

  it("an escaped dollar sign is drawn plain, and CRLF counts as a line break", () => {
    expect(parseAnswerBlocks("Pay \\$5\r\n\r\nDone")).toEqual([
      { kind: "text", text: "Pay $5", gapBefore: false },
      { kind: "text", text: "Done", gapBefore: true },
    ]);
  });

  it("a divider is one paragraph gap, and none at the ends", () => {
    expect(parseAnswerBlocks("---\nFirst\n\n* * *\n\nSecond\n***")).toEqual([
      { kind: "text", text: "First", gapBefore: false },
      { kind: "text", text: "Second", gapBefore: true },
    ]);
  });

  it("a line of underscores is kept as a line of its own", () => {
    expect(parseAnswerBlocks("Your income:\n____\n\nDone")).toEqual([
      { kind: "text", text: "Your income:", gapBefore: false },
      { kind: "text", text: "____", gapBefore: false },
      { kind: "text", text: "Done", gapBefore: true },
    ]);
  });

  it("empty text has no blocks", () => {
    expect(parseAnswerBlocks("")).toEqual([]);
    expect(parseAnswerBlocks("\n\n")).toEqual([]);
  });
});

describe("the chat screen draws the blocks", () => {
  function answer(content: string): string {
    const html = renderToStaticMarkup(
      createElement(ChatScreen, {
        userName: "",
        prompts: [],
        messages: [{ id: "a1", role: "assistant", content }],
        isLoading: false,
        error: null,
        onSend: () => {},
      })
    );
    const start = html.indexOf('data-chat-role="assistant"');
    return html.slice(start, html.indexOf("</main>"));
  }

  it("a heading is ordinary text, with no bold and no size", () => {
    const html = answer("# Budget\nText");
    expect(html).toContain('<span class="block">Budget</span>');
    expect(html).not.toContain("#");
    expect(html).not.toMatch(/<h[1-6]\b/);
    expect(html).not.toContain("<strong");
  });

  it("a gap is space above the next block; a nested bullet sits deeper", () => {
    const html = answer("One\n\n\nTwo\n- a\n  - b");
    expect(html).toContain('<span class="block">One</span><span class="block mt-3">Two</span>');
    expect(html).toContain('<span class="block ml-3 my-0.5">• a</span>');
    expect(html).toContain('<span class="block ml-7 my-0.5">• b</span>');
  });

  it("the answer block carries no flex-only width class", () => {
    const html = answer("Text");
    expect(html.slice(0, html.indexOf(">"))).not.toContain("min-w-0");
  });

  it("bold stays bold; links and code stay text", () => {
    const html = answer("**Rent** at [site](https://x.example) `code`");
    expect(html).toContain("<strong>Rent</strong> at [site](https://x.example) `code`");
    expect(html).not.toMatch(/<a\b/);
  });
});
