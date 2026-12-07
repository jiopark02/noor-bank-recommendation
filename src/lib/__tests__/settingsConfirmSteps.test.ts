import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./sourceProbe";

/**
 * The confirmation steps in front of the account actions on the settings
 * screen and the household screen. A source probe of comment-free text with
 * whitespace folded; the screens cannot run here (no DOM), so what a person
 * sees is checked on a deployment. Order checks compare text position only.
 *
 * Mutations and the test each one turns red:
 *   the delete row calling handleDeleteAccount itself                      -> T1a
 *   the DELETE check removed from the handler, or from the button, or the
 *     return inside that check removed                                     -> T1b
 *   the email-code step's early return removed from the delete handler,
 *     or the return removed from any guard that stops before the request   -> T1c
 *   the export row calling handleExportData itself                         -> T2a
 *   the code step's early return removed from the export handler, the
 *     return removed from any guard that stops before the request, or a
 *     DELETE field added to the export dialog                              -> T2b
 *   the row for other devices calling handleSignOutOthers itself           -> T3a
 *   the Leave button calling handleLeave without the inline confirmation  -> T3b
 *   a second element wired to handleLogout, the Log Out row reaching the
 *     handler through anything but its own onClick (a dialog in between),
 *     a statement before the handler's sign-out call, or a browser
 *     confirm, alert or prompt dialog anywhere on the screen              -> T3c
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function flat(source: string): string {
  return stripComments(source).replace(/\s+/g, " ");
}

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(`could not bound the region between \`${from}\` and \`${to}\`; re-point these anchors.`);
  }
  return source.slice(start, end);
}

/**
 * The text between `opener`, which ends with an opening brace, and the brace
 * that closes it, trimmed. Braces are matched by depth only, so the block must
 * hold no brace inside a string.
 */
function blockBody(source: string, opener: string): string {
  const start = source.indexOf(opener);
  if (start < 0 || !opener.endsWith("{")) {
    throw new Error(`could not find the block opened by \`${opener}\`; re-point this anchor.`);
  }
  let depth = 1;
  for (let i = start + opener.length; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") depth -= 1;
    if (depth === 0) return source.slice(start + opener.length, i).trim();
  }
  throw new Error(`the block opened by \`${opener}\` never closes.`);
}

/** A guard stops the handler: its block is there once and ends with a bare return. */
function expectStops(handler: string, opener: string): void {
  expect(count(handler, opener)).toBe(1);
  expect(blockBody(handler, opener)).toMatch(/(?:^|[;}] )return;$/);
}

const SETTINGS = flat(read("../../app/settings/page.tsx"));
const HOUSEHOLD = flat(read("../../app/settings/household/page.tsx"));

const DELETE_HANDLER = slice(SETTINGS, "const handleDeleteAccount = async () => {", "const handleExportData = async");
const EXPORT_HANDLER = slice(SETTINGS, "const handleExportData = async () => {", "const handleLogout = async");
const LOGOUT_HANDLER = slice(SETTINGS, "const handleLogout = async () => {", "const handleSignOutOthers = async");

function modal(kind: string): string {
  return slice(SETTINGS, `{activeModal === '${kind}' && ( <Modal onClose={closeModal}>`, "</Modal>");
}

describe("account deletion asks three times", () => {
  it("T1a deletion starts only from its dialog, and only the handler sends the request", () => {
    expect(count(SETTINGS, "setActiveModal('delete')")).toBe(1);
    expect(count(SETTINGS, "onClick={handleDeleteAccount}")).toBe(1);
    expect(modal("delete")).toContain("onClick={handleDeleteAccount}");
    expect(count(SETTINGS, "fetch('/api/account/delete'")).toBe(1);
    expect(DELETE_HANDLER).toContain("fetch('/api/account/delete'");
  });

  it("T1b the word DELETE is checked first in the handler and gates the button", () => {
    const GUARD = "if (deleteConfirmText !== 'DELETE') {";
    expect(DELETE_HANDLER.startsWith(`const handleDeleteAccount = async () => { ${GUARD}`)).toBe(true);
    expect(DELETE_HANDLER.indexOf(GUARD)).toBeLessThan(DELETE_HANDLER.indexOf("advanceReauth('delete_account')"));
    const dialog = modal("delete");
    expect(dialog).toContain("disabled={isLoading || deleteConfirmText !== 'DELETE'}");
    expect(dialog).toContain("value={deleteConfirmText} onChange={setDeleteConfirmText}");
    expectStops(DELETE_HANDLER, GUARD);
  });

  it("T1c the email-code step comes before the request, and the dialog shows the code field", () => {
    const step = DELETE_HANDLER.indexOf("await advanceReauth('delete_account')");
    const stop = DELETE_HANDLER.indexOf("if (!ready.proceed) {");
    const request = DELETE_HANDLER.indexOf("fetch('/api/account/delete'");
    expect(step).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(step);
    expect(request).toBeGreaterThan(stop);
    expectStops(DELETE_HANDLER, "if (!ready.proceed) {");
    const noToken = DELETE_HANDLER.indexOf("if (!rawAuth.Authorization) {");
    expect(noToken).toBeGreaterThan(stop);
    expect(noToken).toBeLessThan(request);
    expectStops(DELETE_HANDLER, "if (!rawAuth.Authorization) {");
    const dialog = modal("delete");
    expect(dialog).toContain("{showsCodeEntry(reauthStage) && (");
    expect(dialog).toContain("value={reauthCode} onChange={setReauthCode}");
  });
});

describe("data export asks twice", () => {
  it("T2a export starts only from its dialog, and only the handler sends the request", () => {
    expect(count(SETTINGS, "setActiveModal('export')")).toBe(1);
    expect(count(SETTINGS, "onClick={handleExportData}")).toBe(1);
    expect(modal("export")).toContain("onClick={handleExportData}");
    expect(count(SETTINGS, "fetch('/api/account/export'")).toBe(1);
    expect(EXPORT_HANDLER).toContain("fetch('/api/account/export'");
  });

  it("T2b the email-code step comes before the request; the dialog has the code field and no DELETE field", () => {
    const step = EXPORT_HANDLER.indexOf("await advanceReauth('export_data')");
    const stop = EXPORT_HANDLER.indexOf("if (!ready.proceed) {");
    const request = EXPORT_HANDLER.indexOf("fetch('/api/account/export'");
    expect(step).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(step);
    expect(request).toBeGreaterThan(stop);
    expectStops(EXPORT_HANDLER, "if (!ready.proceed) {");
    const noToken = EXPORT_HANDLER.indexOf("if (!rawAuth.Authorization) {");
    expect(noToken).toBeGreaterThan(stop);
    expect(noToken).toBeLessThan(request);
    expectStops(EXPORT_HANDLER, "if (!rawAuth.Authorization) {");
    const dialog = modal("export");
    expect(dialog).toContain("{showsCodeEntry(reauthStage) && (");
    expect(dialog).toContain("value={reauthCode} onChange={setReauthCode}");
    expect(dialog).not.toContain("deleteConfirmText");
  });
});

describe("the other account actions", () => {
  it("T3a signing out other devices goes through one dialog", () => {
    expect(count(SETTINGS, "setActiveModal('signOutOthers')")).toBe(1);
    expect(count(SETTINGS, "onClick={handleSignOutOthers}")).toBe(1);
    expect(modal("signOutOthers")).toContain("onClick={handleSignOutOthers}");
  });

  it("T3b leaving the household goes through one inline confirmation", () => {
    expect(count(HOUSEHOLD, "setConfirmLeave(true)")).toBe(1);
    expect(count(HOUSEHOLD, "onClick={handleLeave}")).toBe(1);
    const ask = HOUSEHOLD.indexOf("{!confirmLeave ? (");
    expect(ask).toBeGreaterThan(-1);
    const otherwise = HOUSEHOLD.indexOf(") : (", ask);
    expect(otherwise).toBeGreaterThan(ask);
    expect(HOUSEHOLD.indexOf("setConfirmLeave(true)")).toBeGreaterThan(ask);
    expect(HOUSEHOLD.indexOf("setConfirmLeave(true)")).toBeLessThan(otherwise);
    expect(HOUSEHOLD.indexOf("onClick={handleLeave}")).toBeGreaterThan(otherwise);
  });

  it("T3c logging out has no confirmation and one element wired to it", () => {
    expect(count(SETTINGS, "onClick={handleLogout}")).toBe(1);
    expect(count(SETTINGS, 'label="Log Out" onClick={handleLogout} />')).toBe(1);
    expect(LOGOUT_HANDLER).not.toContain("setActiveModal");
    expect(
      LOGOUT_HANDLER.startsWith("const handleLogout = async () => { const client = supabase; await withOwnSignOut(async () => { await runSignOut('local', {")
    ).toBe(true);
    expect(SETTINGS).not.toMatch(/\b(?:confirm|alert|prompt)\s*\(/);
  });
});
