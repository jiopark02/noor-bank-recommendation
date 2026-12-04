import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { SessionReadResult } from "../supabase-browser";
import {
  HOUSEHOLD_CARD_FETCH_TIMEOUT_MS,
  householdCardView,
  householdRowView,
  loadHouseholdCard,
  memberLineParts,
  type HouseholdHttp,
  type HouseholdOutcome,
} from "../householdClient";
import { BANK_SCREEN_FETCH_TIMEOUT_MS } from "../screenFetchTimeout";

/**
 * The dashboard's household card. Its decisions (householdCardView,
 * loadHouseholdCard) are executed; the card and the dashboard page cannot
 * run here (no DOM) and are probed by source. Whether the card's load really
 * leaves the money figures' timing alone is seen on a deployment, not here.
 *
 * Mutations and the test each one turns red:
 *   a two-person household offered the invite link, or a one-person one not  -> T-D1
 *   a failed, ended, unreachable or malformed answer drawn as a household     -> T-D1
 *   a non-2xx answer whose body has a household's shape drawn as a household  -> T-D1
 *   the Manager label lost from the owner's line                              -> T-D1
 *   the card's load awaited in, or called from, the page's mount effect or
 *     the money load; the card given props, or placed inside a money branch   -> T-D2
 *   the card fetching on its own, writing browser storage, or signing out    -> T-D2
 *   the card not loading through loadHouseholdCard                           -> T-D2
 *   the card's time limit removed, or the request not aborted at the limit   -> T-D3
 *   SharePrompt mounted in the card without framed={false}, its frame
 *     classes on any other screen changed, its unframed root given a border,
 *     padding, margin, radius or background, or framed used for anything
 *     but the root's class                                                    -> T-D4
 *   the frame's [&>div:empty]:hidden dropped, a wrapper given anything but
 *     its one component (so it is never empty), SharePrompt or SharedAccounts
 *     drawing an element instead of null when it has nothing, or Tailwind
 *     below the version that builds the arbitrary variant, or the dashboard
 *     left out of its content paths                                          -> T-D5
 */

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function slice(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) {
    throw new Error(`could not bound the region between \`${from}\` and \`${to}\`; re-point these anchors.`);
  }
  return source.slice(start, end);
}

const SESSION: SessionReadResult = {
  status: "session",
  session: { access_token: "sentinel-access-token" } as Session,
};

function answer(status: number, body: Record<string, unknown>): HouseholdOutcome {
  return { kind: "answer", status, body };
}

function view(members: unknown[], invite: unknown = null, role = "owner") {
  return answer(200, { household: { role, members, invite, maxMembers: 2 } });
}

const SELF_OWNER = { self: true, role: "owner", firstName: "Sam" };
const OTHER_MEMBER = { self: false, role: "member", firstName: "Alex" };
const INVITE = { email: "invitee@example.test", expiresAt: "2026-11-21T00:00:00.000Z" };

describe("dashboard household card: what it shows", () => {
  it("T-D1 one person gets the invite link; two do not; the Manager's invite is shown", () => {
    const alone = householdCardView(view([SELF_OWNER], INVITE));
    expect(alone.kind).toBe("ready");
    if (alone.kind !== "ready") return;
    expect(alone.showInviteLink).toBe(true);
    expect(alone.invite).toEqual(INVITE);
    expect(memberLineParts(alone.members[0])).toEqual({ name: "You", role: "Manager" });

    const two = householdCardView(view([SELF_OWNER, OTHER_MEMBER]));
    expect(two.kind).toBe("ready");
    if (two.kind !== "ready") return;
    expect(two.showInviteLink).toBe(false);
    expect(two.invite).toBeNull();
    expect(two.members.map(memberLineParts)).toEqual([
      { name: "You", role: "Manager" },
      { name: "Alex", role: "Member" },
    ]);

    const asMember = householdCardView(
      view([{ self: false, role: "owner", firstName: "Alex" }, { self: true, role: "member", firstName: "Sam" }], null, "member")
    );
    expect(asMember.kind).toBe("ready");
    if (asMember.kind !== "ready") return;
    expect(asMember.members.map(memberLineParts)).toEqual([
      { name: "Alex", role: "Manager" },
      { name: "You", role: "Member" },
    ]);
  });

  it.each<[string, HouseholdOutcome]>([
    ["a network failure", { kind: "network" }],
    ["an ended session", { kind: "session", reason: "ended" }],
    ["an unconfirmed session", { kind: "session", reason: "unconfirmed" }],
    ["a 401", answer(401, { error: "Unauthorized" })],
    ["a 500", answer(500, { code: "SERVER_ERROR" })],
    ["a 503", answer(503, { code: "AUTH_UNAVAILABLE" })],
    ["a 200 with no household", answer(200, {})],
    ["a 200 with a bad role", answer(200, { household: { role: "admin", members: [SELF_OWNER] } })],
    ["a 200 with no members", view([])],
  ])("T-D1 %s is unavailable, never a household", (_label, outcome) => {
    expect(householdCardView(outcome)).toEqual({ kind: "unavailable" });
  });

  // The same body a 200 carries for a one-person household. The 200 control
  // below proves the body alone would be drawn, so only the status can be
  // what keeps these unavailable.
  const HOUSEHOLD_BODY = { household: { role: "owner", members: [SELF_OWNER], invite: INVITE, maxMembers: 2 } };

  it("T-D1 the household-shaped body used below is drawn when it comes with a 200", () => {
    expect(householdCardView(answer(200, HOUSEHOLD_BODY)).kind).toBe("ready");
  });

  it.each<[string, number]>([
    ["a 300", 300],
    ["a 401", 401],
    ["a 500", 500],
    ["a 503", 503],
  ])("T-D1 %s carrying a household-shaped body is unavailable, never a household", (_label, status) => {
    expect(householdCardView(answer(status, HOUSEHOLD_BODY))).toEqual({ kind: "unavailable" });
  });

  it("T-D1 a 500 carrying a household-shaped body is unavailable through the card's load too", async () => {
    const http: HouseholdHttp = async () => ({ status: 500, json: HOUSEHOLD_BODY });
    expect(await loadHouseholdCard(async () => SESSION, http)).toEqual({ kind: "unavailable" });
  });
});

/*
 * T9. The household row says who is in the household and links to the
 * household screen; the actions there and their requests are unchanged.
 *
 * Mutations that turn this block red:
 *   - the row's link going anywhere but the household screen
 *   - a pending invite shown without its address, or the invite button kept
 *     while one is pending
 *   - the card loading anything but through loadHouseholdCard, or SharePrompt
 *     and SharedAccounts mounted for a one-person household
 *   - a middle dot, a pill or the old card frame back on the row
 */
describe("T9: the household row", () => {
  it("alone: add your partner, with Invite; with an open invite, the invite and Manage", () => {
    const alone = householdRowView(householdCardView(view([SELF_OWNER])));
    expect(alone).toEqual({
      kind: "alone",
      line: "Add your partner",
      link: { href: "/settings/household", label: "Invite" },
      pending: null,
    });
    const pending = householdRowView(householdCardView(view([SELF_OWNER], INVITE)));
    expect(pending).toEqual({
      kind: "alone",
      line: "Add your partner",
      link: { href: "/settings/household", label: "Manage" },
      pending: { line: "Invite pending for invitee@example.test", expiresAt: INVITE.expiresAt },
    });
  });

  it("two people: the other member by first name, with Manage", () => {
    expect(householdRowView(householdCardView(view([SELF_OWNER, OTHER_MEMBER])))).toEqual({
      kind: "pair",
      line: "You and Alex",
      link: { href: "/settings/household", label: "Manage" },
    });
    const unnamed = householdRowView(householdCardView(view([SELF_OWNER, { ...OTHER_MEMBER, firstName: null }])));
    expect(unnamed.kind === "pair" && unnamed.line).toBe("You and your partner");
  });

  it("loading and unavailable say so, and nothing the row says has a middle dot or an amount", () => {
    expect(householdRowView({ kind: "loading" })).toEqual({ kind: "loading", line: "Loading your household…" });
    expect(householdRowView({ kind: "unavailable" })).toEqual({
      kind: "unavailable",
      line: "We couldn't load your household right now.",
    });
    for (const v of [view([SELF_OWNER]), view([SELF_OWNER], INVITE), view([SELF_OWNER, OTHER_MEMBER])]) {
      expect(JSON.stringify(householdRowView(householdCardView(v)))).not.toMatch(/·|\$/);
    }
  });

  it("the card keeps its load and its two parts, and draws no pill or middle dot", () => {
    const CARD = code(read("../../app/dashboard/HouseholdCard.tsx"));
    expect(CARD.split("loadHouseholdCard(").length - 1).toBe(1);
    expect(CARD.split("<SharePrompt refreshKey={0} framed={false} />").length - 1).toBe(1);
    expect(CARD.split("<SharedAccounts />").length - 1).toBe(1);
    expect(CARD.match(/\{!view\.showInviteLink && \(/g) ?? []).toHaveLength(2);
    expect(CARD).toContain("const row = householdRowView(view);");
    expect(CARD).not.toMatch(/noor-card|rounded-full|·|text-gray-|text-black|font-semibold/);
    expect(CARD).not.toMatch(/onClick|<button\b|<form\b/);
  });
});

describe("dashboard household card: separate from the page", () => {
  const PAGE = code(read("../../app/dashboard/page.tsx"));
  const CARD = code(read("../../app/dashboard/HouseholdCard.tsx"));

  it("T-D2 the page renders the card once, with no props, outside every money branch, and its loads never touch the household", () => {
    expect(PAGE.split("<HouseholdCard").length - 1).toBe(1);
    expect(PAGE).toContain("<HouseholdCard />");
    expect(PAGE).toContain('import HouseholdCard from "./HouseholdCard";');

    // The mount effect, the money load and the effect that starts it.
    const loads = slice(PAGE, "useEffect(() => {", "const view = decideBankView(");
    expect(loads.toLowerCase()).not.toContain("household");

    // The last child of the section, after the money blocks and the frames
    // drawn in every state have closed, so no money state decides whether it
    // is drawn.
    expect(PAGE).toMatch(/<\/div>\s*<HouseholdCard \/>\s*<\/section>/);
    const cardAt = PAGE.indexOf("<HouseholdCard />");
    const lastMoneyBlock = PAGE.lastIndexOf("{money.kind", cardAt);
    expect(lastMoneyBlock).toBeGreaterThan(-1);
    const between = PAGE.slice(lastMoneyBlock, cardAt);
    expect(between.split("(").length).toBe(between.split(")").length);
  });

  it("T-D2 the card loads through loadHouseholdCard only, with no props, no storage and no sign-out", () => {
    expect(CARD).toMatch(/^"use client";/);
    expect(CARD).toContain("export default function HouseholdCard() {");
    expect(CARD.split("loadHouseholdCard(").length - 1).toBe(1);
    const flatCard = CARD.replace(/\s+/g, " ");
    expect(flatCard).toContain(
      'void loadHouseholdCard( () => readSession(undefined, "dashboard-mount"), browserHouseholdHttp ).then((next) => { if (!cancelled) setView(next); });'
    );
    expect(CARD).not.toMatch(/\bfetch\(/);
    expect(CARD).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
    expect(CARD).not.toMatch(/router|clearLocalAuthState|signOut|runSignOut|\/login/);
    expect(CARD).not.toMatch(/getSupabaseBearerHeaders|getSessionSafe/);
    expect(CARD).not.toMatch(/formatCents|Cents|\$\{?amount/i);
  });
});

describe("dashboard household card: the share prompt inside the frame", () => {
  const CARD = code(read("../../app/dashboard/HouseholdCard.tsx"));
  const PROMPT = code(read("../../app/settings/household/SharePrompt.tsx"));
  const constant = (name: string) => {
    const m = new RegExp(`const ${name} = "([^"]*)";`).exec(PROMPT);
    if (!m) throw new Error(`SharePrompt.tsx: could not read ${name}`);
    return m[1];
  };

  it("T-D4 the card mounts the prompt with framed={false}; every other screen keeps the prompt's own frame", () => {
    expect(CARD.split("<SharePrompt ").length - 1).toBe(1);
    expect(CARD).toContain("<SharePrompt refreshKey={0} framed={false} />");
    // The frame other screens get is the one the prompt had before.
    expect(constant("PROMPT_FRAMED")).toBe("w-full mb-4 font-ui rounded-ui-lg border border-ui-line p-4");
    expect(PROMPT.replace(/\s+/g, " ")).toContain("framed = true, }");
    // No other screen passes framed, so each gets the default.
    for (const path of ["../../app/money/page.tsx", "../../app/settings/household/accept/page.tsx"]) {
      const source = code(read(path));
      expect(source.split("<SharePrompt ").length - 1, path).toBe(1);
      expect(source, path).not.toMatch(/<SharePrompt [^>]*framed/);
    }
  });

  it("T-D4 unframed, the root has no border, padding, margin, radius or background, and framed decides nothing else", () => {
    const unframed = constant("PROMPT_UNFRAMED").split(/\s+/);
    for (const c of unframed) expect(c).not.toMatch(/^(?:border|p[xytrbl]?-|m[xytrbl]?-|rounded|bg-)/);
    expect(unframed).toContain("font-ui");
    expect(PROMPT).toContain("<div className={framed ? PROMPT_FRAMED : PROMPT_UNFRAMED}>");
    // framed: the parameter, its type, and the one root class choice.
    expect(PROMPT.match(/\bframed\b/g) ?? []).toHaveLength(3);
  });

  it("T-D5 a part that renders nothing leaves no space: its wrapper is empty and the frame hides it", () => {
    const root = /return \(\s*<div className="([^"]*)">/.exec(CARD);
    expect(root).not.toBeNull();
    expect((root as RegExpExecArray)[1].split(/\s+/)).toContain("[&>div:empty]:hidden");
    // Each wrapper holds its one component and nothing else, so it is empty
    // exactly when the component rendered nothing.
    for (const child of ["<SharePrompt refreshKey={0} framed={false} />", "<SharedAccounts />"]) {
      expect(CARD).toMatch(new RegExp(`<div className="mt-4">\\s*${child.replace(/[{}()[\]/]/g, "\\$&")}\\s*</div>`));
    }
    expect(PROMPT).toContain('if (view.kind === "none" && lines.alone === null) return null;');
    const LIST = code(read("../../app/dashboard/SharedAccounts.tsx"));
    expect(LIST).toContain('if (view.kind === "loading" || view.kind === "nothing") return null;');
  });

  it("T-D5 the Tailwind build makes the arbitrary variant and reads the dashboard", () => {
    const pkg = JSON.parse(read("../../../package.json")) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> };
    const range = pkg.devDependencies?.tailwindcss ?? pkg.dependencies?.tailwindcss ?? "";
    const m = /(\d+)\.(\d+)/.exec(range);
    expect(m).not.toBeNull();
    const [major, minor] = [Number((m as RegExpExecArray)[1]), Number((m as RegExpExecArray)[2])];
    // Arbitrary variants such as [&>div:empty] arrived in Tailwind 3.1.
    expect(major > 3 || (major === 3 && minor >= 1)).toBe(true);
    expect(read("../../../tailwind.config.ts")).toContain("'./src/app/**/*.{js,ts,jsx,tsx,mdx}'");
  });
});

describe("dashboard household card: time limit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("T-D3 an answer that never comes ends as unavailable at the limit, with the request aborted", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const http: HouseholdHttp = (_path, init) => {
      seen = init.signal;
      return new Promise(() => {});
    };
    let result: unknown = "pending";
    void loadHouseholdCard(async () => SESSION, http).then((v) => {
      result = v;
    });
    await vi.advanceTimersByTimeAsync(HOUSEHOLD_CARD_FETCH_TIMEOUT_MS - 1);
    expect(result).toBe("pending");
    expect(seen?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ kind: "unavailable" });
    expect(seen?.aborted).toBe(true);
  });

  it("T-D3 a session read that never answers also ends at the limit, and sends nothing", async () => {
    vi.useFakeTimers();
    const http = vi.fn<HouseholdHttp>(async () => ({ status: 200, json: {} }));
    let result: unknown = "pending";
    void loadHouseholdCard(() => new Promise<SessionReadResult>(() => {}), http).then((v) => {
      result = v;
    });
    await vi.advanceTimersByTimeAsync(HOUSEHOLD_CARD_FETCH_TIMEOUT_MS);
    expect(result).toEqual({ kind: "unavailable" });
    expect(http).not.toHaveBeenCalled();
  });

  it("T-D3 an answer in time is used, and the limit is shorter than the bank screens'", async () => {
    const http: HouseholdHttp = async (path, init) => {
      expect(path).toBe("/api/household");
      expect(init.method).toBe("GET");
      expect(init.accessToken).toBe("sentinel-access-token");
      return { status: 200, json: { household: { role: "owner", members: [SELF_OWNER], invite: null, maxMembers: 2 } } };
    };
    const result = await loadHouseholdCard(async () => SESSION, http);
    expect(result.kind).toBe("ready");
    expect(HOUSEHOLD_CARD_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(HOUSEHOLD_CARD_FETCH_TIMEOUT_MS).toBeLessThan(BANK_SCREEN_FETCH_TIMEOUT_MS);
  });
});
