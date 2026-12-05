'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BottomNav } from '@/components/layout';
import { readSession, type SessionReadResult } from '@/lib/supabase-browser';
import {
  PROTECTED_SESSION_RETRY,
  decideProtectedMount,
  retryUntilAnswered,
  shouldRetrySessionRead,
  waitMs,
} from '@/lib/sessionFlow';
import { clearLocalAuthState } from '@/lib/validation';
import { HOUSEHOLD_UI } from '@/lib/householdCopy';
import { SharingSettings } from './SharePrompt';
import {
  browserHouseholdHttp,
  buildInviteLink,
  cancelButtonLabel,
  createButtonLabel,
  householdCall,
  householdLoadView,
  leaveConfirmLabel,
  householdMessage,
  isOk,
  memberKey,
  memberLineParts,
  readHouseholdData,
  type HouseholdBusyAction,
  type HouseholdData,
} from '@/lib/householdClient';

/**
 * /settings/household — the caller's household: who is in it, the invite
 * link (created here, shown once, never stored), and leaving. Every request
 * goes out with the session's access token or not at all
 * (src/lib/householdClient.ts).
 */
export default function HouseholdPage() {
  const router = useRouter();
  const mountedRef = useRef(false);
  const [sessionDelayed, setSessionDelayed] = useState(false);
  const [data, setData] = useState<HouseholdData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The action in flight. Every button is disabled while one runs; only the
  // running action's button shows its progress label.
  const [busy, setBusy] = useState<HouseholdBusyAction>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (given?: SessionReadResult) => {
    const read = given ?? (await readSession(undefined, 'household-mount'));
    const outcome = await householdCall(read, browserHouseholdHttp, '/api/household', 'GET');
    if (!mountedRef.current) return;
    const parsed = isOk(outcome) ? readHouseholdData(outcome.body) : null;
    if (parsed) {
      setData(parsed);
      setLoadError(null);
    } else {
      setLoadError(householdMessage(outcome));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const read = await retryUntilAnswered(
        (timeoutMs, attempt) => readSession(timeoutMs, "household-mount", attempt),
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
      await load(read);
    })();
    return () => {
      cancelled = true;
    };
  }, [router, load]);

  const handleCreateInvite = async () => {
    setBusy('create');
    setError(null);
    setNotice(null);
    setCopied(false);
    try {
      const read = await readSession(undefined, 'household-mount');
      const outcome = await householdCall(read, browserHouseholdHttp, '/api/household/invite', 'POST', {
        email,
      });
      if (!mountedRef.current) return;
      if (isOk(outcome) && typeof outcome.body.token === 'string') {
        setCreatedLink(buildInviteLink(window.location.origin, outcome.body.token));
        setEmail('');
        await load();
      } else {
        setError(householdMessage(outcome));
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleCancelInvite = async () => {
    setBusy('cancel');
    setError(null);
    setNotice(null);
    try {
      const read = await readSession(undefined, 'household-mount');
      const outcome = await householdCall(read, browserHouseholdHttp, '/api/household/invite', 'DELETE');
      if (!mountedRef.current) return;
      if (isOk(outcome)) {
        setCreatedLink(null);
        setNotice(HOUSEHOLD_UI.cancelled);
        await load();
      } else {
        setError(householdMessage(outcome));
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleLeave = async () => {
    setBusy('leave');
    setError(null);
    setNotice(null);
    try {
      const read = await readSession(undefined, 'household-mount');
      const outcome = await householdCall(read, browserHouseholdHttp, '/api/household/leave', 'POST');
      if (!mountedRef.current) return;
      setConfirmLeave(false);
      if (isOk(outcome)) {
        setCreatedLink(null);
        setNotice(HOUSEHOLD_UI.leftHousehold);
        await load();
      } else {
        setError(householdMessage(outcome));
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleCopy = async () => {
    if (!createdLink) return;
    try {
      await navigator.clipboard.writeText(createdLink);
      if (mountedRef.current) setCopied(true);
    } catch {
      // The link stays on screen to copy by hand.
    }
  };

  // Reloads rather than reading again: a client whose auth read has hung stays
  // hung until the page recreates it.
  if (sessionDelayed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white px-6 font-ui">
        <div className="max-w-sm w-full text-center">
          <p className="text-[15px] text-ui-muted mb-6">{HOUSEHOLD_UI.sessionUnconfirmed}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full min-h-[44px] bg-ui-ink text-white rounded-ui-lg text-[15px]"
          >
            {HOUSEHOLD_UI.reload}
          </button>
        </div>
      </div>
    );
  }

  const others = data ? data.members.filter((m) => !m.self) : [];
  const isOwner = data?.role === 'owner';
  const full = data ? data.members.length >= data.maxMembers : false;

  return (
    <div className="min-h-screen bg-white font-ui text-ui-ink">
      <div className="max-w-2xl mx-auto px-[22px] pt-6 pb-8">
        <div className="flex items-center gap-1 -ml-3">
          <button
            onClick={() => router.replace('/dashboard')}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Back"
          >
            <svg className="w-5 h-5 text-ui-ink" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="font-display text-[30px] text-ui-ink">{HOUSEHOLD_UI.title}</h1>
        </div>

        {notice && (
          <div className="mt-4 px-4 py-3 rounded-ui-lg bg-ui-surface text-[14px] text-ui-ink">
            {notice}
          </div>
        )}
        {error && (
          <div className="mt-4 px-4 py-3 rounded-ui-lg bg-ui-dangerSoft flex items-start gap-2 text-[14px] text-ui-ink">
            <span aria-hidden="true" className="mt-[6px] h-2 w-2 shrink-0 rounded-full bg-ui-danger" />
            <span>{error}</span>
          </div>
        )}

        {householdLoadView(data, loadError) === 'loading' && (
          <p role="status" className="mt-5 text-[15px] text-ui-muted">
            {HOUSEHOLD_UI.loading}
          </p>
        )}

        {loadError && !data && (
          <div className="mt-5 rounded-ui-lg border border-ui-line p-4">
            <p className="text-[15px] text-ui-ink mb-4">{loadError}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[44px] bg-ui-ink text-white rounded-ui-lg text-[15px]"
            >
              {HOUSEHOLD_UI.reload}
            </button>
          </div>
        )}

        {data && (
          <>
            <div className="mt-5 rounded-ui-lg border border-ui-line p-4">
              {data.members.map((member, i) => {
                const parts = memberLineParts(member);
                return (
                  <div key={memberKey(data.members, i)} className="py-2">
                    {parts.name !== null && <p className="text-[15px] text-ui-ink">{parts.name}</p>}
                    <p className="text-[13px] text-ui-muted">{parts.role}</p>
                  </div>
                );
              })}
              {others.length === 0 && (
                <p className="text-[13px] mt-2 text-ui-muted">
                  {HOUSEHOLD_UI.alone}
                </p>
              )}
              <p className="text-[13px] mt-3 text-ui-muted">
                {HOUSEHOLD_UI.explainer}
              </p>
            </div>

            {!isOwner && (
              <p className="mt-4 text-[13px] text-ui-muted">
                {HOUSEHOLD_UI.memberCannotInvite}
              </p>
            )}

            {isOwner && full && (
              <p className="mt-4 text-[13px] text-ui-muted">
                {HOUSEHOLD_UI.full}
              </p>
            )}

            {isOwner && !full && (
              <div className="mt-4 rounded-ui-lg border border-ui-line p-4">
                {createdLink && (
                  <div className="mb-5">
                    <p className="text-[15px] text-ui-ink mb-2">{HOUSEHOLD_UI.linkCreated}</p>
                    <p className="text-[13px] break-all px-3 py-2 rounded-ui-sm bg-ui-surface text-ui-ink mb-2">
                      {createdLink}
                    </p>
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="w-full min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white"
                    >
                      {copied ? HOUSEHOLD_UI.copied : HOUSEHOLD_UI.copyLink}
                    </button>
                    <p className="text-[13px] mt-2 text-ui-muted">
                      {HOUSEHOLD_UI.linkNote}
                    </p>
                    <p className="text-[13px] mt-1 text-ui-muted">
                      {HOUSEHOLD_UI.linkSignInNote}
                    </p>
                  </div>
                )}

                {data.invite && (
                  <div className="mb-5">
                    <p className="text-[15px] text-ui-ink break-all">
                      {HOUSEHOLD_UI.pendingPrefix} {data.invite.email}
                    </p>
                    <p className="text-[13px] mt-0.5 text-ui-muted">
                      {HOUSEHOLD_UI.expiresPrefix} {new Date(data.invite.expiresAt).toLocaleString()}
                    </p>
                    <button
                      type="button"
                      onClick={handleCancelInvite}
                      disabled={busy !== null}
                      className="mt-3 w-full min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink disabled:opacity-40"
                    >
                      {cancelButtonLabel(busy)}
                    </button>
                  </div>
                )}

                <label
                  className="block text-[13px] text-ui-muted mb-1.5"
                  htmlFor="household-invite-email"
                >
                  {HOUSEHOLD_UI.emailLabel}
                </label>
                <input
                  id="household-invite-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="off"
                  className="w-full min-h-[44px] px-3 rounded-ui-sm border border-ui-line bg-white text-[15px] text-ui-ink outline-none focus:border-ui-ink"
                />
                <button
                  type="button"
                  onClick={handleCreateInvite}
                  disabled={busy !== null || email.trim() === ''}
                  className="mt-3 w-full min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
                >
                  {createButtonLabel(busy, data.invite !== null)}
                </button>
                <p className="text-[13px] mt-2 text-ui-muted">
                  {HOUSEHOLD_UI.formNote}
                </p>
                {data.invite && (
                  <p className="text-[13px] mt-1 text-ui-muted">
                    {HOUSEHOLD_UI.newLinkNote}
                  </p>
                )}
              </div>
            )}

            {others.length > 0 && <SharingSettings refreshKey={others.length} />}

            {others.length > 0 && (
              <div className="mt-6">
                {!confirmLeave ? (
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(true)}
                    className="w-full min-h-[44px] rounded-ui-lg border border-ui-line text-[15px] text-ui-ink"
                  >
                    {HOUSEHOLD_UI.leaveButton}
                  </button>
                ) : (
                  <div className="rounded-ui-lg border border-ui-line p-4">
                    <h2 className="font-display text-[20px] text-ui-ink mb-2">{HOUSEHOLD_UI.leaveTitle}</h2>
                    <p className="text-[14px] text-ui-muted">
                      {HOUSEHOLD_UI.leaveBody}
                      {isOwner ? ` ${HOUSEHOLD_UI.leaveManagerNote}` : ''}
                    </p>
                    <div className="flex gap-3 mt-4">
                      <button
                        type="button"
                        onClick={() => setConfirmLeave(false)}
                        className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-surface text-[15px] text-ui-ink"
                      >
                        {HOUSEHOLD_UI.leaveStay}
                      </button>
                      <button
                        type="button"
                        onClick={handleLeave}
                        disabled={busy !== null}
                        className="flex-1 min-h-[44px] rounded-ui-lg bg-ui-ink text-[15px] text-white disabled:opacity-40"
                      >
                        {leaveConfirmLabel(busy)}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <BottomNav />
    </div>
  );
}
