import { createServerClient, type SetAllCookies } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import {
  SESSION_ONLY_COOKIE,
  applySessionPersistence,
  isHttpsRequest,
} from "@/lib/sessionFlow";
import {
  CONSENT_READ_TIMEOUT_MS,
  consentRowsReader,
  readConsent,
} from "@/lib/consentState";
import { ADMIN_ROLE_READ_TIMEOUT_MS, readOwnAdminRole } from "@/lib/adminRole";
import { createOpsCache, isAppScreenPath, parseAppStopped } from "@/lib/opsSwitches";

// The cookies `from` holds (a token the session refresh rotated, among them)
// copied onto `to`, so a response other than the pass-through does not drop
// them: a refresh token the browser never receives cannot be used again.
function withCookiesOf(from: NextResponse, to: NextResponse): NextResponse {
  from.cookies.getAll().forEach((cookie) => {
    to.cookies.set(cookie);
  });
  return to;
}

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/money",
  "/settings",
  "/chat",
  "/admin",
  "/plan",
] as const;

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

// The app switch, read with the browser key and no session. The read carries no
// cookie and no token of the visitor: a session client would send an expired
// user token with it, and the server would refuse the read. Its answer is
// only logged here; nothing in this file acts on it. The cache is per
// instance (opsSwitches.ts), so a log line appears only when a read is made.
const appSwitchCache = createOpsCache(parseAppStopped, { source: "middleware" });

async function observeAppSwitch(supabaseUrl: string, supabaseAnonKey: string): Promise<void> {
  try {
    const read = await appSwitchCache.read(() =>
      createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      }).rpc("ops_app_stopped")
    );
    if (read.trace.performed) {
      console.info(
        `[ops-switch] read source=middleware ms=${read.trace.ms} result=${read.trace.result}`
      );
    }
  } catch {
    // Observing must never reach the request.
  }
}

// When DEMO_DOMAIN is set, that hostname serves only the /demo experience
// (plus /waitlist, its one allowed exit) — visitors there must never see the
// main site (landing, login, dashboard, etc). Everything else keeps
// resolving normally on the main domain.
const DEMO_DOMAIN = process.env.DEMO_DOMAIN;
const DEMO_DOMAIN_ALLOWED_PREFIXES = ["/demo", "/waitlist", "/_next", "/api"];

export async function middleware(request: NextRequest, event?: NextFetchEvent) {
  const pathname = request.nextUrl.pathname;

  if (
    DEMO_DOMAIN &&
    request.nextUrl.hostname === DEMO_DOMAIN &&
    !DEMO_DOMAIN_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return NextResponse.redirect(new URL("/demo", request.url));
  }

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  // On the app's own pages the app switch is read after the response is sent
  // (waitUntil), so the read adds no wait and no failure to the request. With
  // no event from the runtime nothing is read.
  if (event && isAppScreenPath(pathname)) {
    const switchUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const switchAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (switchUrl && switchAnonKey) {
      event.waitUntil(observeAppSwitch(switchUrl, switchAnonKey));
    }
  }

  // Only protected paths need auth resolution + session refresh. Non-protected
  // paths (/, /landing, /login, /waitlist, ...) fall through to passthrough,
  // matching the pre-demo-merge baseline where middleware ran only on
  // PROTECTED_PREFIXES. The demo host check above already ran for every path.
  if (!isProtectedPath(pathname)) {
    return response;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Fail closed. Reaching here means a protected path is being served by a
  // deployment with no Supabase credentials, so auth cannot be resolved at
  // all. Passing the request through would hand out /dashboard, /settings,
  // /admin and the rest with no check — misconfiguration must not degrade
  // into an absence of authentication.
  //
  // 503 rather than a /login redirect: with the env missing the browser
  // client is unconfigured too, so getSessionSafe() returns null and the
  // login form cannot work. The user would land on a login page that can
  // never succeed, with the real cause invisible. This matches how the cron
  // routes already treat a missing CRON_SECRET (503, distinct from the 401
  // they return for a bad one).
  //
  // no-store keeps an edge or browser cache from serving this 503 after the
  // env is fixed and redeployed.
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error(
      "[middleware] Supabase env missing; refusing protected path",
      pathname
    );
    return new NextResponse("Service temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Parameters<SetAllCookies>[0]) {
        cookiesToSet.forEach(({ name, value, options }) => {
          request.cookies.set({ name, value, ...options });
        });
        response = NextResponse.next({
          request: {
            headers: request.headers,
          },
        });
        // A token refreshed here is written with the lifetime the user chose
        // at sign-in: none while the session-only marker is present, so a
        // refresh never turns a browser-session cookie back into a 400-day
        // one. See SESSION_ONLY_COOKIE in sessionFlow.ts.
        const persistent = !request.cookies.has(SESSION_ONLY_COOKIE);
        // Written Secure when the request came over HTTPS, so a refresh does
        // not replace the browser's Secure cookie with one that is not.
        const secure = isHttpsRequest(
          request.nextUrl.protocol,
          request.headers.get("x-forwarded-proto")
        );
        applySessionPersistence(cookiesToSet, persistent, secure).forEach(
          ({ name, value, options }) => {
            response.cookies.set({ name, value, ...options });
          }
        );
      },
    },
  });

  let user = null;
  try {
    const result = await supabase.auth.getUser();
    user = result.data.user;
  } catch {
    // Fail closed: if auth can't be resolved on a protected path, treat as
    // unauthenticated and send to /login rather than 500-ing the request.
    user = null;
  }

  if (!user) {
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  // The signed-in user must have accepted the current version of every legal
  // document (consentState.ts). The rows are read with this client, under the
  // user's own session, so RLS limits the read to their rows. Without the
  // acceptance the user is sent to /survey, which asks for it (/survey is not
  // a protected path, so this cannot loop). A read that fails or times out is
  // refused with a 503, as a missing Supabase setting is above: sending a user
  // who may have accepted to the acceptance screen would hide the fault.
  const consent = await readConsent(
    consentRowsReader(supabase),
    user.id,
    CONSENT_READ_TIMEOUT_MS
  );
  if (consent === "missing") {
    return withCookiesOf(
      response,
      NextResponse.redirect(new URL("/survey", request.url))
    );
  }
  if (consent !== "current") {
    console.error("[middleware] consent read unavailable; refusing protected path");
    return withCookiesOf(
      response,
      new NextResponse("Service temporarily unavailable", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      })
    );
  }

  // The /admin pages are served only to an administrator. The role is read
  // with this client, under the user's own session, through admin_role_self(),
  // which answers for the caller alone (adminRole.ts). A user with no role
  // gets a 404, so the pages do not say they exist; a read that fails or times
  // out is a 503, never a pass. The admin API routes check again with
  // requireAdmin, which is the boundary for the data.
  if (isAdminPath(pathname)) {
    const role = await readOwnAdminRole(
      (fn) => supabase.rpc(fn),
      ADMIN_ROLE_READ_TIMEOUT_MS
    );
    if (role === "none") {
      return withCookiesOf(
        response,
        new NextResponse("Not found", {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        })
      );
    }
    if (role === "unavailable") {
      console.error("[middleware] admin role read unavailable; refusing admin path");
      return withCookiesOf(
        response,
        new NextResponse("Service temporarily unavailable", {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        })
      );
    }
  }

  return response;
}

export const config = {
  matcher: [
    // Run on virtually every page request (not just protected prefixes) so the
    // demo-domain hostname check above can intercept /, /landing, /waitlist, etc.
    // Static assets, Next internals, and API routes are excluded.
    "/((?!_next/static|_next/image|favicon.ico|api/).*)",
  ],
};
