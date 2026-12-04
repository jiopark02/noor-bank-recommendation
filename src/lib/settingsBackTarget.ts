/**
 * Where the settings screen is opened from, and where its back button goes.
 *
 * The settings entry (the gear at the top right) appears only on the screens
 * listed below, and links to `/settings?from=<that screen>`. The back button
 * on /settings replaces the current entry with the `from` value when it is
 * exactly one of those screens; a missing value, any other path, or anything
 * that is not a plain in-app path (`https://…`, `//host`, `/plan/../x`) falls
 * back to the dashboard. The value returned is always an entry of the list,
 * never the text the query carried, and the page never calls history.back(),
 * so a visitor who arrived from another site is not sent back off the site.
 *
 * Adding a screen here gives it the gear and lets the back button return to it.
 */
export const SETTINGS_BACK_TARGETS = ["/dashboard", "/plan"] as const;

export const SETTINGS_BACK_FALLBACK = "/dashboard";

/** `search` is a URL query string, e.g. `window.location.search`. */
export function settingsBackTarget(search: string): string {
  const from = new URLSearchParams(search).get("from");
  const match = SETTINGS_BACK_TARGETS.find((target) => target === from);
  return match ?? SETTINGS_BACK_FALLBACK;
}

/**
 * The settings link for the screen at `pathname`, or null when that screen
 * shows no settings entry.
 */
export function settingsEntryHref(pathname: string | null): string | null {
  const match = SETTINGS_BACK_TARGETS.find((target) => target === pathname);
  return match === undefined ? null : `/settings?from=${match}`;
}
