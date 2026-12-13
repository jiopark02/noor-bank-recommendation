import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { LegalDocumentBody } from "@/components/legal/LegalDocumentView";
import {
  PRIVACY_POLICY,
  TERMS_OF_SERVICE,
  type LegalDocument,
} from "@/lib/legalDocuments";
import en from "../../../messages/en.json";

/**
 * The Terms of Service and Privacy Policy exist once, in
 * src/lib/legalDocuments.ts. /terms, /privacy and the signup modals of
 * src/app/survey/page.tsx all render that module through LegalDocumentBody,
 * so the text a user accepts is the text whose hash names its version
 * (legalVersions.ts).
 *
 * The survey side is read from source, since the modals render only after a
 * click inside a page that needs a session. LegalDocumentBody is rendered, so
 * a body that dropped, reordered or rewrote a section fails too.
 *
 * Mutations and the test each one turns red:
 *   M24 the privacy modal rendering the terms document              -> T24
 *       (or either modal carrying hardcoded text again)              -> T24
 *   LegalDocumentBody skipping the "Last updated" line or a section -> T24
 *   a privacy page rendering the terms document                     -> L4
 *   M25 a copy of a section put back into messages/en.json          -> T25
 */

const SURVEY = readFileSync(
  fileURLToPath(new URL("../../app/survey/page.tsx", import.meta.url)),
  "utf8"
);

type Block = { kind: "heading" | "paragraph"; text: string };

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function visibleText(inner: string): string {
  return decodeEntities(inner.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Heading and paragraph elements of an HTML fragment, in order. */
function blocks(fragment: string): Block[] {
  const out: Block[] = [];
  const re = /<(h[1-6]|p)\b[^>]*>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment))) {
    out.push({ kind: m[1] === "p" ? "paragraph" : "heading", text: visibleText(m[2]) });
  }
  return out;
}

/** The modal between `startMarker` and `endMarker` in the survey source. */
function surveyModal(startMarker: string, endMarker: string): string {
  const start = SURVEY.indexOf(startMarker);
  const end = SURVEY.indexOf(endMarker, start + 1);
  if (start < 0 || end < 0) {
    throw new Error(`survey/page.tsx: ${startMarker} or ${endMarker} not found; re-point this anchor.`);
  }
  return SURVEY.slice(start, end);
}

function modalTitleKey(modal: string): string {
  const title = /<h2\b[^>]*>\s*\{t\("([^"]+)"\)\}\s*<\/h2>/.exec(modal);
  if (!title) throw new Error("survey/page.tsx: no t(\"...\") title in a modal.");
  return title[1];
}

function renderedBlocks(doc: LegalDocument): Block[] {
  return blocks(renderToStaticMarkup(createElement(LegalDocumentBody, { doc })));
}

/** What LegalDocumentBody must show for a document: every line of it, in order. */
function expectedBlocks(doc: LegalDocument): Block[] {
  const out: Block[] = [{ kind: "paragraph", text: doc.lastUpdated }];
  for (const section of doc.sections) {
    out.push({ kind: "heading", text: section.heading });
    out.push({ kind: "paragraph", text: section.body });
  }
  return out;
}

function lookup(key: string): unknown {
  return key.split(".").reduce<unknown>(
    (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
    en
  );
}

const TERMS_MODAL = surveyModal("{/* Terms Modal */}", "{/* Privacy Modal */}");
const PRIVACY_MODAL = surveyModal("{/* Privacy Modal */}", "{/* Bottom Navigation */}");

describe("legal documents: one copy, rendered by the pages and the survey modals", () => {
  it("T24 each survey modal renders its own document from the module, and no text of its own", () => {
    const termsRender = TERMS_MODAL.match(/<LegalDocumentBody doc=\{(\w+)\} \/>/g) || [];
    const privacyRender = PRIVACY_MODAL.match(/<LegalDocumentBody doc=\{(\w+)\} \/>/g) || [];
    expect(termsRender).toEqual(["<LegalDocumentBody doc={TERMS_OF_SERVICE} />"]);
    expect(privacyRender).toEqual(["<LegalDocumentBody doc={PRIVACY_POLICY} />"]);
    for (const modal of [TERMS_MODAL, PRIVACY_MODAL]) {
      expect(modal).not.toMatch(/<h3\b/);
      expect(modal).not.toContain("Last updated");
    }
    for (const doc of [TERMS_OF_SERVICE, PRIVACY_POLICY]) {
      for (const section of doc.sections) {
        expect(SURVEY).not.toContain(section.heading);
      }
    }
    expect(renderedBlocks(TERMS_OF_SERVICE)).toEqual(expectedBlocks(TERMS_OF_SERVICE));
    expect(renderedBlocks(PRIVACY_POLICY)).toEqual(expectedBlocks(PRIVACY_POLICY));
    expect(TERMS_OF_SERVICE.sections.length).toBeGreaterThan(2);
    expect(PRIVACY_POLICY.sections.length).toBeGreaterThan(2);
  });

  it("L3 titles come from the same messages key the modals use", () => {
    expect(TERMS_OF_SERVICE.titleKey).toBe(modalTitleKey(TERMS_MODAL));
    expect(PRIVACY_POLICY.titleKey).toBe(modalTitleKey(PRIVACY_MODAL));
    expect(typeof lookup(TERMS_OF_SERVICE.titleKey)).toBe("string");
    expect(typeof lookup(PRIVACY_POLICY.titleKey)).toBe("string");
  });

  it("T25 messages/en.json carries only the two titles, not a copy of the text", () => {
    const survey = (en as unknown as { survey: Record<string, Record<string, unknown>> }).survey;
    expect(Object.keys(survey.terms)).toEqual(["title"]);
    expect(Object.keys(survey.privacy)).toEqual(["title"]);
  });

  it("L4 each page renders its own document", () => {
    const page = (route: string) =>
      readFileSync(fileURLToPath(new URL(`../../app/${route}/page.tsx`, import.meta.url)), "utf8");
    expect(page("terms")).toMatch(/<LegalDocumentPage doc=\{TERMS_OF_SERVICE\} \/>/);
    expect(page("privacy")).toMatch(/<LegalDocumentPage doc=\{PRIVACY_POLICY\} \/>/);
  });
});
