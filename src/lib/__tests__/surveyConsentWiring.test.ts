import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { codeBySourceFile } from "./sourceProbe";

/**
 * Source probe of how /survey records the acceptance of the legal documents.
 * It reads text and renders nothing; the route that records the acceptance
 * is executed in consentRoute.test.ts.
 *
 * Mutations and the test each one turns red:
 *   M22 the survey sent after a failed acceptance (its return removed),
 *       or before the acceptance                                     -> T22
 *   M23 the acceptance written to browser storage again              -> T23
 *   the acceptance step alone shown on anything but a found survey
 *       and a missing acceptance                                     -> SC1
 *   the sign-out button removed or not signing this device out       -> SC2
 *   the acceptance request built from anything but the versions this
 *       build carries, or a 2xx other than 200 taken as recorded      -> SC3
 */

const PAGE = fileURLToPath(new URL("../../app/survey/page.tsx", import.meta.url));

/** Comments blanked (strings kept), whitespace collapsed. */
function flatCode(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1")
    .replace(/\s+/g, " ");
}

const page = flatCode(readFileSync(PAGE, "utf8"));

function region(start: string, end: string): string {
  const from = page.indexOf(start);
  expect(from, `${start} must be present`).not.toBe(-1);
  const to = page.indexOf(end, from + start.length);
  expect(to, `${end} must follow ${start}`).not.toBe(-1);
  return page.slice(from, to);
}

describe("survey page: the acceptance is recorded on the server first", () => {
  it("T22 the full form posts the acceptance before the survey, and stops when it fails", () => {
    const submit = region("const handleSubmit = async () => {", "const handleResendConfirmation = async");
    const consent = submit.indexOf("if (!(await postConsent(surveyHeaders))) return;");
    const survey = submit.indexOf('fetch("/api/survey", {');
    expect(consent).toBeGreaterThan(-1);
    expect(survey).toBeGreaterThan(consent);
    expect(submit.split("postConsent(").length - 1).toBe(1);

    const only = region("const handleConsentOnly = async () => {", "const handleSignOut = async");
    const posted = only.indexOf("if (!(await postConsent(headers))) return;");
    const leave = only.indexOf('window.location.assign("/dashboard");');
    expect(posted).toBeGreaterThan(-1);
    expect(leave).toBeGreaterThan(posted);
    expect(only).not.toContain('fetch("/api/survey"');
  });

  it("T23 no source file writes the acceptance to browser storage", () => {
    const offenders: string[] = [];
    codeBySourceFile().forEach((source, file) => {
      if (file.indexOf("__tests__") !== -1) return;
      if (/noor_terms_accepted|\bacceptTerms\b|\bhasAcceptedTerms\b/.test(source)) offenders.push(file);
      const writes = source.match(/(localStorage|sessionStorage)\.setItem\([^)]*\)/g) || [];
      for (const write of writes) {
        if (/terms|consent|agree/i.test(write)) offenders.push(`${file}: ${write}`);
      }
    });
    expect(offenders).toEqual([]);
    const validation = readFileSync(path.join(path.dirname(PAGE), "../../lib/validation.ts"), "utf8");
    expect(validation).not.toMatch(/TERMS|Terms/);
  });
});

describe("survey page: the acceptance step alone and the way out", () => {
  it("SC1 the step alone is shown only for a found survey and a missing acceptance", () => {
    expect(page).toContain(
      'if (readSurveyLookup(survey) === "found" && consent === "missing") { setConsentOnly(true); }'
    );
    expect(page.split("setConsentOnly(").length - 1).toBe(1);
    expect(page).toContain(
      "readConsent(consentRowsReader(client), sessionUserId, CONSENT_SCREEN_READ_TIMEOUT_MS)"
    );
    expect(page).toContain("if (consentOnly) { await handleConsentOnly(); return; }");
  });

  it("SC2 a signed-in visitor can sign this device out from the screen", () => {
    const signOut = region("const handleSignOut = async () => {", "if (passwordSet) {");
    expect(signOut).toContain('await runSignOut("local", {');
    expect(signOut).toContain('navigate: () => router.push("/login"),');
    expect(page).toContain("onClick={handleSignOut}");
    expect(page).toContain("{CONSENT_PAGE_COPY.SIGN_OUT}");
    expect(page).toContain("{CONSENT_PAGE_COPY.LEAVE_NOTICE}");
  });

  it("SC3 the request names this build's versions, and only a 200 counts as recorded", () => {
    const body = region("function consentRequestBody(): string {", "const CONSENT_SCREEN_READ_TIMEOUT_MS");
    expect(body).toContain(
      "accepted: CONSENT_ITEMS.map((item) => ({ item, version: LEGAL_VERSIONS[item].name, sha256: LEGAL_VERSIONS[item].sha256, })),"
    );
    const post = region("const postConsent = async (", "const handleConsentOnly = async");
    expect(post).toContain('fetch("/api/consent", { method: "POST", headers, body: consentRequestBody(), });');
    expect(post).toContain("if (response.status === 200) return true;");
    expect(post).toContain("setSubmitError(consentFailureMessage(body));");
  });
});
