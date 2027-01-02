import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SRC, codeBySourceFile } from "./sourceProbe";

/**
 * What the app says about itself outside the landing and waitlist pages: the
 * description a browser, a search result or an installed app shows, and the
 * screens drawn before signing in.
 *
 * Mutations and the tests each one turns red:
 *   either description changed without the other            -> D1
 *   any visible word of /welcome changed, added or removed  -> D2
 *   the removed promise written into any screen again       -> D3
 */

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/contexts/LanguageContext", () => ({ LanguageProvider: () => null }));
vi.mock("@/components/layout/ClientLayout", () => ({ ClientLayout: () => null }));

import { metadata } from "@/app/layout";
import WelcomePage from "@/app/welcome/page";

describe("what the app says about itself", () => {
  it("D1 the page description and the installed app's are one sentence", () => {
    const manifest = JSON.parse(readFileSync(path.join(SRC, "app/manifest.webmanifest"), "utf8"));
    expect(metadata.description).toBe(
      "See an estimate of what's left to spend before your next paycheck."
    );
    expect(manifest.description).toBe(metadata.description);
  });

  it("D2 /welcome says exactly this", () => {
    const text = renderToStaticMarkup(createElement(WelcomePage))
      .split(/<[^>]+>/)
      .map((t) => t.replace(/&#x27;/g, "'").trim())
      .filter((t) => t !== "");
    expect(text).toEqual([
      "NOOR",
      "Welcome to NOOR.",
      "We're here to help you make sense of your money.",
      "No rush. Take your time.",
      "We'll guide you step by step.",
      "Get Started",
      "I already have an account",
    ]);
  });

  it("D3 no screen says the data always stays private, in words or through the strings file", () => {
    const found: string[] = [];
    codeBySourceFile().forEach((code, file) => {
      if (/data stays private|privacyFooter/i.test(code)) found.push(file);
    });
    expect(found).toEqual([]);
  });
});
