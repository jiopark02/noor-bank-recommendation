"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import type { User } from "@supabase/supabase-js";
import {
  validateEmail,
  createSession,
  updateSessionActivity,
  clearLocalAuthState,
  ERROR_MESSAGES,
} from "@/lib/validation";
import {
  supabase,
  getSupabaseBearerHeaders,
  readSession,
  setSessionPersistence,
} from "@/lib/supabase-browser";
import {
  LOGIN_SYNC_TIMEOUT_MS,
  PROFILE_READ_TIMEOUT_MS,
  SIGN_IN_TIMEOUT_MS,
  decideLateSignIn,
  decideLoginMount,
  settleWithin,
} from "@/lib/sessionFlow";
import { getSurveyFieldsForUserProfile } from "@/lib/surveyResponseProfile";
import { namesFromSyncResponse } from "@/lib/syncProfileNames";
import { buildJsonAuthorizedHeaders } from "@/lib/supabaseAuthHeaders";
import { AUTH_COPY, authErrorCode, copyForAuthError } from "@/lib/authErrorCopy";

/**
 * POST /api/auth/sync-profile for the user who just signed in with a password.
 * The body carries the id only: the server takes the email from the verified
 * token and keeps the stored names, and a body without names never overwrites
 * them. Returns the names the server reports writing, or null when there is no
 * token, the call fails, or it runs past LOGIN_SYNC_TIMEOUT_MS.
 */
async function syncProfileAfterSignIn(
  userId: string
): Promise<{ firstName: string; lastName: string } | null> {
  const auth = await getSupabaseBearerHeaders();
  if (!auth.Authorization) return null;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LOGIN_SYNC_TIMEOUT_MS);
  try {
    const res = await fetch("/api/auth/sync-profile", {
      method: "POST",
      signal: abort.signal,
      headers: buildJsonAuthorizedHeaders(auth),
      body: JSON.stringify({ id: userId }),
    });
    if (!res.ok) {
      console.error("Profile sync failed:", res.status);
      return null;
    }
    return namesFromSyncResponse(await res.json().catch(() => null));
  } catch {
    console.error("Profile sync failed: no answer");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Redirect already-logged-in users straight to dashboard — but only if a real
  // Supabase session exists. noor_user_id is a legacy synchronous cache, not the
  // source of truth; if it lingers after the session has expired, redirecting on
  // it alone bounces the user to /dashboard, where middleware immediately sends
  // them back to /login (an infinite loop while every API returns 401). So we
  // verify the session and clear the stale cache when there is none. A read
  // that never answered says nothing about the session, so it clears nothing.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!localStorage.getItem("noor_user_id")) return;
      const read = await readSession(undefined, "login-mount");
      if (cancelled) return;
      const action = decideLoginMount(read);
      if (action === "go-dashboard") {
        router.replace("/dashboard");
        return;
      }
      if (action === "clear-local") {
        clearLocalAuthState();
        return;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);
  const [showPassword, setShowPassword] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [touchedEmail, setTouchedEmail] = useState(false);
  // Set when the password was refused because the email is not confirmed.
  const [offerResend, setOfferResend] = useState(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  // Which submit is the current one, and whether the page is still here, for a
  // sign-in that finishes after its time limit.
  const signInAttemptRef = useRef(0);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Validate email on change
  useEffect(() => {
    if (touchedEmail && email) {
      const validation = validateEmail(email);
      setEmailError(validation.isValid ? null : validation.error);
    }
  }, [email, touchedEmail]);

  // Google OAuth login
  const handleGoogleLogin = async () => {
    if (!supabase) {
      setError("Google login is not available. Please use email login.");
      return;
    }

    setIsGoogleLoading(true);
    setError("");

    try {
      // The marker cookie lasts the browser session, so it is still present
      // when /auth/callback writes the session cookie after the redirect.
      setSessionPersistence(keepSignedIn);
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });

      if (error) {
        console.error("Google login error:", error);
        // Fixed copy by code: an Auth error message is not shown.
        setError(copyForAuthError(authErrorCode(error), "oauth").message);
      }
    } catch (err) {
      console.error("Google login error:", err);
      setError("Failed to sign in with Google. Please try again.");
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setOfferResend(false);
    setResendNotice(null);

    // Validate email
    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      setEmailError(emailValidation.error);
      setIsLoading(false);
      return;
    }

    try {
      if (supabase) {
        const normalizedEmail = email.trim().toLowerCase();

        // Before the sign-in call: the session cookie is written during it.
        setSessionPersistence(keepSignedIn);

        signInAttemptRef.current += 1;
        const attempt = signInAttemptRef.current;
        const signIn = supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });
        const outcome = await settleWithin(signIn, SIGN_IN_TIMEOUT_MS);

        if (outcome.timedOut) {
          setError(
            "Signing in is taking longer than expected. Please check your connection and try again."
          );
          // The call cannot be cancelled, so it may still succeed and store a
          // session. Left alone, that session would sit in the cookie with no
          // local state to match it.
          void signIn.then(
            async ({ data, error: lateError }) => {
              const action = decideLateSignIn({
                attempt,
                latestAttempt: signInAttemptRef.current,
                mounted: mountedRef.current,
                hasError: Boolean(lateError),
                hasUser: Boolean(data.user),
              });
              if (action !== "adopt" || !data.user) return;
              setError("");
              setIsLoading(true);
              try {
                await finishSignIn(data.user, normalizedEmail);
              } catch {
                setError(ERROR_MESSAGES.SERVER_ERROR);
              } finally {
                setIsLoading(false);
              }
            },
            () => {}
          );
          return;
        }

        const { data: authData, error: signInError } = outcome.value;

        if (signInError || !authData.user) {
          // Fixed copy by code: an Auth error message is not shown.
          const copy = copyForAuthError(authErrorCode(signInError), "sign-in");
          setError(copy.message);
          setOfferResend(Boolean(copy.offerResend));
          return;
        }

        await finishSignIn(authData.user, normalizedEmail);
        return;
      }

      if (!supabase) {
        setError("Email login is not available right now. Please try again later.");
        return;
      }
    } catch (err) {
      setError(ERROR_MESSAGES.SERVER_ERROR);
    } finally {
      setIsLoading(false);
    }
  };

  // Runs once the password has been accepted. The profile sync writes the
  // users row and makes sure the user has a household, as the OAuth and
  // email-confirmation sign-ins do through /auth/callback. Neither it nor the
  // survey read decides anything, so past their limit sign-in goes on.
  const finishSignIn = async (user: User, normalizedEmail: string) => {
    if (!supabase) return;

    const [synced, surveyRead] = await Promise.all([
      syncProfileAfterSignIn(user.id),
      settleWithin(
        getSurveyFieldsForUserProfile(supabase, user.id),
        PROFILE_READ_TIMEOUT_MS
      ),
    ]);

    // Names come only from what the sync reports writing. user_metadata is
    // not used: an email signup writes no names there, and an account made by
    // an earlier version of the signup may hold names whoever sent that
    // request chose. Without a sync answer the names stay empty, and no
    // screen greets the user by a name the database does not hold.
    const names = synced ?? { firstName: "", lastName: "" };
    const profile: Record<string, unknown> = {
      id: user.id,
      email: user.email || normalizedEmail,
      firstName: names.firstName,
      lastName: names.lastName,
    };

    const surveyFields = surveyRead.timedOut ? {} : surveyRead.value;
    const profileWithSurvey = { ...profile, ...surveyFields };

    localStorage.setItem("noor_user_id", user.id);
    localStorage.setItem(
      "noor_user_profile",
      JSON.stringify(profileWithSurvey)
    );

    createSession(keepSignedIn);
    updateSessionActivity();

    router.push("/dashboard");
  };

  // Sends a new confirmation link to the email typed above. The answer is the
  // same whether or not the account exists, so the notice is fixed text.
  const handleResendConfirmation = async () => {
    setIsResending(true);
    setResendNotice(null);
    try {
      const res = await fetch("/api/auth/resend-confirmation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      // Too many requests from this network: its own fixed notice. Every
      // other failure keeps the general one.
      if (res.status === 429) {
        setResendNotice(AUTH_COPY.RESEND_RATE_LIMITED);
        return;
      }
      setResendNotice(res.ok ? AUTH_COPY.RESEND_SENT : AUTH_COPY.RESEND_FAILED);
    } catch {
      setResendNotice(AUTH_COPY.RESEND_FAILED);
    } finally {
      setIsResending(false);
    }
  };

  const isFormValid = email && password && !emailError;

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <main className="flex-1 flex flex-col items-center justify-center px-8 pb-12">
        <div className="max-w-sm w-full">
          {/* Logo: a heading only, not a link */}
          <div className="text-center mb-12">
            <h1
              className="text-2xl tracking-[0.35em] font-semibold"
              style={{
                fontFamily:
                  "'SF Pro Display', 'Helvetica Neue', Inter, sans-serif",
              }}
            >
              NOOR
            </h1>
          </div>

          {/* Header */}
          <div className="text-center mb-8">
            <h2 className="text-3xl font-semibold tracking-tight mb-2">
              Welcome back.
            </h2>
            <p className="text-gray-500">Sign in to your account</p>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Email Input */}
            <div className="space-y-1">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => setTouchedEmail(true)}
                placeholder="Email"
                required
                className={`w-full px-4 py-3.5 border rounded-xl text-base outline-none transition-all duration-300 focus:border-black placeholder:text-gray-400 ${
                  emailError ? "border-red-300 bg-red-50" : "border-gray-200"
                }`}
              />
              {emailError && (
                <p className="text-xs text-red-500">{emailError}</p>
              )}
            </div>

            {/* Password Input with show/hide */}
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                required
                className="w-full px-4 py-3.5 pr-12 border border-gray-200 rounded-xl text-base outline-none transition-all duration-300 focus:border-black placeholder:text-gray-400"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showPassword ? (
                  <svg
                    className="w-5 h-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"
                    />
                  </svg>
                ) : (
                  <svg
                    className="w-5 h-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                    />
                  </svg>
                )}
              </button>
            </div>

            {/* Keep me signed in */}
            <label className="flex items-center gap-3 cursor-pointer">
              <div
                onClick={() => setKeepSignedIn(!keepSignedIn)}
                className={`w-5 h-5 rounded border-[1.5px] flex items-center justify-center transition-all duration-300 ${
                  keepSignedIn ? "bg-black border-black" : "border-gray-300"
                }`}
              >
                {keepSignedIn && (
                  <svg
                    className="w-3 h-3 text-white"
                    fill="currentColor"
                    viewBox="0 0 20 20"
                  >
                    <path
                      fillRule="evenodd"
                      d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                      clipRule="evenodd"
                    />
                  </svg>
                )}
              </div>
              <span className="text-sm text-gray-600">Keep me signed in</span>
            </label>

            {/* Error Message */}
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-3 bg-red-50 border border-red-200 rounded-xl"
              >
                <p className="text-red-600 text-sm text-center">{error}</p>
              </motion.div>
            )}

            {offerResend && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleResendConfirmation}
                  disabled={isResending || !email}
                  className="w-full py-3 border border-gray-200 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  {isResending ? "Sending..." : "Send a new confirmation link"}
                </button>
                {resendNotice && (
                  <p className="text-sm text-gray-600 text-center">{resendNotice}</p>
                )}
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isLoading || !isFormValid}
              className="w-full py-4 bg-black text-white text-center font-medium rounded-xl transition-all duration-300 hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg className="animate-spin w-5 h-5" viewBox="0 0 24 24">
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                      fill="none"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                    />
                  </svg>
                  Signing in...
                </span>
              ) : (
                "Sign In"
              )}
            </button>
          </form>

          {/* Links */}
          <div className="mt-6 text-center space-y-3">
            <Link
              href="/forgot-password"
              className="text-sm text-gray-500 hover:text-black transition-colors block"
            >
              Forgot password?
            </Link>
          </div>

          {/* Divider */}
          <div className="my-8 flex items-center gap-4">
            <div className="flex-1 h-px bg-gray-200" />
            <span className="text-sm text-gray-400">or</span>
            <div className="flex-1 h-px bg-gray-200" />
          </div>

          {/* Social Login */}
          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={isGoogleLoading}
            className="w-full py-3.5 border border-gray-200 rounded-xl flex items-center justify-center gap-3 hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isGoogleLoading ? (
              <svg
                className="animate-spin w-5 h-5 text-gray-400"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                />
              </svg>
            ) : (
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
            )}
            <span className="text-sm font-medium text-gray-700">
              {isGoogleLoading ? "Signing in..." : "Continue with Google"}
            </span>
          </button>
        </div>
      </main>

      {/* Footer */}
      <footer className="py-6 text-center">
        <p className="text-xs text-gray-300">
          Your data stays private. Always.
        </p>
      </footer>
    </div>
  );
}
