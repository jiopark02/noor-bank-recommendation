import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { authRefusalResponse } from "../requestAuthRefusal";
import type { SessionReadResult } from "../supabase-browser";
import type { HouseholdHttp } from "../householdClient";
import { stripComments } from "./sourceProbe";
import { US_STATES } from "../residence";
import {
  NOT_SET_VALUE,
  RESIDENCE_NOT_WRITTEN_503_CODES,
  RESIDENCE_PATH,
  RESIDENCE_UI,
  afterResidenceReload,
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
 *       unknown, 401 or 409 read as the general refusal, a request that never
 *       went out read as unknown, or a request sent without a session
 *   C2  a failed or odd read answered as "nothing stored"
 *   C3  the field or the page writing browser storage, sending a key other
 *       than `state`, or drawing a choice before the stored value is read
 *   C4  a stored code that is not in the list shown as "Not set", dropped
 *       from the options, or replaced by another value, or a save offered
 *       when the choice is the stored value
 *   C5  a 503 read as not saved by its status alone, a 503 code other than the
 *       two the route gives before any write read as not saved, a 500 with
 *       one of those codes read as not saved, an unknown outcome not read
 *       again, a known one read again, or 401 or 409 given the general words
 *   C6  the codes taken as "nothing written" drifting from what
 *       authRefusalResponse answers with 503
 *   C7  a browser module of the field importing depositAccounts.ts or another
 *       server module by value, directly or through another module
 *   C8  the label's htmlFor drawn while the select it names is not
 *   C9  a session that has ended read as not saved, or one that could not be
 *       confirmed read as signed out, or either sending the request
 *   C10 a re-read after an unknown save called saved when it failed or found
 *       another value, or kept as not confirmed when it found the value sent
 *   C11 the field deciding the sentence after the re-read itself, or from
 *       anything but the value it sent and what the re-read answered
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
  it("reads the outcome from the status (and, for a 503, its code), and sends only { state }", async () => {
    const cases: Array<[{ status: number; json: unknown } | null, string]> = [
      [{ status: 200, json: { ok: true } }, "saved"],
      [{ status: 204, json: {} }, "saved"],
      [{ status: 400, json: { code: "RESIDENCE_INVALID_REQUEST" } }, "refused"],
      [{ status: 401, json: {} }, "signed_out"],
      [{ status: 409, json: {} }, "no_profile"],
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

  it("is unknown after a timeout; not saved, with nothing sent, when the session cannot be read", async () => {
    const hung = fakeHttp("hang");
    expect(await saveResidence(async () => SESSION, hung.http, "CA", 5)).toBe("unknown");
    const unreadable = fakeHttp({ status: 200, json: {} });
    expect(
      await saveResidence(async () => {
        throw new Error("x");
      }, unreadable.http, "CA")
    ).toBe("not_saved");
    expect(unreadable.sent).toEqual([]);
    const none = fakeHttp({ status: 200, json: {} });
    expect(await saveResidence(async () => NONE, none.http, "CA")).toBe("signed_out");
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

describe("what a save's answer says was written (C5)", () => {
  it("a 503 is not saved only with a code the route gives before any write", async () => {
    const cases: Array<[{ status: number; json: unknown }, string]> = [
      [{ status: 503, json: { code: "ADMIN_UNCONFIGURED" } }, "not_saved"],
      [{ status: 503, json: { code: "AUTH_UNAVAILABLE" } }, "not_saved"],
      [{ status: 503, json: { code: "RESIDENCE_UNAVAILABLE" } }, "unknown"],
      [{ status: 503, json: { code: "admin_unconfigured" } }, "unknown"],
      [{ status: 503, json: { code: ["ADMIN_UNCONFIGURED"] } }, "unknown"],
      [{ status: 503, json: [] }, "unknown"],
      [{ status: 500, json: { code: "ADMIN_UNCONFIGURED" } }, "unknown"],
      [{ status: 502, json: { code: "AUTH_UNAVAILABLE" } }, "unknown"],
      [{ status: 500, json: { code: "SERVER_ERROR" } }, "unknown"],
    ];
    for (const [answer, expected] of cases) {
      const { http, sent } = fakeHttp(answer);
      expect(await saveResidence(async () => SESSION, http, "CA"), JSON.stringify(answer)).toBe(expected);
      expect(sent).toHaveLength(1);
    }
  });

  it("an http that throws may have sent the request, so it is unknown", async () => {
    const http: HouseholdHttp = () => Promise.reject(new Error("x"));
    expect(await saveResidence(async () => SESSION, http, "CA")).toBe("unknown");
  });

  it("each outcome has its own words, and only unknown reads the stored value again", () => {
    expect(afterResidenceSave("signed_out")).toEqual({ reload: false, notice: RESIDENCE_UI.signedOut });
    expect(afterResidenceSave("no_profile")).toEqual({ reload: false, notice: RESIDENCE_UI.noProfile });
    expect(afterResidenceSave("not_saved")).toEqual({ reload: false, notice: RESIDENCE_UI.notSaved });
    const words = [
      RESIDENCE_UI.saved,
      RESIDENCE_UI.signedOut,
      RESIDENCE_UI.noProfile,
      RESIDENCE_UI.refused,
      RESIDENCE_UI.notSaved,
      RESIDENCE_UI.unconfirmed,
    ];
    expect(new Set(words).size).toBe(words.length);
    expect(RESIDENCE_UI.signedOut).toMatch(/sign in again/i);
    expect(RESIDENCE_UI.noProfile).toMatch(/sign out and sign in again/i);
  });
});

describe("the codes taken as nothing written (C6)", () => {
  it("are exactly the codes authRefusalResponse answers with 503", async () => {
    const codes = new Set<string>();
    for (const cause of ["supabase_unconfigured", "client_unavailable", "auth_unreachable"] as const) {
      const res = authRefusalResponse("account-residence", cause);
      expect(res.status, cause).toBe(503);
      codes.add(((await res.json()) as { code: string }).code);
    }
    expect(Array.from(codes).sort()).toEqual(RESIDENCE_NOT_WRITTEN_503_CODES.slice().sort());
  });
});

// ---- C7: the field's browser modules and what they import ----------------------

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** src-relative path of a module an import names, or null for a package. */
function resolveImport(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.indexOf("@/") === 0) base = path.join(SRC_DIR, spec.slice(2));
  else if (spec.indexOf(".") === 0) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`could not resolve ${spec} from ${fromFile}`);
}

/** Every import or re-export that can bring in a value; `import type` and `export type` bring none. */
function valueImports(file: string): string[] {
  const source = stripComments(readFileSync(file, "utf8"));
  const found: string[] = [];
  const pattern = /\b(import|export)\s+(type\s+)?([^;'"]*?\bfrom\s+)?["']([^"']+)["']/g;
  let m = pattern.exec(source);
  while (m !== null) {
    if (m[2] === undefined) found.push(m[4]);
    m = pattern.exec(source);
  }
  return found;
}

/** Every src module and every package reached by value from `start`. */
function valueClosure(start: string): { files: string[]; packages: string[] } {
  const files: string[] = [];
  const packages: string[] = [];
  const queue = [path.join(SRC_DIR, start)];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const rel = path.relative(SRC_DIR, file).split(path.sep).join("/");
    if (files.indexOf(rel) >= 0) continue;
    files.push(rel);
    for (const spec of valueImports(file)) {
      const target = resolveImport(file, spec);
      if (target === null) {
        if (packages.indexOf(spec) < 0) packages.push(spec);
      } else {
        queue.push(target);
      }
    }
  }
  return { files, packages };
}

const SERVER_MODULES = [
  "lib/depositAccounts.ts",
  "lib/depositAccountsStore.ts",
  "lib/residenceStore.ts",
  "lib/supabase.ts",
  "lib/plaid.ts",
  "lib/plaidEngineAdapter.ts",
  "lib/requestAuthRefusal.ts",
  "lib/apiAuth.ts",
];
const SERVER_PACKAGES = ["next/server", "@sungwon0162/cf-engine"];

describe("the field's browser modules (C7)", () => {
  it.each(["lib/residenceClient.ts", "app/settings/ResidenceStateField.tsx"])(
    "%s reaches no server module by value",
    (start) => {
      const { files, packages } = valueClosure(start);
      expect(files).toContain("lib/residence.ts");
      for (const server of SERVER_MODULES) expect(files, server).not.toContain(server);
      for (const pkg of SERVER_PACKAGES) expect(packages, pkg).not.toContain(pkg);
    }
  );

  it("the walk does find a server module where one is imported", () => {
    const { files, packages } = valueClosure("app/api/finance/deposit-accounts/route.ts");
    expect(files).toContain("lib/depositAccounts.ts");
    expect(files).toContain("lib/residence.ts");
    expect(packages).toContain("next/server");
    // A type-only import brings in nothing.
    expect(valueImports(path.join(SRC_DIR, "lib/householdClient.ts"))).not.toContain("./supabase-browser");
  });
});

describe("the field's label (C8)", () => {
  const FIELD = read("../../app/settings/ResidenceStateField.tsx");

  it("names the select only in the view that draws it", () => {
    expect(FIELD.split('htmlFor="residence-state"').length - 1).toBe(1);
    expect(FIELD.split('id="residence-state"').length - 1).toBe(1);
    const ready = FIELD.indexOf('{view === "ready" ? (');
    const label = FIELD.indexOf('htmlFor="residence-state"');
    const otherwise = FIELD.indexOf(") : (", ready);
    expect(ready).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(ready);
    expect(label).toBeLessThan(otherwise);
    // The select itself is drawn only in the ready view.
    const select = FIELD.indexOf('id="residence-state"');
    expect(select).toBeGreaterThan(FIELD.indexOf('{view === "ready" && ('));
    // Loading and failed views show the same words as plain text.
    expect(FIELD.slice(otherwise, otherwise + 120)).toContain("{RESIDENCE_UI.label}");
  });
});

describe("a session that ended and one that could not be confirmed (C9)", () => {
  it("an ended session is signed out and an unconfirmed one is not saved; neither sends", async () => {
    const cases: Array<[SessionReadResult, string]> = [
      [NONE, "signed_out"],
      [{ status: "unavailable" } as unknown as SessionReadResult, "not_saved"],
      [{ status: "session", session: { access_token: "" } } as unknown as SessionReadResult, "not_saved"],
      [{ status: "session", session: {} } as unknown as SessionReadResult, "not_saved"],
    ];
    for (const [session, expected] of cases) {
      const { http, sent } = fakeHttp({ status: 200, json: {} });
      expect(await saveResidence(async () => session, http, "CA"), JSON.stringify(session)).toBe(expected);
      expect(sent).toEqual([]);
    }
  });
});

describe("the sentence after a re-read that follows an unknown save (C10)", () => {
  it("is saved only when the re-read answered with exactly the value sent", () => {
    const saved = { confirmed: true, notice: RESIDENCE_UI.saved };
    const unconfirmed = { confirmed: false, notice: RESIDENCE_UI.unconfirmed };
    expect(afterResidenceReload("CA", { kind: "ready", state: "CA" })).toEqual(saved);
    expect(afterResidenceReload(null, { kind: "ready", state: null })).toEqual(saved);
    expect(afterResidenceReload("CA", { kind: "ready", state: "NY" })).toEqual(unconfirmed);
    expect(afterResidenceReload("CA", { kind: "ready", state: null })).toEqual(unconfirmed);
    expect(afterResidenceReload(null, { kind: "ready", state: "CA" })).toEqual(unconfirmed);
    expect(afterResidenceReload("CA", { kind: "unavailable" })).toEqual(unconfirmed);
    expect(afterResidenceReload(null, { kind: "unavailable" })).toEqual(unconfirmed);
  });
});

describe("the field applies the re-read's sentence (C11)", () => {
  const FIELD = read("../../app/settings/ResidenceStateField.tsx");

  it("re-reads only after an unknown save, and decides from the value sent and the re-read", () => {
    expect(FIELD).toContain("if (!next.reload) return;");
    expect(FIELD).toContain("const sent = request.state;");
    expect(FIELD).toContain("const reread = await reload();");
    expect(FIELD).toContain("if (reread === null) return;");
    expect(FIELD).toContain("const after = afterResidenceReload(sent, reread);");
    expect(FIELD).toContain("setNotice({ text: after.notice, failed: !after.confirmed });");
    const decide = FIELD.indexOf("afterResidenceReload(sent, reread)");
    expect(FIELD.indexOf("const reread = await reload();")).toBeLessThan(decide);
    expect(FIELD.split("afterResidenceReload(").length - 1).toBe(1);
  });
});
