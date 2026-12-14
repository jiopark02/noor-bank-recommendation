import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source probe of how the choice of safety floor is wired into the dashboard.
 * It reads the files as text; the decisions themselves are executed in
 * safetyFloorClient.test.ts and keepBreakdownFloor.test.ts.
 *
 * Mutations and the test each one turns red:
 *   the picker drawn outside the breakdown, so it shows when the
 *   breakdown is not drawn                                          -> W1
 *   the picker drawn on a line that carries no floor                -> W1
 *   the card deciding the option, the amount or the request itself  -> W2
 *   the picker or its decisions writing browser storage, signing
 *   out or navigating                                               -> W3
 *   the picker formatting an amount, or calling fetch itself        -> W3
 *   the save sent anywhere but the safety floor route               -> W4
 *   the page not reading the figures again after a save             -> W5
 *   a label or sentence of the choice promising safety              -> W6
 *   the read after a save made loud, so the card is taken away      -> W7
 *   the choice enabled again before that read has ended             -> W7
 *   a second save started while one is under way                    -> W7
 *   the page deciding by the mode itself, drawing an answer before
 *   the decision, or raising the screen-wide error on its own       -> W7
 */

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8").replace(
    /\r\n/g,
    "\n"
  );
}

/** The source with block and line comments removed, so words in a comment cannot stand in for code. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const CARD = code(read("app/dashboard/StatusCard.tsx"));
const PICKER = code(read("app/dashboard/SafetyFloorPicker.tsx"));
const CLIENT = code(read("lib/safetyFloorClient.ts"));
const PAGE = code(read("app/dashboard/page.tsx"));

/** The body of a top-level function declaration, from its name to the next top-level declaration. */
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n(?:export default function|export function|function) /);
  return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
}

describe("the choice of safety floor on the dashboard", () => {
  it("W1 the card draws the picker once, inside the breakdown, on the line that carries a floor", () => {
    expect(CARD.match(/<SafetyFloorPicker\b/g) ?? []).toHaveLength(1);
    const breakdown = functionSource(CARD, "Breakdown");
    expect(breakdown).toContain("<SafetyFloorPicker");
    expect(breakdown).toMatch(
      /\{line\.floor !== undefined && \(\s*<SafetyFloorPicker\s+floor=\{line\.floor\}\s+spendableCents=\{breakdown\.spendable\.cents\}\s+onSaved=\{onFloorSaved\}\s*\/>\s*\)\}/
    );
    // The breakdown itself is drawn only when the status carries one and it is open.
    const card = functionSource(CARD, "StatusCard");
    expect(card).not.toContain("<SafetyFloorPicker");
    expect(card).toContain(
      "{breakdown !== null && open && <Breakdown breakdown={breakdown} onFloorSaved={onFloorSaved} />}"
    );
    expect(card.match(/<Breakdown\b/g) ?? []).toHaveLength(1);
  });

  it("W2 the card decides nothing about the floor: no option, no request, no amount", () => {
    expect(CARD).not.toMatch(/safetyFloorClient|engineSettings/);
    expect(CARD).not.toMatch(/\bfetch\b|localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(CARD).not.toMatch(/\bformat\w*\(/);
    expect(CARD).not.toMatch(/floorCents|SAFETY_FLOOR|currentFloorChoice|saveSafetyFloor/);
    expect(CARD).not.toMatch(/\$\d/);
  });

  it("W3 the picker and its decisions write no browser storage, sign nobody out and go nowhere", () => {
    for (const [name, source] of [
      ["SafetyFloorPicker.tsx", PICKER],
      ["safetyFloorClient.ts", CLIENT],
    ] as const) {
      expect(source, name).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      expect(source, name).not.toMatch(/signOut|runSignOut|clearLocalAuthState/);
      expect(source, name).not.toMatch(/useRouter|router\.|window\.location|next\/navigation/);
    }
    // The picker makes no request of its own and formats no amount: both are
    // its decisions module's, and the amounts it shows are fixed labels.
    expect(PICKER).not.toMatch(/\bfetch\s*\(/);
    expect(PICKER).not.toMatch(/\bformat\w*\(|toLocaleString|Intl\./);
    expect(PICKER).not.toMatch(/\$\d/);
    expect(PICKER).not.toContain("/api/");
    // It reads the session's result when the save is made, never a raw session.
    expect(PICKER).toMatch(/readSession\(/);
    expect(PICKER).not.toMatch(/getSession\(|getSessionSafe\(/);
    // The server-side settings modules stay out of the browser.
    expect(PICKER).not.toMatch(/engineSettingsStore|plaidEngineAdapter/);
    expect(CLIENT).not.toMatch(/engineSettingsStore|plaidEngineAdapter|["']@\/lib\/supabase["']/);
  });

  it("W4 the save goes to the safety floor route and nowhere else", () => {
    expect(CLIENT.match(/["'`]\/api\/[^"'`]*["'`]/g)).toEqual(['"/api/finance/safety-floor"']);
    expect(CLIENT).not.toMatch(/\bfetch\s*\(/);
    expect(CLIENT).toMatch(
      /householdCall\(session, http, SAFETY_FLOOR_PATH, "PUT", \{ floorCents \}, signal\)/
    );
  });

  it("W5 the page hands the card its own read of the figures, to run again after a save", () => {
    expect(PAGE.match(/<StatusCard\b[^>]*>/g)).toEqual([
      "<StatusCard status={money.status} onFloorSaved={fetchLiveMoneyData} />",
    ]);
    // The read takes its mode from whoever asks, and has no default mode.
    expect(PAGE).toMatch(
      /const fetchLiveMoneyData = useCallback\(async \(mode: MoneyLoadMode\): Promise<boolean> => \{/
    );
    // The page still makes no request to the safety floor route itself.
    expect(PAGE).not.toContain("safety-floor");
  });

  it("W7 a save is followed by a quiet read; the page's own reads are loud, and both are decided outside the page", () => {
    // The picker asks for a quiet read, waits for it, and asks for no other kind.
    expect(PICKER.match(/onSaved\(([^)]*)\)/g)).toEqual(['onSaved("quiet")']);
    expect(PICKER).toMatch(/figuresCurrent = await onSaved\("quiet"\);/);
    // It stays in its saving state until that read has ended: the state is
    // left only after the wait.
    const save = PICKER.slice(PICKER.indexOf("const save = async"), PICKER.indexOf("const ask ="));
    expect(save.indexOf("setSaving(true);")).toBeGreaterThan(-1);
    expect(save.match(/setSaving\(false\);/g) ?? []).toHaveLength(1);
    // Both ends of the order are present, so a missing one cannot pass as -1.
    expect(save.indexOf("setSaving(false);")).toBeGreaterThan(-1);
    expect(save.indexOf('await onSaved("quiet")')).toBeGreaterThan(-1);
    expect(save.indexOf("setSaving(false);")).toBeGreaterThan(save.indexOf('await onSaved("quiet")'));
    // One save at a time, whatever the buttons look like at the moment.
    expect(save).toMatch(/if \(savingRef\.current\) return;\s*savingRef\.current = true;/);
    // What follows each outcome is the decisions module's.
    expect(save).toContain("afterFloorSave(outcome)");
    expect(save).toContain("afterFloorRefetch(outcome, figuresCurrent)");
    expect(save).toMatch(/if \(next\.refetch\) \{/);
    expect(PICKER).not.toMatch(/SAFETY_FLOOR_UI\.(saveFailed|unconfirmed|savedNotUpdated)/);

    // The page: its own read is loud, the only mode it names.
    expect(PAGE.match(/fetchLiveMoneyData\(([^)]*)\)/g)).toEqual(['fetchLiveMoneyData("loud")']);
    // What a read drops and what its answer does are decided by moneyLoadFlow,
    // and which read is the latest by the request gate.
    expect(PAGE).toMatch(/if \(moneyLoadStart\(mode\)\.dropPrevious\) \{/);
    expect(PAGE.match(/moneyLoadStep\(/g) ?? []).toHaveLength(2);
    expect(PAGE.match(/moneyGate\.isCurrent\(token\)/g) ?? []).toHaveLength(2);
    expect(PAGE).toMatch(/const token = moneyGate\.begin\(\);/);
    expect(PAGE).toMatch(/const \[moneyGate\] = useState\(createRequestGate\);/);
    // The page decides neither by the mode itself.
    expect(PAGE).not.toMatch(/mode === "quiet"|mode === "loud"|mode !== "quiet"|mode !== "loud"/);
    // The screen-wide error is set only where the decision says so.
    const live = PAGE.slice(PAGE.indexOf("const fetchLiveMoneyData ="), PAGE.indexOf('void fetchLiveMoneyData("loud")'));
    expect(live.match(/setMoneyError\((?!null\))[^)]*\)/g)).toEqual(["setMoneyError(step.message)"]);
    expect(live).toMatch(/\} else if \(step\.kind === "screen_error"\) \{\s*setMoneyError\(step\.message\);/);
    // An answer is drawn only after the decision allowed it.
    // Both ends of the order are present, so a missing guard cannot pass as -1.
    expect(live.indexOf("setBank(parsed);")).toBeGreaterThan(-1);
    expect(live.indexOf('if (step.kind !== "replace") return;')).toBeGreaterThan(-1);
    expect(live.indexOf("setBank(parsed);")).toBeGreaterThan(live.indexOf('if (step.kind !== "replace") return;'));
  });

  it("W6 no words of the choice promise safety", () => {
    // The same words the breakdown's own lines are held to: the floor is an
    // amount kept back, not a promise about what will happen.
    const PROMISE = /\bsafe(?:ly)?\b|guarantee|\bnever\b/i;
    const literals = (source: string): string[] =>
      source.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
    const client = literals(CLIENT);
    const picker = literals(PICKER);
    // The probe is pointed at the real words: every sentence and label the
    // choice shows is among the literals read.
    for (const shown of [
      '"$500"',
      '"$750 (default)"',
      '"$1,000"',
      '"Custom"',
      '"Safety floor"',
      '"Amount in dollars"',
      '"Save anyway"',
      '"This floor is more than your spendable cash, so nothing will show as free to spend."',
      '"Enter an amount in dollars, like 600 or 600.50."',
      '"That\'s more than we can keep as a safety floor."',
      '"We couldn\'t save that just now. Please try again."',
      '"We couldn\'t confirm that was saved."',
      '"Saved. We couldn\'t update the figures just now."',
      '"Saving…"',
    ]) {
      expect(client, shown).toContain(shown);
    }
    expect(picker.length).toBeGreaterThan(0);
    for (const literal of client.concat(picker)) {
      expect(literal, literal).not.toMatch(PROMISE);
    }
    // The pattern is the one that would catch such a word.
    expect("You will never run short.").toMatch(PROMISE);
    expect("Safe to spend").toMatch(PROMISE);
    expect("Safety floor").not.toMatch(PROMISE);
  });
});
