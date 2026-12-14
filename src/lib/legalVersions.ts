import {
  PRIVACY_POLICY,
  TERMS_OF_SERVICE,
  type LegalDocument,
} from "@/lib/legalDocuments";

/**
 * The documents a user accepts, and the version of each the server knows as
 * current.
 *
 * A version is named (`name`) and identified by the sha256 of the document's
 * canonical text (`canonicalLegalText` below). Acceptance is recorded per item
 * and text (public.user_consents), and a user may use the signed-in app only
 * while every item here has a record carrying its current sha256; the name
 * stored with a record is not compared (consentState.ts).
 *
 * Changing a document's text is a new version: change the text in
 * legalDocuments.ts, then this file's `name` and `sha256` for that item, then
 * add the new version to the list of released versions in
 * legalVersions.test.ts. That test computes the hash of the text and fails
 * while the constant here does not match it. Every user is then asked to
 * accept the new version on their next visit.
 *
 * No hash is computed at run time: the page middleware imports this module,
 * and the edge runtime it runs in has no node:crypto.
 */

export const CONSENT_ITEMS = ["terms", "privacy"] as const;

export type ConsentItem = (typeof CONSENT_ITEMS)[number];

export type LegalVersion = { name: string; sha256: string };

export const LEGAL_VERSIONS: Record<ConsentItem, LegalVersion> = {
  terms: {
    name: "2026-01",
    sha256: "36e41e51068c19f9b0847f6cf46c0f309be38b2c07b0b56b4f3a12392f3faf9f",
  },
  privacy: {
    name: "2026-01",
    sha256: "0bffebb6f09781f721b46723cb4832c5b3e51264eea7739e5805e75ddf8ca672",
  },
};

export const LEGAL_DOCUMENT_BY_ITEM: Record<ConsentItem, LegalDocument> = {
  terms: TERMS_OF_SERVICE,
  privacy: PRIVACY_POLICY,
};

/**
 * The text a version's hash covers: the "Last updated" line, then each
 * section as its heading, a line break and its body, sections separated by a
 * blank line, normalized to NFC, with no trailing line break. The hash is of
 * its UTF-8 bytes. The title is not part of it: it is a messages key, not
 * document text.
 */
export function canonicalLegalText(doc: LegalDocument): string {
  const parts = [doc.lastUpdated].concat(
    doc.sections.map((section) => section.heading + "\n" + section.body)
  );
  return parts.join("\n\n").normalize("NFC");
}
