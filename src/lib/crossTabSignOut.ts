/**
 * What a tab does when the auth library reports SIGNED_OUT.
 *
 * auth-js passes SIGNED_OUT to every tab of the same browser profile over a
 * BroadcastChannel, so a sign-out in one tab reaches the others. A tab that
 * is showing a signed-in screen at that moment would otherwise keep showing
 * it, amounts included, until the next navigation. This module decides when
 * that tab must leave; ClientLayout carries out the decision.
 *
 * The tab that runs the sign-out receives the same event, inside its own
 * signOut call, and already navigates on its own. While such a call is in
 * flight in this tab the event is ignored here. The in-flight state is a
 * module-scope variable on purpose: kept in browser storage or a cookie, it
 * would be read by the other tabs too, and they must not ignore the event.
 */

/**
 * The page prefixes the middleware sends to /login when there is no session.
 * middleware.ts does not export its list, so it is repeated here;
 * crossTabSignOut.test.ts reads the middleware source to keep the two equal.
 */
export const SIGNED_OUT_REDIRECT_PREFIXES = [
  "/dashboard",
  "/money",
  "/settings",
  "/chat",
  "/admin",
  "/plan",
] as const;

export const SIGNED_OUT_REDIRECT_TARGET = "/login";

/** The middleware's rule: a prefix covers itself and the paths under it. */
export function isProtectedPathname(pathname: string): boolean {
  return SIGNED_OUT_REDIRECT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export type SignedOutAction = "redirect-login" | "none";

/**
 * Only SIGNED_OUT on a protected page, in a tab that is not itself signing
 * out, leaves the page. Every other event, and every page outside the
 * protected prefixes, keeps today's behavior.
 */
export function decideSignedOutAction(input: {
  event: string;
  pathname: string;
  ownSignOut: boolean;
}): SignedOutAction {
  if (input.event !== "SIGNED_OUT") return "none";
  if (input.ownSignOut) return "none";
  return isProtectedPathname(input.pathname) ? "redirect-login" : "none";
}

let ownSignOutDepth = 0;

/**
 * Marks this tab as signing out for as long as `run` takes, whatever it
 * answers or throws. Every sign-out started from a protected page goes
 * through this, so its own SIGNED_OUT does not compete with the navigation
 * that sign-out performs.
 */
export async function withOwnSignOut<T>(run: () => Promise<T>): Promise<T> {
  ownSignOutDepth += 1;
  try {
    return await run();
  } finally {
    ownSignOutDepth -= 1;
  }
}

export function isOwnSignOutInFlight(): boolean {
  return ownSignOutDepth > 0;
}

export type SignedOutNavigationDeps = {
  pathname: string;
  /** Stops rendering the page's content. */
  hide: () => void;
  /** Replaces the whole document (window.location.replace). */
  replace: (url: string) => void;
};

// Whether this document has left for /login after a SIGNED_OUT. Read only by
// handlePageShow, for a document the browser later restores from its cache.
let redirected = false;

/**
 * Acts on one auth event. On a redirect the content is taken off the screen
 * first, so neither the wait for /login nor a copy of the page the browser
 * keeps for its back button holds the amounts. Returns whether it redirected.
 */
export function runSignedOutNavigation(
  event: string,
  deps: SignedOutNavigationDeps
): boolean {
  const action = decideSignedOutAction({
    event,
    pathname: deps.pathname,
    ownSignOut: isOwnSignOutInFlight(),
  });
  if (action !== "redirect-login") return false;
  redirected = true;
  try {
    deps.hide();
  } finally {
    deps.replace(SIGNED_OUT_REDIRECT_TARGET);
  }
  return true;
}

/**
 * Acts on a pageshow event. A document restored from the browser's
 * back-forward cache after it left for /login leaves again; nothing else
 * does. Returns whether it redirected.
 */
export function handlePageShow(
  persisted: boolean,
  deps: Pick<SignedOutNavigationDeps, "replace">
): boolean {
  if (!persisted || !redirected) return false;
  deps.replace(SIGNED_OUT_REDIRECT_TARGET);
  return true;
}
