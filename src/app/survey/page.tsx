"use client";

import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  validatePassword,
  validateEmail,
  getPasswordStrengthColor,
  getPasswordStrengthLabel,
  createSession,
  sanitizeNameField,
  clearLocalAuthState,
} from "@/lib/validation";
import {
  supabase,
  getSessionSafe,
  readSession,
  removeSupabaseAuthCookies,
} from "@/lib/supabase-browser";
import { buildJsonAuthorizedHeaders } from "@/lib/supabaseAuthHeaders";
import type { Session } from "@supabase/supabase-js";
import { surveyFailureMessage } from "@/lib/surveySubmitOutcome";
import { checkPasswordForServer } from "@/lib/passwordPolicy";
import {
  readSurveyLookup,
  runSignOut,
  settleWithin,
} from "@/lib/sessionFlow";
import {
  CONSENT_MESSAGES,
  CONSENT_PAGE_COPY,
  consentFailureMessage,
} from "@/lib/consentCopy";
import { consentRowsReader, readConsent } from "@/lib/consentState";
import { CONSENT_ITEMS, LEGAL_VERSIONS } from "@/lib/legalVersions";
import { MONEY_INPUT_MAX_LENGTH, moneyInputDigits } from "@/lib/moneyInputText";
import { moneyInputKeyBlocked } from "@/lib/moneyInputText";
import { AUTH_COPY } from "@/lib/authErrorCopy";
import { LegalDocumentBody } from "@/components/legal/LegalDocumentView";
import { PRIVACY_POLICY, TERMS_OF_SERVICE } from "@/lib/legalDocuments";

interface SurveyData {
  firstName: string;
  email: string;
  password: string;
  confirmPassword: string;
  agreeToTerms: boolean;
  // Not asked on this form: the app serves the US only, so this is always "US".
  destinationCountry: string;
  monthlyIncome: number;
  monthlyExpenses: number;
  // undefined means "not answered", which is distinct from yes and from no.
  // JSON.stringify omits undefined-valued keys, so an unanswered question sends
  // no key at all and the stored column is left untouched.
  hasUsCreditHistory: boolean | undefined;
}

const INITIAL_DATA: SurveyData = {
  firstName: "",
  email: "",
  password: "",
  confirmPassword: "",
  agreeToTerms: false,
  destinationCountry: "US",
  monthlyIncome: 0,
  monthlyExpenses: 0,
  hasUsCreditHistory: undefined,
};

// The app serves the US only, so the money inputs always show US dollars.
const countryConfig = {
  currency: "$",
  currencyCode: "USD",
} as const;

// Input Component - MUST be outside the main component to prevent re-renders
const Input = ({
  type = "text",
  value,
  onChange,
  placeholder,
  error,
  required,
}: {
  type?: string;
  value: string | number;
  onChange: (v: string) => void;
  placeholder?: string;
  error?: string | null;
  required?: boolean;
}) => (
  <div className="space-y-1">
    <div className="relative">
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full px-4 py-3.5 border rounded-xl text-base outline-none transition-all duration-300 focus:border-black placeholder:text-gray-400 ${
          error ? "border-red-300 bg-red-50" : "border-gray-200"
        }`}
      />
      {required && (
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-red-400 text-sm">
          *
        </span>
      )}
    </div>
    {error && <p className="text-xs text-red-500">{error}</p>}
  </div>
);

// Password Input with show/hide toggle
const PasswordInput = ({
  value,
  onChange,
  placeholder,
  error,
  showStrength,
  strengthData,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  error?: string | null;
  showStrength?: boolean;
  strengthData?: {
    strength: "weak" | "medium" | "strong";
    score: number;
    checks: Record<string, boolean>;
  };
}) => {
  const { t } = useLanguage();
  const [showPassword, setShowPassword] = useState(false);

  return (
    <div className="space-y-2">
      <div className="relative">
        <input
          type={showPassword ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`w-full px-4 py-3.5 pr-12 border rounded-xl text-base outline-none transition-all duration-300 focus:border-black placeholder:text-gray-400 ${
            error ? "border-red-300 bg-red-50" : "border-gray-200"
          }`}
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
      {error && <p className="text-xs text-red-500">{error}</p>}
      {showStrength && strengthData && value.length > 0 && (
        <div className="space-y-2">
          {/* Strength bar */}
          <div className="flex items-center gap-2">
            <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
              <motion.div
                className="h-full rounded-full"
                style={{
                  backgroundColor: getPasswordStrengthColor(
                    strengthData.strength
                  ),
                }}
                initial={{ width: 0 }}
                animate={{ width: `${strengthData.score}%` }}
                transition={{ duration: 0.3 }}
              />
            </div>
            <span
              className="text-xs font-medium"
              style={{ color: getPasswordStrengthColor(strengthData.strength) }}
            >
              {getPasswordStrengthLabel(strengthData.strength)}
            </span>
          </div>
          {/* Checklist */}
          <div className="grid grid-cols-2 gap-1 text-xs">
            {[
              { key: "minLength", label: "8+ characters" },
              { key: "hasUppercase", label: "Uppercase (A-Z)" },
              { key: "hasLowercase", label: "Lowercase (a-z)" },
              { key: "hasNumber", label: "Number (0-9)" },
              { key: "hasSpecial", label: t("survey.password.special") },
            ].map((item) => (
              <div
                key={item.key}
                className={`flex items-center gap-1 ${
                  strengthData.checks[
                    item.key as keyof typeof strengthData.checks
                  ]
                    ? "text-emerald-600"
                    : "text-gray-400"
                }`}
              >
                {strengthData.checks[
                  item.key as keyof typeof strengthData.checks
                ] ? (
                  <svg
                    className="w-3 h-3"
                    fill="currentColor"
                    viewBox="0 0 20 20"
                  >
                    <path
                      fillRule="evenodd"
                      d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                      clipRule="evenodd"
                    />
                  </svg>
                ) : (
                  <svg
                    className="w-3 h-3"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <circle cx="12" cy="12" r="10" strokeWidth={2} />
                  </svg>
                )}
                {item.label}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// Toggle Button (Yes/No)
const ToggleButtons = ({
  value,
  onChange,
}: {
  value: boolean | null;
  onChange: (v: boolean) => void;
}) => (
  <div className="flex gap-3">
    <button
      onClick={() => onChange(true)}
      className={`flex-1 py-3.5 rounded-xl border-2 font-medium transition-all duration-300 ${
        value === true
          ? "border-black bg-black text-white"
          : "border-gray-200 bg-white text-gray-700 hover:border-gray-400"
      }`}
    >
      Yes
    </button>
    <button
      onClick={() => onChange(false)}
      className={`flex-1 py-3.5 rounded-xl border-2 font-medium transition-all duration-300 ${
        value === false
          ? "border-black bg-black text-white"
          : "border-gray-200 bg-white text-gray-700 hover:border-gray-400"
      }`}
    >
      No
    </button>
  </div>
);

// Money Input. The text rules (cents cut off, non-digits and leading zeros
// removed, the digit limit) live in moneyInputDigits, and the full-field key
// rule in moneyInputKeyBlocked, where they are tested.
const MoneyInput = ({
  value,
  onChange,
  onBlur,
  placeholder = "0",
  currencySymbol = "$",
}: {
  value: number;
  onChange: (v: number) => void;
  onBlur?: () => void;
  placeholder?: string;
  currencySymbol?: string;
}) => {
  const [text, setText] = React.useState(() =>
    value > 0 ? String(value) : ""
  );

  // Sync when parent value changes
  React.useEffect(() => {
    setText(value > 0 ? String(value) : "");
  }, [value]);

  return (
    <div className="relative">
      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400">
        {currencySymbol}
      </span>
      <input
        type="text"
        inputMode="numeric"
        // Long enough for a pasted amount with separators and cents, so the
        // browser does not cut the text before it is parsed; the digit limit
        // is applied by moneyInputDigits.
        maxLength={MONEY_INPUT_MAX_LENGTH}
        value={text}
        onBlur={onBlur}
        placeholder={placeholder}
        onKeyDown={(e) => {
          // Shortcuts (paste, copy, cut, select all) pass through; what they
          // put in the field is cleaned up in onChange.
          if (e.ctrlKey || e.metaKey) return;
          // Block "0" key when field is empty (prevents leading zeros)
          if (e.key === "0" && text === "") {
            e.preventDefault();
            return;
          }
          // A full field takes no more digits unless they replace a
          // selection; read from the element, not from state.
          if (
            moneyInputKeyBlocked(
              e.key,
              e.currentTarget.value,
              e.currentTarget.selectionStart,
              e.currentTarget.selectionEnd
            )
          ) {
            e.preventDefault();
            return;
          }
          // Only allow digits and control keys
          if (
            !/^\d$/.test(e.key) &&
            ![
              "Backspace",
              "Delete",
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
              "Tab",
            ].includes(e.key)
          ) {
            e.preventDefault();
          }
        }}
        onChange={(e) => {
          const digits = moneyInputDigits(e.target.value);
          setText(digits);
          onChange(digits ? parseInt(digits, 10) : 0);
        }}
        className="w-full pl-8 pr-4 py-3.5 border border-gray-200 rounded-xl text-base outline-none transition-all duration-300 focus:border-black"
      />
    </div>
  );
};

// "You opened this" marker beside a policy link. Display only — deliberately
// NOT part of any submit condition. Having opened a document is not consent,
// and gating submission on it would only add friction without adding proof.
const ViewedMark = () => (
  <svg
    className="inline-block w-3 h-3 ml-0.5 -mt-0.5 text-emerald-600"
    fill="currentColor"
    viewBox="0 0 20 20"
    aria-hidden="true"
  >
    <path
      fillRule="evenodd"
      d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
      clipRule="evenodd"
    />
  </svg>
);

// The body of POST /api/consent: the version of every document this build
// shows. The server compares it with the versions it knows and refuses any
// other; it stores its own constants, not these values.
function consentRequestBody(): string {
  return JSON.stringify({
    accepted: CONSENT_ITEMS.map((item) => ({
      item,
      version: LEGAL_VERSIONS[item].name,
      sha256: LEGAL_VERSIONS[item].sha256,
    })),
  });
}

// How long the screen waits for the reads that decide whether it shows the
// acceptance step alone.
const CONSENT_SCREEN_READ_TIMEOUT_MS = 4000;

// The browser record of a signed-in user, written after a successful submit on
// the signed-in path. A new email signup writes none: it is not signed in.
function recordSignedInUser(userId: string, keepSignedIn: boolean): void {
  localStorage.setItem("noor_user_id", userId);
  createSession(keepSignedIn);
}

export default function SurveyPage() {
  const router = useRouter();
  const { t } = useLanguage();
  const [data, setData] = useState<SurveyData>(INITIAL_DATA);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Set after the first signup step was accepted: the form is replaced by a
  // panel that says to check the inbox. The route answers the same whether or
  // not the address has an account, so the panel says the same too.
  const [signupNotice, setSignupNotice] = useState(false);
  const [signupEmail, setSignupEmail] = useState("");
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  // True when the user reaches /survey already authenticated: after an OAuth
  // sign-in, or after confirming an email signup. The form then completes the
  // profile against their existing token. Without a session the page shows
  // the first signup step only: an email address.
  const [isAuthed, setIsAuthed] = useState(false);
  // True when the signed-in account is an email signup whose owner has not
  // chosen a password yet (app_metadata.password_unset). Read from the
  // session for display only; the server reads the mark again and decides.
  const [needsPassword, setNeedsPassword] = useState(false);
  // Set once the first password is written. Writing it ends every session of
  // the account, so the page signs this device out and asks to sign in.
  const [passwordSet, setPasswordSet] = useState(false);
  // The signed-in user's id, from the adopted session; it starts the reads
  // below.
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  // True when the signed-in user has answered the survey but not accepted the
  // current Terms of Service and Privacy Policy: the screen then asks for the
  // acceptance alone. Display only: it is read with the browser client, and
  // every other outcome, a failed read included, keeps the full form. The
  // server decides what the user may reach.
  const [consentOnly, setConsentOnly] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  // Read markers only. See ViewedMark.
  const [termsViewed, setTermsViewed] = useState(false);
  const [privacyViewed, setPrivacyViewed] = useState(false);

  // Validation states
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [emailSuggestion, setEmailSuggestion] = useState<string | null>(null);
  const [touchedFields, setTouchedFields] = useState<Set<string>>(new Set());

  // Detect an existing session so OAuth users can complete their profile
  // without re-entering a password. Prefill the identity fields we already know.
  //
  // The mount-time read alone is not enough: getSessionSafe() resolves to null
  // on a 3s timeout as well as on a real absence of session, and the two are
  // indistinguishable here. A slow token refresh therefore used to pin isAuthed
  // at false for the lifetime of the page, pushing an already-authenticated
  // retake into the signup path. Pairing the read with an onAuthStateChange
  // subscription (same combination as ClientLayout) lets a session that arrives
  // late still be adopted.
  //
  const mountedRef = useRef(false);

  // Adoption is deliberately one-way: it only ever turns isAuthed on. A null
  // session is ignored rather than clearing the flag, so a refresh landing
  // mid-submit cannot flip the form back to the account-creation path.
  const adoptSession = useCallback((nextSession: Session | null) => {
    if (!mountedRef.current || !nextSession?.user) return;
    const session = nextSession;
    setIsAuthed(true);
    setSessionUserId(session.user.id);
    // One-way as well: a session whose copy of app_metadata predates the
    // password write never clears it, and the server answers such a submit.
    // The mark counts only while the account still signs in by email: a
    // sign-in with another provider for the same address removes the email
    // provider but leaves the mark, and that user needs no password here.
    const appMetadata = session.user.app_metadata;
    const providers = appMetadata?.providers;
    if (
      appMetadata?.password_unset === true &&
      Array.isArray(providers) &&
      providers.indexOf("email") !== -1
    ) {
      setNeedsPassword(true);
    }
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(localStorage.getItem("noor_user_profile") || "{}");
    } catch {
      stored = {};
    }
    setData((prev) => ({
      ...prev,
      email: session.user.email || prev.email,
      firstName: prev.firstName || (stored.firstName as string) || "",
    }));
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    const syncSession = async () => {
      adoptSession(await getSessionSafe());
    };

    syncSession();

    const { data: authListener } = supabase?.auth.onAuthStateChange(
      (_event, session) => {
        adoptSession(session);
      }
    ) || { data: { subscription: null } };

    return () => {
      mountedRef.current = false;
      authListener.subscription?.unsubscribe();
    };
  }, [adoptSession]);

  // Whether to ask for the acceptance alone: a survey row exists and the
  // acceptance rows do not show the current versions. One-way, like
  // adoptSession: it only ever turns the step on.
  useEffect(() => {
    const client = supabase;
    if (!sessionUserId || !client || needsPassword) return;
    let cancelled = false;
    (async () => {
      const [survey, consent] = await Promise.all([
        settleWithin(
          client
            .from("survey_responses")
            .select("id")
            .eq("user_id", sessionUserId)
            .limit(1)
            .maybeSingle(),
          CONSENT_SCREEN_READ_TIMEOUT_MS
        ).catch(() => ({ timedOut: true as const })),
        readConsent(consentRowsReader(client), sessionUserId, CONSENT_SCREEN_READ_TIMEOUT_MS),
      ]);
      if (cancelled) return;
      if (readSurveyLookup(survey) === "found" && consent === "missing") {
        setConsentOnly(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionUserId, needsPassword]);

  // Password validation
  const passwordValidation = useMemo(() => {
    return validatePassword(data.password);
  }, [data.password]);

  // Check if passwords match
  const passwordsMatch =
    data.password === data.confirmPassword && data.confirmPassword.length > 0;

  // The first password, judged by the rule the server applies (character
  // rules plus the 72-byte ceiling).
  const passwordReady =
    checkPasswordForServer(data.password).ok && passwordsMatch;

  // Judged as the server judges them: a name that sanitizes to nothing (only
  // spaces or control characters) is missing, and the email must pass the
  // same format check the server applies.
  const firstNameMissing = !sanitizeNameField(data.firstName);
  const emailValid = useMemo(
    () => validateEmail(data.email).isValid,
    [data.email]
  );

  // Update email validation state
  useEffect(() => {
    if (data.email && touchedFields.has("email")) {
      const validation = validateEmail(data.email);
      if (!validation.isValid) {
        setErrors((prev) => ({ ...prev, email: validation.error }));
      } else {
        setErrors((prev) => ({ ...prev, email: null }));
        setEmailSuggestion(validation.suggestion);
      }
    }
  }, [data.email, touchedFields]);

  // Mark field as touched
  const markTouched = (field: string) => {
    setTouchedFields((prev) => new Set(prev).add(field));
  };

  const updateField = <K extends keyof SurveyData>(
    field: K,
    value: SurveyData[K]
  ) => {
    setData((prev) => ({ ...prev, [field]: value }));
  };

  // The first signup step: the address only. No password, name or answer is
  // sent; the owner of the address chooses those after opening the link. The
  // route answers the same for every well-formed address, so the panel that
  // follows says the same too.
  const handleSignupStep = async () => {
    const email = data.email.trim().toLowerCase();
    if (!validateEmail(email).isValid) {
      setSubmitError("Please enter a valid email address");
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch("/api/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || result.success !== true) {
        setSubmitError(surveyFailureMessage(result));
        return;
      }
      setSignupEmail(email);
      setSignupNotice(true);
    } catch {
      setSubmitError("Something went wrong. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Writes the first password of an email signup, after the survey was
  // saved. Writing it ends every session of the account on the server, so a
  // success (or an account that already has one) signs this device out and
  // shows the sign-in panel; the page never signs in with the password itself.
  // Returns false when the password was refused and the form stays.
  const submitFirstPassword = async (
    headers: Record<string, string>
  ): Promise<boolean> => {
    const response = await fetch("/api/auth/set-password", {
      method: "POST",
      headers,
      body: JSON.stringify({ password: data.password }),
    });
    if (response.status === 200 || response.status === 409) {
      setData((prev) => ({ ...prev, password: "", confirmPassword: "" }));
      const client = supabase;
      await runSignOut("local", {
        signOut: client ? (scope) => client.auth.signOut({ scope }) : null,
        removeAuthCookies: removeSupabaseAuthCookies,
        clearLocal: clearLocalAuthState,
        navigate: () => setPasswordSet(true),
      });
      return true;
    }
    const body = await response.json().catch(() => null);
    setSubmitError(
      body && typeof body.error === "string" && body.error
        ? body.error
        : "We couldn't set your password. Please try again."
    );
    return false;
  };

  const handleSubmit = async () => {
    if (!isAuthed) {
      await handleSignupStep();
      return;
    }
    if (consentOnly) {
      await handleConsentOnly();
      return;
    }

    // The box must be ticked before anything is sent. The disabled attribute
    // on the button is UI only, so re-check here. This runs before
    // setIsSubmitting so a rejected submit never leaves the form locked. The
    // server records the acceptance (POST /api/consent below) and refuses
    // the survey until it has.
    if (!data.agreeToTerms) {
      setSubmitError(CONSENT_MESSAGES.CONSENT_REQUIRED);
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      // The signed-in completion submits with a Bearer token, which the
      // /api/survey route uses to take the profile path.
      //
      // This screen deliberately does NOT use getSupabaseBearerHeaders(). That
      // helper returns {} when it cannot get a token, which lets the request
      // go out with no Authorization header at all; the route then reads it
      // as the first step of an email signup. That is exactly the failure this
      // guard exists to prevent, and it happened in production.
      //
      // The helper itself is left alone on purpose — it has call sites across
      // most of the app, and changing its return contract would touch every one
      // of them. (Deliberately not stating how many: the number is derivable by
      // grep and goes stale the moment a caller is added.) So the divergence
      // lives here instead: read the session directly, and if no token can be
      // obtained, do not send the request at all. If getSupabaseBearerHeaders()
      // is ever changed to fail loudly on a missing token, this detour becomes
      // redundant and should be folded back into it.
      let read = await readSession(3000, "survey-submit");

      // "unavailable" means the read never answered — a timeout or a failed
      // token refresh — not that the user is signed out, so it is worth one
      // more try. "none" is an actual answer, so retrying it would only
      // repeat itself. The retry runs on a shorter budget to bound how long
      // the button can sit spinning before the user hears anything.
      if (read.status === "unavailable") {
        await new Promise((resolve) => setTimeout(resolve, 300));
        read = await readSession(1500, "survey-submit-retry", 2);
      }

      if (read.status !== "session") {
        // Neither branch claims the session expired. It may not have: both
        // outcomes are reachable with a valid cookie session, and saying
        // "you were signed out" would be a guess presented as fact.
        //
        // The two do need different advice, though, and collapsing them into
        // one message is what made this dead-end before: "unavailable" is a
        // read that never answered, so waiting and pressing the button again
        // can genuinely clear it, but "none" is an answer — the same button
        // will keep producing the same answer, and telling that user to try
        // again in a moment is a promise the page cannot keep.
        //
        // The "none" copy asks for a reload rather than offering to switch
        // this form back to the signup step. Deliberately no
        // setIsAuthed(false): that path would hand the signup form to
        // someone who already has an account. Being asked to reload is the
        // cheaper failure. It does cost the typed answers — nothing on this
        // screen persists a draft — so the copy says re-enter rather than
        // claiming they are still here.
        setSubmitError(
          read.status === "unavailable"
            ? "We couldn't confirm your sign-in just now, so your answers weren't submitted. Your answers are still here — please try again in a moment."
            : "We couldn't confirm your sign-in, so your answers weren't submitted. Please reload the page and sign in if you're asked to, then enter your answers again."
        );
        return;
      }

      const surveyHeaders = buildJsonAuthorizedHeaders({
        Authorization: `Bearer ${read.session.access_token}`,
      });

      // The acceptance first: the server refuses the survey until it is
      // recorded. A refused or failed acceptance stops here, with its message.
      if (!(await postConsent(surveyHeaders))) return;

      // Every key below gets written to the database. The server decides what to
      // UPDATE by testing whether the KEY is present, not whether its value is
      // meaningful, so a key carrying null overwrites the stored column. Fields
      // this form no longer asks about therefore have their keys deleted here
      // rather than sent as null, undefined or "".
      //
      // The credit-history key below is the one that may hold undefined, and
      // that is deliberate: JSON.stringify omits undefined-valued keys entirely,
      // so "not answered" arrives as an absent key and leaves the column alone.
      //
      // monthly_budget must stay: it feeds both monthly_budget and
      // expected_monthly_spending, and the chat prompt reads the latter.
      const response = await fetch("/api/survey", {
        method: "POST",
        headers: surveyHeaders,
        body: JSON.stringify({
          first_name: data.firstName,
          email: data.email,
          monthly_income: data.monthlyIncome,
          monthly_budget: data.monthlyExpenses,
          has_us_credit_history: data.hasUsCreditHistory,
        }),
      });

      const result = await response.json();

      if (!result.success) {
        setSubmitError(surveyFailureMessage(result));
        return;
      }

      // An email signup's first password, written only now that the survey
      // is saved. Nothing is recorded locally on this path: the write ends the
      // session, and the panel asks to sign in with the new password.
      if (needsPassword) {
        await submitFirstPassword(surveyHeaders);
        return;
      }

      // Signed-in path: save the user id and keep the session, as before.
      recordSignedInUser(result.userId, true);

      // Merge over the cached profile rather than replacing it. The school
      // fields in it are copied from the stored survey row at sign-in, and
      // re-submitting this form must not erase them. result.profile carries
      // the first name only, and only that field is read from it.
      let priorProfile: Record<string, unknown> = {};
      try {
        priorProfile = JSON.parse(
          localStorage.getItem("noor_user_profile") || "{}"
        );
      } catch {
        priorProfile = {};
      }

      const userProfile = {
        ...priorProfile,
        id: result.userId,
        firstName: result.profile?.firstName ?? data.firstName,
        email: data.email,
        destinationCountry: data.destinationCountry,
        currency: countryConfig.currencyCode,
        monthlyIncome: data.monthlyIncome,
        monthlyExpenses: data.monthlyExpenses,
      };
      localStorage.setItem("noor_user_profile", JSON.stringify(userProfile));

      // A full page load, not a client navigation: the page middleware sent
      // this browser here from /dashboard before the acceptance was recorded,
      // and a full load asks it again.
      window.location.assign("/dashboard");
    } catch (error) {
      console.error("Survey submission error:", error);
      setSubmitError("Something went wrong. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Sends the confirmation email again for the address just used. The route
  // answers the same body whatever happened, so the notice is fixed text.
  const handleResendConfirmation = async () => {
    setIsResending(true);
    setResendNotice(null);
    try {
      const res = await fetch("/api/auth/resend-confirmation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: signupEmail }),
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

  // Records the acceptance of the current versions. True only on a 200; any
  // other answer, or none, shows its message and leaves the form as it is.
  const postConsent = async (
    headers: Record<string, string>
  ): Promise<boolean> => {
    try {
      const response = await fetch("/api/consent", {
        method: "POST",
        headers,
        body: consentRequestBody(),
      });
      if (response.status === 200) return true;
      const body = await response.json().catch(() => null);
      setSubmitError(consentFailureMessage(body));
      return false;
    } catch {
      setSubmitError(CONSENT_MESSAGES.CONSENT_SAVE_FAILED);
      return false;
    }
  };

  // The acceptance step alone, for a user who has answered the survey. The
  // token is read the way the full form reads it; with no token nothing is
  // sent.
  const handleConsentOnly = async () => {
    if (!data.agreeToTerms) {
      setSubmitError(CONSENT_MESSAGES.CONSENT_REQUIRED);
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      let read = await readSession(3000, "survey-submit");
      if (read.status === "unavailable") {
        await new Promise((resolve) => setTimeout(resolve, 300));
        read = await readSession(1500, "survey-submit-retry", 2);
      }
      if (read.status !== "session") {
        setSubmitError(
          read.status === "unavailable"
            ? CONSENT_PAGE_COPY.SESSION_UNAVAILABLE
            : CONSENT_PAGE_COPY.SESSION_NONE
        );
        return;
      }
      const headers = buildJsonAuthorizedHeaders({
        Authorization: `Bearer ${read.session.access_token}`,
      });
      if (!(await postConsent(headers))) return;
      // A full page load: see the end of handleSubmit.
      window.location.assign("/dashboard");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Signs this device out from the survey screen, the one way out for a
  // signed-in user who does not accept.
  const handleSignOut = async () => {
    const client = supabase;
    await runSignOut("local", {
      signOut: client ? (scope) => client.auth.signOut({ scope }) : null,
      removeAuthCookies: removeSupabaseAuthCookies,
      clearLocal: clearLocalAuthState,
      navigate: () => router.push("/login"),
    });
  };

  if (passwordSet) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center justify-center px-6">
        <div className="max-w-sm w-full text-center">
          <h1 className="text-2xl font-semibold tracking-tight mb-3">
            You&apos;re all set
          </h1>
          <p className="text-gray-500 mb-6">
            Your password is set. Sign in with it.
          </p>
          <button
            type="button"
            onClick={() => router.push("/login")}
            className="w-full py-3 bg-black text-white rounded-xl font-medium hover:bg-gray-800 transition-colors"
          >
            Go to sign in
          </button>
        </div>
      </div>
    );
  }

  if (signupNotice) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center justify-center px-6">
        <div className="max-w-sm w-full text-center">
          <h1 className="text-2xl font-semibold tracking-tight mb-3">
            Check your email
          </h1>
          <p className="text-gray-500 mb-6">
            {"We've sent a message to " +
              signupEmail +
              " with the next step. Open the link in it to confirm your address and finish setting up your account."}
          </p>
          <button
            type="button"
            onClick={handleResendConfirmation}
            disabled={isResending}
            className="w-full py-3 mb-3 bg-black text-white rounded-xl font-medium hover:bg-gray-800 transition-colors disabled:opacity-50"
          >
            {isResending ? "Sending..." : "Send the email again"}
          </button>
          {resendNotice && (
            <p className="text-sm text-gray-600 mb-3">{resendNotice}</p>
          )}
          <button
            type="button"
            onClick={() => router.push("/login")}
            className="w-full py-3 border border-gray-200 rounded-xl font-medium hover:bg-gray-50 transition-colors"
          >
            Go to sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white">
      {/* Header */}
      <header className="pt-8 pb-4 text-center">
        <span className="text-xs tracking-[0.3em] font-medium text-gray-400">
          NOOR
        </span>
      </header>

      <div className="max-w-md mx-auto px-6 pb-32">
        <div className="animate-fade-in">
          <h1 className="text-3xl font-semibold tracking-tight mb-2">
            {consentOnly ? CONSENT_PAGE_COPY.PANEL_TITLE : t("survey.step1.title")}
          </h1>
          <p className="text-gray-500 mb-8">
            {consentOnly
              ? CONSENT_PAGE_COPY.PANEL_BODY
              : isAuthed
              ? t("survey.step1.subtitle")
              : "Enter your email to get started. We'll send a link to confirm it; you'll choose your password and answer a few questions after that."}
          </p>

          <div className="space-y-4">
            {/* The signup step asks for the email address only. */}
            {isAuthed && !consentOnly && (
            <Input
              placeholder={t("survey.step1.firstName")}
              value={data.firstName}
              onChange={(v) => {
                updateField("firstName", v);
                markTouched("firstName");
              }}
              error={
                touchedFields.has("firstName") && firstNameMissing
                  ? t("errors.required")
                  : null
              }
              required
            />
            )}

            {/* Email with validation */}
            {!consentOnly && (
            <div className="space-y-1">
              <Input
                type="email"
                placeholder={t("survey.step1.email")}
                value={data.email}
                onChange={(v) => {
                  updateField("email", v);
                  markTouched("email");
                }}
                error={touchedFields.has("email") ? errors.email : null}
                required
              />
              {emailSuggestion && (
                <button
                  onClick={() => {
                    const corrected = emailSuggestion
                      .replace("Did you mean ", "")
                      .replace("?", "");
                    updateField("email", corrected);
                    setEmailSuggestion(null);
                  }}
                  className="text-xs text-blue-600 hover:underline"
                >
                  {emailSuggestion}
                </button>
              )}
            </div>
            )}

            {/* Password + confirm: shown only to an email signup whose owner
                has not chosen a password yet. It is written after the survey
                is saved (submitFirstPassword). */}
            {isAuthed && needsPassword && (
              <>
                {/* Password with strength indicator */}
                <PasswordInput
                  placeholder={t("survey.password.placeholder")}
                  value={data.password}
                  onChange={(v) => {
                    updateField("password", v);
                    markTouched("password");
                  }}
                  showStrength={true}
                  strengthData={passwordValidation}
                />

                {/* Confirm password with match indicator */}
                <div className="space-y-1">
                  <PasswordInput
                    placeholder={t("survey.password.confirm")}
                    value={data.confirmPassword}
                    onChange={(v) => {
                      updateField("confirmPassword", v);
                      markTouched("confirmPassword");
                    }}
                  />
                  {touchedFields.has("confirmPassword") &&
                    data.confirmPassword && (
                      <div
                        className={`flex items-center gap-1 text-xs ${
                          passwordsMatch ? "text-emerald-600" : "text-red-500"
                        }`}
                      >
                        {passwordsMatch ? (
                          <>
                            <svg
                              className="w-3 h-3"
                              fill="currentColor"
                              viewBox="0 0 20 20"
                            >
                              <path
                                fillRule="evenodd"
                                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                                clipRule="evenodd"
                              />
                            </svg>
                            {t("survey.password.match")}
                          </>
                        ) : (
                          <>
                            <svg
                              className="w-3 h-3"
                              fill="currentColor"
                              viewBox="0 0 20 20"
                            >
                              <path
                                fillRule="evenodd"
                                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                                clipRule="evenodd"
                              />
                            </svg>
                            {t("survey.password.noMatch")}
                          </>
                        )}
                      </div>
                    )}
                </div>
              </>
            )}

            {/* The signup step shows the policies without asking for consent:
                consent is given on the next step, by the owner of the address. */}
            {!isAuthed && (
              <p className="text-sm text-gray-500">
                After confirming your email you&apos;ll be asked to accept our{" "}
                <button
                  type="button"
                  onClick={() => {
                    setShowTermsModal(true);
                    setTermsViewed(true);
                  }}
                  className="text-black underline hover:opacity-70"
                >
                  {t("survey.terms.title")}
                </button>{" "}
                {t("common.and")}{" "}
                <button
                  type="button"
                  onClick={() => {
                    setShowPrivacyModal(true);
                    setPrivacyViewed(true);
                  }}
                  className="text-black underline hover:opacity-70"
                >
                  {t("survey.privacy.title")}
                </button>
                .
              </p>
            )}

            {isAuthed && !consentOnly && (
            <>
            {/* Money in */}
            <div className="pt-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t("survey.step4.income")}{" "}
                <span className="text-gray-400">
                  ({countryConfig.currencyCode})
                </span>
                <span className="text-red-400 ml-1">*</span>
              </label>
              <MoneyInput
                value={data.monthlyIncome}
                onChange={(v) => updateField("monthlyIncome", v)}
                onBlur={() => markTouched("monthlyIncome")}
                currencySymbol={countryConfig.currency}
              />
              <p className="text-gray-400 text-xs mt-1.5">
                {t("survey.step4.incomeHint")}
              </p>
              {/* Zero is not accepted: Noor is for people with a monthly
                  income (the server refuses 0 as well, see surveyMoney.ts). */}
              {data.monthlyIncome === 0 &&
                touchedFields.has("monthlyIncome") && (
                  <p className="text-red-500 text-xs mt-1">
                    {t("survey.step4.incomeRequired")}
                  </p>
                )}
            </div>

            {/* Money out */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t("survey.step4.expenses")}{" "}
                <span className="text-gray-400">
                  ({countryConfig.currencyCode})
                </span>
                <span className="text-red-400 ml-1">*</span>
              </label>
              <MoneyInput
                value={data.monthlyExpenses}
                onChange={(v) => updateField("monthlyExpenses", v)}
                onBlur={() => markTouched("monthlyExpenses")}
                currencySymbol={countryConfig.currency}
              />
              <p className="text-gray-400 text-xs mt-1.5">
                {t("survey.step4.expensesHint")}
              </p>
              {/* Zero is not accepted here either: the submit button stays
                  disabled until spending is above zero, so say why. */}
              {data.monthlyExpenses === 0 &&
                touchedFields.has("monthlyExpenses") && (
                  <p className="text-red-500 text-xs mt-1">
                    {t("survey.step4.expensesRequired")}
                  </p>
                )}
            </div>

            {/* Credit history. Optional: leaving it blank is a real answer
                ("don't know") and is stored as no answer at all, which is why
                there is no third button for it. Copy is English on purpose — no
                message catalogue carries this string, and a missing key would
                render as the raw key path. */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Do you have a credit history in the US?
              </label>
              <p className="text-gray-400 text-xs mb-3">
                Optional — leave this blank if you are not sure.
              </p>
              <ToggleButtons
                value={data.hasUsCreditHistory ?? null}
                onChange={(v) => updateField("hasUsCreditHistory", v)}
              />
            </div>
            </>
            )}

            {isAuthed && (
            <>
            {/* Terms & Privacy — standard clickwrap: ticking the box is the
                consent, and each policy opens in its own titled modal. */}
            <label className="flex items-start gap-3 py-2 cursor-pointer">
              <div
                onClick={() => updateField("agreeToTerms", !data.agreeToTerms)}
                className={`w-5 h-5 mt-0.5 rounded border-[1.5px] flex items-center justify-center flex-shrink-0 transition-all duration-300 ${
                  data.agreeToTerms ? "bg-black border-black" : "border-gray-300"
                }`}
              >
                {data.agreeToTerms && (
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
              <span className="text-sm text-gray-600">
                {t("survey.step1.agreeToTerms")}{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowTermsModal(true);
                    setTermsViewed(true);
                  }}
                  className="text-black underline hover:opacity-70"
                >
                  {t("survey.terms.title")}
                </button>
                {termsViewed && <ViewedMark />}{" "}
                {t("common.and")}{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowPrivacyModal(true);
                    setPrivacyViewed(true);
                  }}
                  className="text-black underline hover:opacity-70"
                >
                  {t("survey.privacy.title")}
                </button>
                {privacyViewed && <ViewedMark />}
                <span className="text-red-400 ml-1">*</span>
              </span>
            </label>

            {/* The way out for a signed-in user who does not accept. */}
            <div className="pt-2">
              <p className="text-xs text-gray-500 mb-2">
                {CONSENT_PAGE_COPY.LEAVE_NOTICE}
              </p>
              <button
                type="button"
                onClick={handleSignOut}
                className="text-sm text-black underline hover:opacity-70"
              >
                {CONSENT_PAGE_COPY.SIGN_OUT}
              </button>
            </div>
            </>
            )}
          </div>
        </div>
      </div>

      {/* Terms Modal */}
      <AnimatePresence>
        {showTermsModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-2xl max-w-md w-full flex flex-col max-h-[80vh] supports-[height:100dvh]:max-h-[80dvh] overflow-hidden"
            >
              <div className="shrink-0 p-6 border-b border-gray-100">
                <div className="flex justify-between items-center">
                  <h2 className="text-xl font-semibold">
                    {t("survey.terms.title")}
                  </h2>
                  <button
                    onClick={() => setShowTermsModal(false)}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <svg
                      className="w-6 h-6"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="p-6 min-h-0 overflow-y-auto">
                <LegalDocumentBody doc={TERMS_OF_SERVICE} />
              </div>
              <div className="shrink-0 p-6 border-t border-gray-100">
                <button
                  onClick={() => setShowTermsModal(false)}
                  className="w-full py-3 bg-black text-white rounded-xl font-medium"
                >
                  {t("common.close")}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Privacy Modal */}
      <AnimatePresence>
        {showPrivacyModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-2xl max-w-md w-full flex flex-col max-h-[80vh] supports-[height:100dvh]:max-h-[80dvh] overflow-hidden"
            >
              <div className="shrink-0 p-6 border-b border-gray-100">
                <div className="flex justify-between items-center">
                  <h2 className="text-xl font-semibold">
                    {t("survey.privacy.title")}
                  </h2>
                  <button
                    onClick={() => setShowPrivacyModal(false)}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <svg
                      className="w-6 h-6"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="p-6 min-h-0 overflow-y-auto">
                <LegalDocumentBody doc={PRIVACY_POLICY} />
              </div>
              <div className="shrink-0 p-6 border-t border-gray-100">
                <button
                  onClick={() => setShowPrivacyModal(false)}
                  className="w-full py-3 bg-black text-white rounded-xl font-medium"
                >
                  {t("common.close")}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom Navigation */}
      <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100">
        <div className="max-w-md mx-auto px-6 py-5">
          {/* Submit Error */}
          {submitError && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-4 p-3 bg-red-50 border border-red-200 rounded-xl"
            >
              <p className="text-red-600 text-sm text-center">{submitError}</p>
            </motion.div>
          )}
          <button
            onClick={handleSubmit}
            // The signup step needs a well-formed address only. The signed-in
            // form needs the box ticked, and is the only place required fields
            // get checked now that this is a single screen; an email signup's
            // first password is checked here too. The acceptance step alone
            // needs only the box. The read markers (termsViewed /
            // privacyViewed) are deliberately absent from this condition.
            disabled={
              isSubmitting ||
              (!isAuthed && !emailValid) ||
              (isAuthed &&
                (!data.agreeToTerms ||
                  (!consentOnly &&
                    (firstNameMissing ||
                      !data.monthlyIncome ||
                      !data.monthlyExpenses ||
                      (needsPassword && !passwordReady)))))
            }
            className="w-full py-3.5 bg-black text-white rounded-xl font-medium transition-all duration-300 hover:bg-gray-800 disabled:bg-gray-300 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <span className="flex items-center justify-center gap-2">
                <svg
                  className="animate-spin w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                  />
                </svg>
                {consentOnly
                  ? CONSENT_PAGE_COPY.SAVING
                  : isAuthed
                  ? t("survey.submit.creating")
                  : "Sending..."}
              </span>
            ) : consentOnly ? (
              CONSENT_PAGE_COPY.AGREE_BUTTON
            ) : isAuthed ? (
              t("survey.submit.complete")
            ) : (
              "Continue"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
