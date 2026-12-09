import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SessionReadResult } from "../supabase-browser";
import type { HouseholdHttp } from "../householdClient";
import { stripComments } from "./sourceProbe";
import { US_STATES } from "../residence";
import {
  NOT_SET_VALUE,
  RESIDENCE_PATH,
  RESIDENCE_UI,
  afterResidenceSave,
  loadResidence,
  residenceOptions,
  residenceToSend,
  saveResidence,
  selectValueFor,
} from "../residenceClient";

/**
 * The residence state field's decisions, executed with a fake session read
 * and a fake network; C3 is a source probe of the field and the page.
 *
 * Mutations and the test each one turns red:
 *   C1  a 5xx, a timeout or no answer read as refused or saved, a 4xx read as
 *       unknown, or a request sent without a session
 *   C2  a failed or odd read answered as "nothing stored"
 *   C3  the field or the page writing browser storage, sending a key other
 *       than `state`, or drawing a choice before the stored value is read
 *   C4  a stored code that is not in the list shown as "Not set", dropped
 *       from the options, or replaced by another value, or a save offered
 *       when the choice is the stored value
 */

const SESSION = {
  status: "session",
  session: { access_token: "tok" },
} as unknown as SessionReadResult;
const NONE = { status: "none" } as unknown as SessionReadResult;

type Sent = { path: string; method: string; accessToken: string; body: unknown };

function fakeHttp(answer: { status: number; json: unknown } | null | "hang"): {
  http: HouseholdHttp;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const http: HouseholdHttp = (path, init) => {
    sent.push({ path, method: init.method, accessToken: init.accessToken, body: init.body });
    if (answer === "hang") {
      return new Promise((resolve) => {
        init.signal?.addEventListener("abort", () => resolve(null));
      });
    }
    return Promise.resolve(answer);
  };
  return { http, sent };
}

describe("saving (C1)", () => {
  it("reads the outcome from the status alone, and sends only { state }", async () => {
    const cases: Array<[{ status: number; json: unknown } | null, string]> = [
      [{ status: 200, json: { ok: true } }, "saved"],
      [{ status: 204, json: {} }, "saved"],
      [{ status: 400, json: { code: "RESIDENCE_INVALID_REQUEST" } }, "refused"],
      [{ status: 401, json: {} }, "refused"],
      [{ status: 409, json: {} }, "refused"],
      [{ status: 413, json: {} }, "refused"],
      [{ status: 500, json: { ok: true } }, "unknown"],
      [{ status: 503, json: {} }, "unknown"],
      [{ status: 302, json: {} }, "unknown"],
      [null, "unknown"],
    ];
    for (const [answer, expected] of cases) {
      const { http, sent } = fakeHttp(answer);
      expect(await saveResidence(async () => SESSION, http, "CA"), JSON.stringify(answer)).toBe(expected);
      expect(sent).toEqual([{ path: RESIDENCE_PATH, method: "PUT", accessToken: "tok", body: { state: "CA" } }]);
    }
    const cleared = fakeHttp({ status: 200, json: {} });
    await saveResidence(async () => SESSION, cleared.http, null);
    expect(cleared.sent[0].body).toEqual({ state: null });
  });

  it("is unknown after a timeout or a throw, and sends nothing without a session", async () => {
    const hung = fakeHttp("hang");
    expect(await saveResidence(async () => SESSION, hung.http, "CA", 5)).toBe("unknown");
    expect(
      await saveResidence(async () => {
        throw new Error("x");
      }, fakeHttp(null).http, "CA")
    ).toBe("unknown");
    const none = fakeHttp({ status: 200, json: {} });
    expect(await saveResidence(async () => NONE, none.http, "CA")).toBe("unknown");
    expect(none.sent).toEqual([]);
  });

  it("an unknown outcome reads the stored value again; a known one does not", () => {
    expect(afterResidenceSave("saved")).toEqual({ reload: false, notice: RESIDENCE_UI.saved });
    expect(afterResidenceSave("refused")).toEqual({ reload: false, notice: RESIDENCE_UI.refused });
    expect(afterResidenceSave("unknown")).toEqual({ reload: true, notice: RESIDENCE_UI.unconfirmed });
  });
});

describe("loading (C2)", () => {
  it("is ready only for a 2xx with state null or of the stored form", async () => {
    const ready: Array<[unknown, string | null]> = [
      [{ state: null }, null],
      [{ state: "CA" }, "CA"],
      [{ state: "PR" }, "PR"],
    ];
    for (const [json, state] of ready) {
      const { http, sent } = fakeHttp({ status: 200, json });
      expect(await loadResidence(async () => SESSION, http)).toEqual({ kind: "ready", state });
      expect(sent).toEqual([{ path: RESIDENCE_PATH, method: "GET", accessToken: "tok", body: undefined }]);
    }
  });

  it("is unavailable, never 'nothing stored', for anything else", async () => {
    const unavailable: Array<{ status: number; json: unknown } | null> = [
      { status: 503, json: { code: "RESIDENCE_UNAVAILABLE" } },
      { status: 500, json: { state: null } },
      { status: 401, json: { state: null } },
      { status: 200, json: {} },
      { status: 200, json: { state: "ca" } },
      { status: 200, json: { state: "California" } },
      { status: 200, json: { state: 6 } },
      { status: 200, json: [] },
      null,
    ];
    for (const answer of unavailable) {
      const { http } = fakeHttp(answer);
      expect(await loadResidence(async () => SESSION, http), JSON.stringify(answer)).toEqual({
        kind: "unavailable",
      });
    }
    expect(await loadResidence(async () => SESSION, fakeHttp("hang").http, 5)).toEqual({ kind: "unavailable" });
    expect(await loadResidence(async () => NONE, fakeHttp({ status: 200, json: { state: null } }).http)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("a stored code the list does not offer (C4)", () => {
  it("is shown as itself and stays chosen, and nothing is sent until the user changes it", () => {
    const options = residenceOptions("PR");
    expect(selectValueFor("PR")).toBe("PR");
    expect(selectValueFor("PR")).not.toBe(NOT_SET_VALUE);
    expect(options[0]).toEqual({ value: NOT_SET_VALUE, label: RESIDENCE_UI.notSet });
    expect(options[1]).toEqual({ value: "PR", label: RESIDENCE_UI.unlisted("PR") });
    expect(options.filter((o) => o.value === "PR")).toHaveLength(1);
    expect(options.map((o) => o.label).filter((l) => l === RESIDENCE_UI.notSet)).toHaveLength(1);
    // The chosen value is one of the options, so the select shows it.
    expect(options.map((o) => o.value)).toContain(selectValueFor("PR"));
    // Unchanged: nothing to send.
    expect(residenceToSend("PR", selectValueFor("PR"))).toEqual({ send: false });
    // Changed by the user: exactly what they chose.
    expect(residenceToSend("PR", "CA")).toEqual({ send: true, state: "CA" });
    expect(residenceToSend("PR", NOT_SET_VALUE)).toEqual({ send: true, state: null });
  });

  it("a listed or empty stored value adds no option, and an unchanged choice sends nothing", () => {
    const listed = residenceOptions("CA");
    expect(listed.map((o) => o.value)).toEqual([NOT_SET_VALUE].concat(US_STATES.map((s) => s.code)));
    expect(residenceOptions(null)).toEqual(listed);
    expect(selectValueFor(null)).toBe(NOT_SET_VALUE);
    expect(residenceToSend("CA", "CA")).toEqual({ send: false });
    expect(residenceToSend(null, NOT_SET_VALUE)).toEqual({ send: false });
    expect(residenceToSend(null, "WY")).toEqual({ send: true, state: "WY" });
    expect(residenceToSend("CA", NOT_SET_VALUE)).toEqual({ send: true, state: null });
    // A value no option carries is never sent.
    expect(residenceToSend("CA", "XX")).toEqual({ send: false });
  });
});

function read(relativePath: string): string {
  return stripComments(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8"))
    .replace(/\s+/g, " ");
}

describe("the field and the page (C3)", () => {
  const FIELD = read("../../app/settings/ResidenceStateField.tsx");
  const PAGE = read("../../app/settings/page.tsx");
  const CLIENT = read("../residenceClient.ts");

  it("write no browser storage", () => {
    for (const [name, source] of [["field", FIELD], ["client", CLIENT]] as const) {
      expect(source, name).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
    }
  });

  it("the field saves through saveResidence with the computed state only, and reads through loadResidence", () => {
    expect(FIELD).toContain("saveResidence(");
    expect(FIELD).toContain("request.state );");
    expect(FIELD).toContain("loadResidence(");
    expect(FIELD).not.toMatch(/\bfetch\(/);
    expect(FIELD).toContain("disabled={saving || !request.send}");
  });

  it("the field draws a choice only once the stored value is read, starting from it", () => {
    expect(FIELD).toContain('{view === "ready" && (');
    expect(FIELD).toContain("setSelected(selectValueFor(result.state));");
    expect(FIELD).toContain("residenceOptions(stored).map(");
  });

  it("the page draws the field once, inside the signed-in screen", () => {
    expect(PAGE.split("<ResidenceStateField />").length - 1).toBe(1);
    const gate = PAGE.indexOf("if (!sessionChecked) {");
    expect(gate).toBeGreaterThan(-1);
    expect(PAGE.indexOf("<ResidenceStateField />")).toBeGreaterThan(gate);
  });
});
