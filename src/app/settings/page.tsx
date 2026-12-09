'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { BottomNav } from '@/components/layout';
import {
  clearLocalAuthState,
  purgeAllNoorLocalState,
} from '@/lib/validation';
import {
  supabase,
  getSupabaseBearerHeaders,
  readSession,
  removeSupabaseAuthCookies,
} from '@/lib/supabase-browser';
import {
  PROTECTED_SESSION_RETRY,
  decideProtectedMount,
  retryUntilAnswered,
  runSignOut,
  shouldRetrySessionRead,
  waitMs,
} from '@/lib/sessionFlow';
import { withOwnSignOut } from '@/lib/crossTabSignOut';
import { settingsBackTarget } from '@/lib/settingsBackTarget';
import { buildJsonAuthorizedHeaders, buildBearerOnlyHeaders } from '@/lib/supabaseAuthHeaders';
import { HOUSEHOLD_UI } from '@/lib/householdCopy';
import {
  REAUTH_UI,
  afterClose,
  afterFailedAction,
  afterStart,
  afterVerify,
  answerStillCurrent,
  deleteButtonLabel,
  exportButtonLabel,
  pressAction,
  readReauthAnswer,
  showsCodeEntry,
  stageAfterFailedAction,
  type ReauthOutcome,
  type ReauthPress,
  type ReauthStage,
  type ReauthStep,
} from '@/lib/accountReauthClient';
import { SESSIONS_UI } from '@/lib/accountSessions';
import { RESIDENCE_UI } from '@/lib/residenceClient';
import ResidenceStateField from './ResidenceStateField';

interface UserProfile {
  firstName?: string;
  lastName?: string;
  email?: string;
}

type ModalType = 'delete' | 'export' | 'signOutOthers' | null;

type ReauthPurpose = 'delete_account' | 'export_data';

/**
 * The cached profile, or null when nothing is stored, the stored text is not
 * JSON, or it is not a plain object (null and arrays included). Never throws,
 * and never writes or removes the stored value.
 */
function parseCachedProfile(raw: string | null): UserProfile | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return parsed as UserProfile;
}

function getInitials(firstName?: string, lastName?: string): string {
  const f = firstName?.trim()?.[0]?.toUpperCase() ?? '';
  const l = lastName?.trim()?.[0]?.toUpperCase() ?? '';
  return (f + l) || '?';
}

// ── Sub-components ─────────────────────────────────────────────────────────

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="mt-7 mb-2 text-[13px] text-ui-muted">{children}</h2>;
}

function SettingsCard({ children }: { children: React.ReactNode }) {
  return <div className="rounded-ui-lg border border-ui-line">{children}</div>;
}

interface RowProps {
  icon: React.ReactNode;
  label: string;
  description?: string;
  chevron?: boolean;
  onClick?: () => void;
}

// Rows are separated by one line; the last row in a group draws none.
const ROW = 'block w-full text-left border-b border-ui-line last:border-b-0';

function SettingsRow({ icon, label, description, chevron, onClick }: RowProps) {
  const inner = (
    <div className="flex items-center gap-3 px-4 py-3 min-h-[44px]">
      <div className="w-9 h-9 rounded-ui-sm bg-ui-surface flex items-center justify-center flex-shrink-0 text-ui-ink">
        {icon}
      </div>

      <div className="flex-1 min-w-0">
        <div className="text-[15px] text-ui-ink truncate">{label}</div>
        {description && <div className="text-[13px] text-ui-muted truncate">{description}</div>}
      </div>

      {chevron && (
        <svg
          className="w-4 h-4 flex-shrink-0 ml-1 text-ui-muted"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      )}
    </div>
  );

  return onClick ? (
    <button onClick={onClick} className={ROW}>
      {inner}
    </button>
  ) : (
    <div className={ROW}>{inner}</div>
  );
}

/** A sentence about something that failed: ink text after a status dot. */
function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-[14px] text-ui-ink">
      <span aria-hidden="true" className="mt-[6px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
      <span>{children}</span>
    </p>
  );
}

// ── Icons ──────────────────────────────────────────────────────────────────

const Ico = {
  lock: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
    </svg>
  ),
  document: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 12h6m-6 4h6M7 3h7l5 5v11a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z" />
    </svg>
  ),
  download: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
    </svg>
  ),
  clipboard: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  ),
  warning: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
    </svg>
  ),
  home: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10" />
    </svg>
  ),
  logout: (
    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 16l4-4m0 0l-4-4m4 4H9m4 4v1a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h5a2 2 0 012 2v1" />
    </svg>
  ),
};

// ── Modal ──────────────────────────────────────────────────────────────────

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      // z-[60]: above the bottom tab bar (z-50), which comes later in the page
      // and would otherwise be painted over the sheet's buttons.
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-ui-ink/45"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 40 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 40 }}
        transition={{ type: 'spring', stiffness: 400, damping: 40 }}
        // Height: 90vh where dvh is not supported, 90dvh where it is, so the
        // sheet stays inside the visible viewport and scrolls inside itself.
        // Bottom padding adds the device's bottom safe area to the p-6 value.
        className="bg-white w-full sm:max-w-sm rounded-t-ui-lg sm:rounded-ui-lg p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-h-[90vh] supports-[height:100dvh]:max-h-[90dvh] overflow-y-auto font-ui text-ui-ink"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

function ModalInput({
  label,
  value,
  onChange,
  placeholder,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label className="block text-[13px] text-ui-muted mb-1.5">
        {label}
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className="w-full min-h-[44px] px-3 rounded-ui-sm border border-ui-line bg-white text-[15px] text-ui-ink outline-none focus:border-ui-ink"
      />
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const router = useRouter();
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [activeModal, setActiveModal] = useState<ModalType>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Page-level error toast. `error` above is only rendered INSIDE modals, so
  // failures from page-level actions (e.g. data export) must surface here or
  // they are silent.
  const [toastError, setToastError] = useState<string | null>(null);

  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  // The email-code step before deleting or exporting. The stages and what a
  // press does in each are decided in accountReauthClient.ts; this page only
  // applies them. Held in memory only. reauthBusy is the request in flight,
  // for the button's words.
  const [reauthStage, setReauthStage] = useState<ReauthStage>('idle');
  const [reauthBusy, setReauthBusy] = useState<ReauthPress | null>(null);
  const [reauthCode, setReauthCode] = useState('');
  const [reauthNotice, setReauthNotice] = useState<string | null>(null);
  // How many times a modal has been closed. A request remembers the count it
  // was sent at; its answer changes the screen only while the count is the
  // same (answerStillCurrent). isLoading is not cleared on close, so a new
  // press waits for the earlier request to finish.
  const modalCloses = useRef(0);
  // Nothing but a spinner is drawn until the session read below has answered,
  // so a signed-out device never shows the cached profile or the account
  // actions on its way to /login.
  const [sessionChecked, setSessionChecked] = useState(false);
  const [sessionDelayed, setSessionDelayed] = useState(false);

  useEffect(() => {
    const profile = parseCachedProfile(localStorage.getItem('noor_user_profile'));
    if (profile) {
      setUserProfile(profile);
    }
  }, []);

  // Only a clean "none" signs out. A read that never answered can come from a
  // valid session, so it is retried, then shown as a delay with a reload
  // button, and it never clears anything.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const read = await retryUntilAnswered(
        (timeoutMs, attempt) => readSession(timeoutMs, "settings-mount", attempt),
        shouldRetrySessionRead,
        PROTECTED_SESSION_RETRY,
        { sleep: waitMs, isCancelled: () => cancelled }
      );
      if (cancelled) return;
      const action = decideProtectedMount(read);
      if (action === "sign-out") {
        clearLocalAuthState();
        router.replace("/login");
        return;
      }
      if (action === "show-delayed" || read.status !== "session") {
        setSessionDelayed(true);
        return;
      }
      setSessionChecked(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const showSuccess = (message: string) => {
    setSuccessMessage(message);
    setTimeout(() => setSuccessMessage(null), 3000);
  };

  // Visible counterpart to showSuccess for page-level (non-modal) failures.
  const showError = (message: string) => {
    setToastError(message);
    setTimeout(() => setToastError(null), 4000);
  };

  // The cached profile is deliberately left in place. The survey merges its
  // result over this key on submit rather than replacing it, so clearing it up
  // front buys nothing and costs the survey prefill, which reads the same cache.
  const handleRetakeSurvey = () => {
    router.push('/survey');
  };

  const resetReauth = () => {
    setReauthStage('idle');
    setReauthBusy(null);
    setReauthCode('');
    setReauthNotice(null);
  };

  const applyReauthOutcome = (next: ReauthOutcome) => {
    setReauthStage(next.stage);
    setError(next.error);
    setReauthNotice(next.notice);
    if (next.clearCode) setReauthCode('');
  };

  // Every way out of a modal comes here: Cancel, the backdrop, and the export
  // once it starts. The reauthentication step starts over even while a
  // request is in flight; that request's answer is then dropped.
  const closeModal = () => {
    modalCloses.current += 1;
    setActiveModal(null);
    applyReauthOutcome(afterClose());
    setReauthBusy(null);
  };

  const postReauth = async (
    path: 'start' | 'verify',
    body: Record<string, string>
  ): Promise<ReauthStep> => {
    const rawAuth = await getSupabaseBearerHeaders();
    if (!rawAuth.Authorization) {
      return { kind: 'error', message: REAUTH_UI.sessionExpired };
    }
    let res: Response;
    try {
      res = await fetch(`/api/account/reauth/${path}`, {
        method: 'POST',
        headers: buildJsonAuthorizedHeaders(rawAuth),
        body: JSON.stringify(body),
      });
    } catch (err) {
      // A verify that may have reached the server is not sent again: its
      // outcome is unknown, and the next press goes to the action instead
      // (afterVerify). A failed start is thrown as before.
      if (path === 'verify') return { kind: 'unknown' };
      throw err;
    }
    // undefined marks a body that could not be read (readReauthAnswer).
    const json = await res.json().catch(() => undefined);
    return readReauthAnswer(res.status, json);
  };

  // One press of the email-code step, as pressAction decides for the current
  // stage. Returns whether the action runs now and the stage it runs in. In
  // 'verified' no request is made. The delete and export routes check the
  // verification again on the server.
  const advanceReauth = async (
    purpose: ReauthPurpose
  ): Promise<{ proceed: boolean; stage: ReauthStage }> => {
    const press = pressAction(reauthStage);
    if (press === 'act') return { proceed: true, stage: reauthStage };
    const sentAt = modalCloses.current;
    setReauthBusy(press);
    const next =
      press === 'start'
        ? afterStart('idle', await postReauth('start', { purpose }))
        : afterVerify(await postReauth('verify', { purpose, code: reauthCode }));
    // Closed meanwhile: the answer changes nothing and the action does not run.
    if (!answerStillCurrent(sentAt, modalCloses.current)) return { proceed: false, stage: 'idle' };
    applyReauthOutcome(next);
    return { proceed: next.proceed, stage: next.stage };
  };

  // "Get a new code", offered in the code and unconfirmed stages
  // (showsCodeEntry). Never runs the action.
  const handleNewReauthCode = async (purpose: ReauthPurpose) => {
    const sentAt = modalCloses.current;
    setIsLoading(true);
    setError(null);
    setReauthBusy('start');
    try {
      const from = reauthStage === 'unconfirmed' ? 'unconfirmed' : 'code';
      const next = afterStart(from, await postReauth('start', { purpose }));
      if (answerStillCurrent(sentAt, modalCloses.current)) applyReauthOutcome(next);
    } catch {
      setError(REAUTH_UI.fallback);
    } finally {
      setReauthBusy(null);
      setIsLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== 'DELETE') {
      setError('Please type DELETE to confirm');
      return;
    }
    const sentAt = modalCloses.current;
    setIsLoading(true);
    setError(null);
    try {
      // No password gate: OAuth users have no password. Instead the server
      // requires a recent email-code verification, which advanceReauth asks
      // for; the route checks it again in the database.
      const ready = await advanceReauth('delete_account');
      if (!ready.proceed) {
        setReauthBusy(null);
        setIsLoading(false);
        return;
      }
      setReauthBusy('act');
      const rawAuth = await getSupabaseBearerHeaders();
      if (!rawAuth.Authorization) {
        setError('Your session has expired. Please sign in again to delete your account.');
        setReauthBusy(null);
        setIsLoading(false);
        return;
      }

      // Marked as this tab's own sign-out from the deletion request on, not
      // only around the sign-out: deleting the Auth user ends its sessions, so
      // another tab can report SIGNED_OUT while the request is still out, and
      // that event must not send this tab to /login before the full purge and
      // the move to /welcome below have run. A SIGNED_OUT ignored this way
      // still clears the local auth state in ClientLayout.
      await withOwnSignOut(async () => {
        const res = await fetch('/api/account/delete', {
          method: 'POST',
          headers: buildJsonAuthorizedHeaders(rawAuth),
        });

        if (!res.ok) {
          // Surface the server's explicit error — never let the user believe the
          // account was deleted when it was not (or was only half-deleted).
          // The stage is kept unless the server asks for a new verification, so
          // retrying a deletion that stopped part-way goes straight to it.
          // A modal closed while the request was out has already started over.
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          if (answerStillCurrent(sentAt, modalCloses.current)) {
            // An unconfirmed code the check did not accept: back to the code
            // stage with its own words.
            const unconfirmed = afterFailedAction(ready.stage, res.status, errBody);
            if (unconfirmed) {
              applyReauthOutcome(unconfirmed);
            } else {
              const nextStage = stageAfterFailedAction(ready.stage, res.status, errBody);
              if (nextStage === 'idle') resetReauth();
              else setReauthStage(nextStage);
              setError(errBody.error || 'Failed to delete account. Please try again.');
            }
          }
          setReauthBusy(null);
          setIsLoading(false);
          return;
        }

        // Server returned 200 = deletion is complete. Nothing after this point
        // may surface as a deletion failure. Signing out this device only
        // ('local'): the Auth user is gone, so the server call is normally
        // refused, which auth-js treats as signed out; any other failure is
        // handled inside runSignOut. Local purge and navigation always run.
        const client = supabase;
        await runSignOut('local', {
          signOut: client
            ? (scope) => client.auth.signOut({ scope })
            : null,
          removeAuthCookies: removeSupabaseAuthCookies,
          clearLocal: purgeAllNoorLocalState,
          navigate: () => router.push('/welcome'),
        });
      });
    } catch {
      if (answerStillCurrent(sentAt, modalCloses.current)) {
        setError('Failed to delete account. Please try again.');
      }
      setReauthBusy(null);
      setIsLoading(false);
    }
  };

  const handleExportData = async () => {
    // GDPR export must come from the server (DB: chat history, user_facts,
    // survey responses, etc.) — NOT the legacy localStorage dump. Identity is
    // proven by the Bearer token; the server filters everything by that id.
    setIsLoading(true);
    setError(null);
    // The email-code step runs inside the export modal, so its failures use
    // the modal's `error`. Once it passes the modal closes, and failures of
    // the download itself use the page-level toast (showError).
    // Set right before the export request: a throw before it (the code step,
    // the session read) did not try the export and is not reported as a
    // failed export.
    let exportRequested = false;
    // From the unconfirmed stage the modal stays open until the export's
    // answer: a check that asks for a verification returns to the code stage
    // in the modal (afterFailedAction). Every other answer closes it. Set
    // back to false once this function has closed the modal itself, since
    // that close also advances the counter.
    let openUntilAnswer = false;
    const sentAt = modalCloses.current;
    // While the modal stays open, the user can close it before the answer.
    // That close cancels the export: nothing after it closes a modal, shows
    // a message or downloads, so a modal opened since is left as it is.
    const closedByUser = () => openUntilAnswer && !answerStillCurrent(sentAt, modalCloses.current);
    try {
      const ready = await advanceReauth('export_data');
      if (!ready.proceed) {
        return;
      }
      openUntilAnswer = ready.stage === 'unconfirmed';
      // Otherwise the export check uses the verification up, so the modal
      // closes and the stage starts over whatever the download's answer.
      if (!openUntilAnswer) closeModal();
      const rawAuth = await getSupabaseBearerHeaders();
      if (!rawAuth.Authorization) {
        if (closedByUser()) return;
        if (openUntilAnswer) {
          closeModal();
          openUntilAnswer = false;
        }
        showError('Your session has expired. Please sign in again to export your data.');
        return;
      }

      exportRequested = true;
      const res = await fetch('/api/account/export', {
        method: 'GET',
        headers: buildBearerOnlyHeaders(rawAuth),
      });

      if (openUntilAnswer) {
        const errBody = res.ok ? null : await res.json().catch(() => ({}));
        // Checked after the body read too, which can outlast a close. A
        // successful answer's body is then dropped unread.
        if (closedByUser()) {
          if (res.ok) await res.body?.cancel().catch(() => undefined);
          return;
        }
        const unconfirmed = errBody === null ? null : afterFailedAction(ready.stage, res.status, errBody);
        if (unconfirmed) {
          applyReauthOutcome(unconfirmed);
          return;
        }
        closeModal();
        openUntilAnswer = false;
      }

      if (!res.ok) {
        // Never a silent no-op. One sentence for every failed answer: the
        // screen cannot tell whether the server's check used the
        // verification up before the failure, so the next try asks for a
        // new code.
        showError(REAUTH_UI.exportFailed);
        return;
      }

      // fetch() does not honor the response's Content-Disposition, so trigger
      // the download client-side. Filename matches the server header.
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'noor-data-export.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showSuccess('Data export downloaded');
    } catch {
      if (closedByUser()) return;
      if (openUntilAnswer) closeModal();
      showError(exportRequested ? REAUTH_UI.exportFailed : REAUTH_UI.fallback);
    } finally {
      setReauthBusy(null);
      setIsLoading(false);
    }
  };

  // Signs out this device only ('local'); other devices stay signed in. The
  // local clean-up and navigation run whatever the server answers. Marked as
  // this tab's own sign-out, so its SIGNED_OUT event does not also send this
  // tab to /login.
  const handleLogout = async () => {
    const client = supabase;
    await withOwnSignOut(async () => {
      await runSignOut('local', {
        signOut: client
          ? (scope) => client.auth.signOut({ scope })
          : null,
        removeAuthCookies: removeSupabaseAuthCookies,
        clearLocal: clearLocalAuthState,
        navigate: () => router.push('/welcome'),
      });
    });
  };

  // Signs out this user's other devices through the server; this device
  // stays signed in and nothing local is cleared. Another device is signed
  // out when its session next refreshes, which the copy says.
  const handleSignOutOthers = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const rawAuth = await getSupabaseBearerHeaders();
      if (!rawAuth.Authorization) {
        setError(SESSIONS_UI.sessionExpired);
        return;
      }
      const res = await fetch('/api/account/sessions/sign-out-others', {
        method: 'POST',
        headers: buildBearerOnlyHeaders(rawAuth),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error || SESSIONS_UI.fallback);
        return;
      }
      closeModal();
      showSuccess(SESSIONS_UI.done);
    } catch {
      setError(SESSIONS_UI.fallback);
    } finally {
      setIsLoading(false);
    }
  };

  const initials = getInitials(userProfile?.firstName, userProfile?.lastName);
  const fullName = [userProfile?.firstName, userProfile?.lastName].filter(Boolean).join(' ');

  // Reloads rather than reading again: a client whose auth read has hung stays
  // hung until the page recreates it.
  if (sessionDelayed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white px-6 font-ui">
        <div className="max-w-sm w-full text-center">
          <h1 className="font-display text-[24px] text-ui-ink mb-2">
            We couldn&apos;t confirm your sign-in
          </h1>
          <p className="text-[15px] text-ui-muted mb-6">
            Please check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full min-h-[44px] bg-ui-ink text-white rounded-ui-lg text-[15px]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!sessionChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white" role="status" aria-label="Loading">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white font-ui text-ui-ink">
      <div className="max-w-2xl mx-auto px-[22px] pt-6 pb-8">
        <div className="flex items-center gap-1 -ml-3">
          <button
            onClick={() => router.replace(settingsBackTarget(window.location.search))}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Back"
          >
            <svg className="w-5 h-5 text-ui-ink" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="font-display text-[30px] text-ui-ink">Settings</h1>
        </div>

        {/* ── SUCCESS TOAST ── */}
        <AnimatePresence>
          {successMessage && (
            <motion.div
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              className="fixed top-4 left-[22px] right-[22px] z-50"
            >
              <div className="max-w-2xl mx-auto px-4 py-3 rounded-ui-lg bg-ui-ink text-white text-[14px]">
                {successMessage}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── ERROR TOAST (page-level actions) ── */}
        <AnimatePresence>
          {toastError && (
            <motion.div
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              className="fixed top-4 left-[22px] right-[22px] z-50"
            >
              <div className="max-w-2xl mx-auto px-4 py-3 rounded-ui-lg bg-ui-dangerSoft">
                <ErrorLine>{toastError}</ErrorLine>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── PROFILE ── */}
        <div className="mt-6 flex items-center gap-4">
          <div className="w-[54px] h-[54px] rounded-full bg-ui-surface text-ui-ink text-[20px] flex items-center justify-center flex-shrink-0">
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[15px] text-ui-ink truncate">{fullName || 'Your Profile'}</div>
            <div className="text-[13px] text-ui-muted truncate">{userProfile?.email || 'No email set'}</div>
          </div>
        </div>

        {/* ── HOUSEHOLD ── */}
        <SectionLabel>{HOUSEHOLD_UI.settingsSection}</SectionLabel>
        <SettingsCard>
          <SettingsRow
            icon={Ico.home}
            label={HOUSEHOLD_UI.settingsRowLabel}
            description={HOUSEHOLD_UI.settingsRowDescription}
            chevron
            onClick={() => router.push('/settings/household')}
          />
        </SettingsCard>

        {/* ── WHERE YOU LIVE ── */}
        <SectionLabel>{RESIDENCE_UI.section}</SectionLabel>
        <SettingsCard>
          <ResidenceStateField />
        </SettingsCard>

        {/* ── SECURITY ── */}
        {/* Password changes go through the email reset flow; there is no
            in-app change that verifies the current password. */}
        <SectionLabel>Security</SectionLabel>
        <SettingsCard>
          <SettingsRow
            icon={Ico.lock}
            label="Change Password"
            description="We'll email you a reset link"
            chevron
            onClick={() => router.push('/forgot-password')}
          />
          <SettingsRow
            icon={Ico.lock}
            label={SESSIONS_UI.rowLabel}
            description={SESSIONS_UI.rowDescription}
            chevron
            onClick={() => setActiveModal('signOutOthers')}
          />
        </SettingsCard>

        {/* ── YOUR DATA ── */}
        <SectionLabel>Your data</SectionLabel>
        <SettingsCard>
          <SettingsRow
            icon={Ico.download}
            label="Export My Data"
            description="Download a copy of your data"
            chevron
            onClick={() => setActiveModal('export')}
          />
          <SettingsRow
            icon={Ico.document}
            label="Privacy Policy"
            chevron
            onClick={() => router.push('/privacy?back=/settings')}
          />
          <SettingsRow
            icon={Ico.document}
            label="Terms of Service"
            chevron
            onClick={() => router.push('/terms?back=/settings')}
          />
        </SettingsCard>

        {/* ── ACCOUNT ── */}
        {/* Log Out runs at once with no dialog; Delete account opens its
            dialog. */}
        <SectionLabel>Account</SectionLabel>
        <SettingsCard>
          <SettingsRow
            icon={Ico.clipboard}
            label="Retake Survey"
            description="Update your financial profile"
            chevron
            onClick={handleRetakeSurvey}
          />
          <SettingsRow
            icon={Ico.logout}
            label="Log Out"
            onClick={handleLogout}
          />
          <SettingsRow
            icon={Ico.warning}
            label="Delete account"
            description={REAUTH_UI.deleteRowDescription}
            chevron
            onClick={() => setActiveModal('delete')}
          />
        </SettingsCard>
      </div>

      {/* ── MODALS ── */}
      <AnimatePresence>

        {/* Delete Account */}
        {activeModal === 'delete' && (
          <Modal onClose={closeModal}>
            <div className="mb-5">
              <h3 className="font-display text-[20px] text-ui-ink mb-2">{REAUTH_UI.deleteTitle}</h3>
              {REAUTH_UI.deleteBody.map((paragraph) => (
                <p key={paragraph} className="text-[14px] text-ui-muted mt-2">
                  {paragraph}
                </p>
              ))}
            </div>

            <div className="space-y-4">
              <ModalInput label='Type "DELETE" to confirm' value={deleteConfirmText} onChange={setDeleteConfirmText} placeholder="DELETE" autoFocus />
              {reauthStage === 'verified' && reauthNotice && (
                <p className="text-[13px] text-ui-muted">{reauthNotice}</p>
              )}
              {showsCodeEntry(reauthStage) && (
                <>
                  {reauthNotice && <p className="text-[13px] text-ui-muted">{reauthNotice}</p>}
                  <ModalInput label={REAUTH_UI.codeLabel} value={reauthCode} onChange={setReauthCode} placeholder="123456" />
                  <button
                    onClick={() => handleNewReauthCode('delete_account')}
                    disabled={isLoading}
                    className="min-h-[44px] text-[14px] text-ui-ink underline underline-offset-2 disabled:opacity-40"
                  >
                    {REAUTH_UI.newCode}
                  </button>
                </>
              )}
              {error && <ErrorLine>{error}</ErrorLine>}
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={closeModal} className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink">
                Cancel
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={isLoading || deleteConfirmText !== 'DELETE'}
                className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
              >
                {deleteButtonLabel(reauthStage, reauthBusy)}
              </button>
            </div>
          </Modal>
        )}

        {/* Sign out other devices */}
        {activeModal === 'signOutOthers' && (
          <Modal onClose={closeModal}>
            <div className="mb-5">
              <h3 className="font-display text-[20px] text-ui-ink mb-2">{SESSIONS_UI.title}</h3>
              <p className="text-[14px] text-ui-muted">
                {SESSIONS_UI.body}
              </p>
            </div>

            {error && <ErrorLine>{error}</ErrorLine>}

            <div className="flex gap-3 mt-6">
              <button onClick={closeModal} className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink">
                Cancel
              </button>
              <button
                onClick={handleSignOutOthers}
                disabled={isLoading}
                className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
              >
                {isLoading ? SESSIONS_UI.working : SESSIONS_UI.confirm}
              </button>
            </div>
          </Modal>
        )}

        {/* Export My Data */}
        {activeModal === 'export' && (
          <Modal onClose={closeModal}>
            <div className="mb-5">
              <h3 className="font-display text-[20px] text-ui-ink mb-2">{REAUTH_UI.exportTitle}</h3>
              <p className="text-[14px] text-ui-muted">
                {REAUTH_UI.exportBody}
              </p>
            </div>

            <div className="space-y-4">
              {showsCodeEntry(reauthStage) && (
                <>
                  {reauthNotice && <p className="text-[13px] text-ui-muted">{reauthNotice}</p>}
                  <ModalInput label={REAUTH_UI.codeLabel} value={reauthCode} onChange={setReauthCode} placeholder="123456" autoFocus />
                  <button
                    onClick={() => handleNewReauthCode('export_data')}
                    disabled={isLoading}
                    className="min-h-[44px] text-[14px] text-ui-ink underline underline-offset-2 disabled:opacity-40"
                  >
                    {REAUTH_UI.newCode}
                  </button>
                </>
              )}
              {error && <ErrorLine>{error}</ErrorLine>}
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={closeModal} className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink">
                Cancel
              </button>
              <button
                onClick={handleExportData}
                disabled={isLoading}
                className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
              >
                {exportButtonLabel(reauthStage, reauthBusy)}
              </button>
            </div>
          </Modal>
        )}

      </AnimatePresence>

      <BottomNav />
    </div>
  );
}
