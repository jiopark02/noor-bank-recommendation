'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { validateEmail } from '@/lib/validation';

const FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ui-ink';
const SIDE = 'px-[clamp(22px,5vw,72px)]';
const CHOICE =
  'box-border min-h-[52px] items-center justify-center rounded-ui-lg border font-medium no-underline';
const SECONDARY = 'border-ui-chart3 bg-white text-ui-ink hover:text-ui-muted';

type Status = 'idle' | 'loading' | 'success' | 'error' | 'duplicate';

// The form that held the focus is gone once the address is saved, so the
// focus goes to the message that replaces it. As a ref made outside the
// component it stays the same function, so it runs when the message appears
// and not again on a later render.
const focusOnMount = (el: HTMLElement | null) => {
  el?.focus();
};

export default function WaitlistPage() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const validation = validateEmail(email);
    if (!validation.isValid) {
      setStatus('error');
      setErrorMessage(validation.error ?? 'Please enter a valid email address');
      return;
    }

    setStatus('loading');
    setErrorMessage('');

    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });

      if (res.ok) {
        setStatus('success');
        return;
      }

      if (res.status === 409) {
        setStatus('duplicate');
        setErrorMessage("You're already on the list!");
        return;
      }

      const data = await res.json().catch(() => ({}));
      setStatus('error');
      setErrorMessage(data.message || 'Something went wrong. Please try again.');
    } catch {
      setStatus('error');
      setErrorMessage('Network error. Please check your connection and try again.');
    }
  };

  const isLoading = status === 'loading';
  const hasError = status === 'error' || status === 'duplicate';

  return (
    <div className="flex min-h-screen flex-col bg-white text-[17px] leading-[1.5] tracking-normal text-ui-ink">
      <header className={`py-5 ${SIDE}`}>
        <Link
          href="/landing"
          className={`inline-flex min-h-[44px] items-center text-[20px] font-medium tracking-[0.22em] no-underline hover:text-ui-muted ${FOCUS}`}
        >
          NOOR
        </Link>
      </header>

      <main
        className={`flex flex-1 flex-wrap items-end gap-x-[72px] gap-y-10 pb-[clamp(40px,6vw,80px)] pt-[clamp(32px,6vw,88px)] ${SIDE}`}
      >
        <h1 className="flex-[1_1_520px] text-[clamp(46px,7vw,100px)] font-bold leading-[0.95] tracking-[-0.05em] [text-wrap:balance]">
          Money, finally on your side.
        </h1>

        <div className="flex-[0_1_460px]">
          <p className="mb-[10px] text-[21px] font-medium leading-[1.35]">
            Not open yet. Join the waitlist.
          </p>
          <p className="mb-7 text-ui-muted">
            Noor is for the rest of us, the ones who don’t know where to start. It shows an estimate
            of what’s left after your bills and usual spending.
          </p>

          {status === 'success' ? (
            <div
              ref={focusOnMount}
              tabIndex={-1}
              role="status"
              className={`border-t border-ui-ink pt-5 ${FOCUS}`}
            >
              <p className="text-[28px] font-bold leading-[1.2] tracking-[-0.02em]">
                You’re on the list.
              </p>
              <p className="mb-[18px] mt-2 text-ui-muted">We’ll email you when Noor opens.</p>
              <Link href="/demo" className={`inline-flex px-[26px] ${CHOICE} ${SECONDARY} ${FOCUS}`}>
                Try demo
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate>
              <label htmlFor="email" className="mb-2 block text-[15px] font-medium">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (hasError) { setStatus('idle'); setErrorMessage(''); }
                }}
                placeholder="you@email.com"
                disabled={isLoading}
                aria-invalid={status === 'error'}
                aria-describedby={hasError && errorMessage ? 'email-message' : undefined}
                className={`box-border min-h-[52px] w-full rounded-ui-sm border border-ui-chart2 bg-white px-4 disabled:opacity-60 ${FOCUS}`}
              />
              {hasError && errorMessage && (
                <p id="email-message" role="alert" className="mt-2 text-[15px]">
                  {errorMessage}
                </p>
              )}
              <div className="mt-[14px] flex flex-wrap gap-[10px]">
                <button
                  type="submit"
                  disabled={isLoading}
                  className={`flex flex-[1_1_160px] border-ui-ink bg-ui-ink text-white disabled:opacity-60 ${CHOICE} ${FOCUS}`}
                >
                  {isLoading ? 'Joining…' : 'Join waitlist'}
                </button>
                <Link href="/demo" className={`flex flex-[1_1_160px] ${CHOICE} ${SECONDARY} ${FOCUS}`}>
                  Try demo
                </Link>
              </div>
            </form>
          )}

          <p className="mt-5 text-[15px]">
            <Link
              href="/landing"
              className={`inline-flex min-h-[44px] items-center underline hover:text-ui-muted ${FOCUS}`}
            >
              How Noor works
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
