import type { SessionReadResult } from "./supabase-browser";
import { CUSHION_FLOOR_MAX_CENTS, isFloorCents } from "./engineSettings";
import { householdCall, isOk, type HouseholdHttp } from "./householdClient";
import { withFetchTimeout } from "./screenFetchTimeout";

/**
 * The choice of safety floor on the dashboard's status card: what is offered,
 * which option is the one in use, what a typed amount means, when to ask
 * before saving, and the one request that saves. The screen only lays these
 * out. Client-safe: no server module is imported here, and nothing here reads
 * or writes browser storage.
 */

/**
 * The floor the engine applies when the user stored none, in cents. The label
 * of the default option names this amount; a test holds it equal to what the
 * engine itself reports as its default, so the label cannot drift from it.
 */
export const SAFETY_FLOOR_DEFAULT_CENTS = 75000;

/** How long the screen waits for the save before it says it failed. */
export const SAFETY_FLOOR_SAVE_TIMEOUT_MS = 15_000;

export const SAFETY_FLOOR_PATH = "/api/finance/safety-floor";

export type FloorChoice = "preset_500" | "default" | "preset_1000" | "custom";

/**
 * The options, in the order they are drawn. `cents` is the floor an option
 * stores. The default option stores nothing: choosing it deletes the stored
 * floor, so the engine's own default applies, now and if that default ever
 * changes. Custom has no amount of its own; the user types one.
 */
export const SAFETY_FLOOR_OPTIONS: ReadonlyArray<{
  choice: FloorChoice;
  label: string;
  cents: number | null;
}> = [
  { choice: "preset_500", label: "$500", cents: 50000 },
  { choice: "default", label: "$750 (default)", cents: null },
  { choice: "preset_1000", label: "$1,000", cents: 100000 },
  { choice: "custom", label: "Custom", cents: null },
];

export const SAFETY_FLOOR_UI = {
  group: "Safety floor",
  customLabel: "Amount in dollars",
  save: "Save",
  saving: "Saving…",
  confirm:
    "This floor is more than your spendable cash, so nothing will show as free to spend.",
  confirmSave: "Save anyway",
  cancel: "Cancel",
  invalidAmount: "Enter an amount in dollars, like 600 or 600.50.",
  tooLarge: "That's more than we can keep as a safety floor.",
  saveFailed: "We couldn't save that just now. Please try again.",
} as const;

/**
 * The option in use, from the floor the figure was computed with. The source
 * decides first: a floor that is the engine's default is the default option
 * whatever its amount. A floor the user chose is a preset when it is that
 * preset's amount and custom otherwise, the default's own amount included,
 * since a stored floor stays what it is if the engine's default changes.
 */
export function currentFloorChoice(floor: { cents: number; source: "user" | "default" }): FloorChoice {
  if (floor.source === "default") return "default";
  for (let i = 0; i < SAFETY_FLOOR_OPTIONS.length; i++) {
    const option = SAFETY_FLOOR_OPTIONS[i];
    if (option.cents !== null && option.cents === floor.cents) return option.choice;
  }
  return "custom";
}

/**
 * A typed dollar amount as whole cents, or why it cannot be used.
 *
 * Read as text, never as a floating-point number: digits, with thousands
 * separators and a leading dollar sign allowed, and at most two digits after
 * the point. So "1.15" is 115 cents exactly, and "1.234", "-5", "1e3" and an
 * empty field are refused, not rounded.
 */
export function parseDollarsToCents(
  text: string
): { ok: true; cents: number } | { ok: false; reason: "invalid" | "too_large" } {
  const trimmed = text.trim().replace(/^\$\s*/, "");
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, reason: "invalid" };
  }
  const parts = trimmed.replace(/,/g, "").split(".");
  const whole = parts[0].replace(/^0+(?=\d)/, "");
  // More digits than the limit has cannot be within it; this also keeps the
  // arithmetic below inside the safe integers.
  if (whole.length > String(CUSHION_FLOOR_MAX_CENTS).length) return { ok: false, reason: "too_large" };
  const fraction = ((parts[1] ?? "") + "00").slice(0, 2);
  const cents = Number(whole) * 100 + Number(fraction);
  if (!isFloorCents(cents)) return { ok: false, reason: "too_large" };
  return { ok: true, cents };
}

/**
 * What choosing an option asks for.
 *   store  - the floor to send (`null` deletes the stored floor), and the
 *            floor that will then be in use, which the confirmation compares
 *   refuse - a sentence to show instead; nothing is sent
 */
export type FloorRequest =
  | { kind: "store"; floorCents: number | null; inUseCents: number }
  | { kind: "refuse"; message: string };

export function floorRequestFor(choice: FloorChoice, customText: string): FloorRequest {
  if (choice === "default") {
    return { kind: "store", floorCents: null, inUseCents: SAFETY_FLOOR_DEFAULT_CENTS };
  }
  if (choice === "custom") {
    const parsed = parseDollarsToCents(customText);
    if (!parsed.ok) {
      return {
        kind: "refuse",
        message:
          parsed.reason === "too_large" ? SAFETY_FLOOR_UI.tooLarge : SAFETY_FLOOR_UI.invalidAmount,
      };
    }
    return { kind: "store", floorCents: parsed.cents, inUseCents: parsed.cents };
  }
  for (let i = 0; i < SAFETY_FLOOR_OPTIONS.length; i++) {
    const option = SAFETY_FLOOR_OPTIONS[i];
    if (option.choice === choice && option.cents !== null) {
      return { kind: "store", floorCents: option.cents, inUseCents: option.cents };
    }
  }
  return { kind: "refuse", message: SAFETY_FLOOR_UI.invalidAmount };
}

/**
 * Whether to ask once before saving: only when the floor that would be in use
 * is more than the spendable cash the figure starts from, since nothing would
 * then show as free to spend. A floor equal to it is not asked about.
 */
export function floorNeedsConfirm(inUseCents: number, spendableCents: number): boolean {
  return inUseCents > spendableCents;
}

/**
 * Saves the floor: one PUT with the session's access token and `floorCents`
 * only (`null` deletes the stored floor). With no session nothing is sent.
 * The request ends at SAFETY_FLOOR_SAVE_TIMEOUT_MS. Anything but a 2xx answer
 * is a failure with one fixed sentence; the server's own words are not shown.
 */
export async function saveSafetyFloor(
  read: () => Promise<SessionReadResult>,
  http: HouseholdHttp,
  floorCents: number | null
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const session = await read();
    const outcome = await withFetchTimeout(SAFETY_FLOOR_SAVE_TIMEOUT_MS, (signal) =>
      householdCall(session, http, SAFETY_FLOOR_PATH, "PUT", { floorCents }, signal)
    );
    if (isOk(outcome)) return { ok: true };
  } catch {
    // Falls through to the one failure sentence.
  }
  return { ok: false, message: SAFETY_FLOOR_UI.saveFailed };
}
