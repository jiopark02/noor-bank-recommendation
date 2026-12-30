---
paths:
  - "src/middleware.ts"
  - "src/app/{login,auth,forgot-password}/**"
  - "src/app/api/auth/**"
  - "src/components/layout/ClientLayout.tsx"
  - "src/lib/{supabase-browser,sessionFlow,crossTabSignOut,validation,adminRole,authErrorCopy}.ts"
  - "src/lib/password*.ts"
  - "supabase/migrations/*admin_users*.sql"
  - "src/lib/__tests__/{session,middleware,password,login,forgotPassword,signOut,reset,readSession,protected}*"
  - "src/lib/__tests__/{clearPasswordMarkerRoute,clientLayoutAuthEvent,crossTabSignOut,authErrorCopy}.test.ts"
---
# Session, sign-in screens and middleware
  - OAuth uses PKCE with `detectSessionInUrl`; supabase-js exchanges the code while the client initializes (no `exchangeCodeForSession` in `src/`), and a retry waits on the same memoized initialization, so a hung exchange recovers only through a full reload — hence the reload buttons. Re-check this behavior when upgrading auth-js. Name collision: `src/lib/validation.ts` also exports an unrelated `getSession()` that reads a `SessionConfig` from localStorage or sessionStorage.
  - A password reset (`/forgot-password`, `runPasswordReset`) writes the new password with the recovery session's `updateUser`, then, only when that succeeded and before the global sign-out, calls `POST /api/auth/clear-password-marker` with that session's token (`passwordMarkerClear.ts`). A failed call never changes the reset's outcome; the mark is then left, and the next survey visit asks for a password once more. The route refuses a user who has not accepted the current legal documents (403), so a reset before acceptance leaves the mark too.
  - "Keep me signed in" unchecked sets the `noor_session_only` cookie; while present, the browser client's and the middleware's cookie writers write auth cookies with no lifetime. `@supabase/ssr` overrides `cookieOptions.maxAge`, so lifetime can only be changed in the cookie writer.
The middleware returns a response from several paths (the demo-host redirect, the public passthrough, a 503 with `Cache-Control: no-store` when the Supabase URL or anon key is missing on a protected path, the cookie-path response recreation, the unauthenticated redirect, the redirect to `/survey` for a user without a current acceptance, the 503 when that acceptance cannot be read, and on `/admin` the 404 for a user with no role and the 503 when the role cannot be read), so anything every response must carry (a CSP nonce, say) has to be attached on all of them. The answers after the acceptance read (the `/survey` redirect, both 503s, the 404) copy the cookies the session refresh wrote (`withCookiesOf`); a new path after `getUser()` must do the same, or a rotated refresh token never reaches the browser.
