'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';

// Every style here is a Tailwind class or an inline style. Do not style a
// next/link through <style jsx>: its rules match only the elements written in
// this file, and the <a> a Link renders is not one of them, so the rules
// silently do nothing.

// The example the page works through, in whole dollars. Every amount that
// depends on the chosen floor is worked out from these.
const CHECKING = 3480;
const RENT = 1450;
const ELECTRICITY = 120;
const PHONE_AND_INTERNET = 125;
const BILLS = ELECTRICITY + PHONE_AND_INTERNET;
const ESSENTIAL = 260;
const OTHER = 160;
const USUAL_SPENDING = ESSENTIAL + OTHER;
const FLOORS = [500, 750, 1000];

const usd = (n: number) => '$' + n.toLocaleString('en-US');
const exact = (n: number) => usd(n) + '.00';

const SECTIONS = [
  { id: 'left', label: 'What’s left' },
  { id: 'app', label: 'The app' },
  { id: 'ask', label: 'Ask it' },
  { id: 'cant', label: 'What it can’t do' },
];

const CANT = [
  {
    title: 'Move your money',
    text: 'It reads your accounts. It has no way to make a transfer or a payment.',
  },
  {
    title: 'See your bank password',
    text: 'You sign in through Plaid, the service that connects your bank. The key it gives us is encrypted.',
  },
  {
    title: 'Stop you from leaving',
    text: 'Disconnect a bank or delete your account whenever you like.',
  },
];

const FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ui-ink';
const SIDE = 'px-[clamp(22px,4vw,56px)]';
const STATEMENT =
  'text-[clamp(32px,4.6vw,68px)] font-bold leading-[1.04] tracking-[-0.045em]';
const SCREEN =
  'box-border min-w-0 max-w-[390px] flex-[1_1_320px] rounded-ui-lg bg-white px-5 pb-6 pt-5';
const BLOCK = 'rounded-ui-lg border border-ui-line px-4';

function EarlyAccessLink({ compact = false }: { compact?: boolean }) {
  const size = compact ? 'min-h-[44px] px-[18px] text-[15px]' : 'min-h-[54px] px-[26px]';
  return (
    <Link
      href="/waitlist"
      className={`inline-flex items-center rounded-ui-lg bg-ui-ink font-medium text-white no-underline ${size} ${FOCUS}`}
    >
      Get early access
    </Link>
  );
}

function BillRow({ name, date, amount }: { name: string; date: string; amount: string }) {
  return (
    <div className="mt-3 flex justify-between gap-3">
      <span>
        {name}
        <br />
        <span className="text-[13px] text-ui-muted">{date}</span>
      </span>
      <span className="ui-amount flex-none">{amount}</span>
    </div>
  );
}

function PlanRow({ label, amount }: { label: string; amount: string }) {
  return (
    <div className="mt-2 flex justify-between gap-3">
      <span>{label}</span>
      <span className="ui-amount">{amount}</span>
    </div>
  );
}

export default function LandingPage() {
  const [floor, setFloor] = useState(750);
  const [question, setQuestion] = useState(2);
  const [current, setCurrent] = useState('left');

  // The menu marks the section being read.
  useEffect(() => {
    const track = () => {
      let at = 'left';
      SECTIONS.forEach(({ id }) => {
        const el = document.getElementById(id);
        if (id !== 'left' && el && el.getBoundingClientRect().top < window.innerHeight * 0.4) at = id;
      });
      setCurrent(at);
    };
    track();
    window.addEventListener('scroll', track, { passive: true });
    return () => window.removeEventListener('scroll', track);
  }, []);

  const free = CHECKING - RENT - BILLS - USUAL_SPENDING - floor;

  const parts = [
    { label: 'Rent', amount: RENT, look: 'bg-black text-white' },
    { label: 'Bills', amount: BILLS, look: 'bg-[#3A3A3F] text-white' },
    { label: 'Usual spending', amount: USUAL_SPENDING, look: 'bg-[#6A6A71] text-white' },
    { label: 'Stays in checking', amount: floor, look: 'bg-[#DADADE] text-black' },
    { label: 'Free to spend', amount: free, look: 'bg-ui-accent text-white' },
  ];

  const questions = [
    {
      ask: 'how much can I spend right now?',
      answer: `About ${usd(free)} until September 11. That’s an estimate, after setting aside what you’re likely to need until then.`,
    },
    {
      ask: 'what do I spend in a month?',
      answer: 'About $2,960 a month on average, over the last three full months.',
    },
    {
      ask: 'can I afford cabo in march?',
      answer: `I can’t tell yet. I can see about ${usd(free)} left until September 11, but not what March looks like. What would the trip cost?`,
    },
    {
      ask: 'how much are my recurring charges?',
      answer: 'You have 4, about $1,720 a month in total. The next one is expected September 1.',
    },
  ];

  return (
    <div className="overflow-x-clip bg-white text-[18px] leading-[1.5] tracking-normal text-ui-ink">
      {/* In the page rather than in globals.css, so it goes when the page does. */}
      <style>{'@media (prefers-reduced-motion: no-preference){html{scroll-behavior:smooth}}'}</style>

      <header
        className={`sticky top-0 z-[5] flex flex-wrap items-center justify-between gap-x-6 bg-white py-[10px] ${SIDE}`}
      >
        <a
          href="#top"
          className={`flex min-h-[48px] items-center text-[20px] font-medium tracking-[0.22em] no-underline hover:text-ui-muted ${FOCUS}`}
        >
          NOOR
        </a>
        <nav
          aria-label="Sections"
          className="flex items-center justify-center gap-x-8 whitespace-nowrap max-[860px]:order-3 max-[860px]:flex-[1_0_100%] max-[860px]:flex-wrap max-[860px]:justify-between max-[860px]:gap-x-3"
        >
          {SECTIONS.map((s) => {
            const on = s.id === current;
            return (
              <a
                key={s.id}
                href={`#${s.id}`}
                aria-current={on ? 'true' : 'false'}
                className={`flex min-h-[48px] items-center text-[15px] no-underline hover:text-ui-muted ${
                  on ? 'font-semibold text-ui-ink' : 'font-normal text-ui-muted'
                } ${FOCUS}`}
              >
                {s.label}
              </a>
            );
          })}
        </nav>
        <EarlyAccessLink compact />
      </header>

      <main id="top">
        <section id="left" className="scroll-mt-20 max-[860px]:scroll-mt-[124px]">
          <h1
            className={`pt-[clamp(20px,2.4vw,36px)] text-[clamp(64px,10.1vw,164px)] font-bold leading-[0.92] tracking-[-0.055em] [text-wrap:balance] ${SIDE}`}
          >
            Money, made easy.
          </h1>
          <div
            className={`flex flex-wrap items-end justify-between gap-x-16 gap-y-6 pb-[clamp(32px,3.4vw,48px)] pt-[clamp(28px,3vw,44px)] ${SIDE}`}
          >
            <p className="flex-[0_1_580px] text-[clamp(22px,2.1vw,30px)] font-medium leading-[1.28] tracking-[-0.015em]">
              You got paid on Friday. Noor takes out rent, bills and what you usually spend, and
              shows an estimate of what’s left.
            </p>
            <div>
              <EarlyAccessLink />
              <p className="mt-[10px] text-[14px] text-ui-muted">
                Not open yet. We’ll email you when it is.
              </p>
            </div>
          </div>

          <div
            role="group"
            aria-label={`Example: ${usd(CHECKING)} in checking, divided up`}
            className="flex h-[clamp(230px,21vw,300px)] max-[860px]:h-[560px] max-[860px]:flex-col"
          >
            {parts.map((p) => (
              <div
                key={p.label}
                style={{ flexGrow: p.amount }}
                className={`box-border flex min-w-0 shrink basis-0 flex-col justify-between gap-2 px-4 pb-[14px] pt-[18px] leading-[1.2] transition-[flex-grow] duration-[450ms] ease-[cubic-bezier(.2,.7,.2,1)] motion-reduce:transition-none max-[860px]:min-h-[28px] max-[860px]:flex-row max-[860px]:items-start max-[860px]:px-[22px] max-[860px]:py-2 ${p.look}`}
              >
                <span className="text-[16px]">{p.label}</span>
                <span className="ui-amount text-[clamp(24px,2.5vw,38px)] font-semibold tracking-[-0.03em] max-[860px]:text-[19px]">
                  {usd(p.amount)}
                </span>
              </div>
            ))}
          </div>

          <div
            className={`flex flex-wrap items-center justify-between gap-x-8 gap-y-1 pt-[14px] text-[16px] ${SIDE}`}
          >
            <span>
              {usd(CHECKING)} in checking on August 29, to last until September&nbsp;11. Example
              figures.
            </span>
            <span className="flex flex-wrap items-center gap-x-[18px]">
              <span>Keep at least</span>
              <span role="group" aria-label="Amount to keep in checking" className="flex gap-[18px]">
                {FLOORS.map((n) => {
                  const on = n === floor;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setFloor(n)}
                      aria-pressed={on}
                      className={`min-h-[44px] min-w-[44px] underline decoration-2 underline-offset-[6px] ${
                        on
                          ? 'font-semibold text-ui-ink decoration-ui-ink'
                          : 'font-normal text-ui-muted decoration-transparent'
                      } ${FOCUS}`}
                    >
                      {usd(n)}
                    </button>
                  );
                })}
              </span>
            </span>
          </div>
        </section>

        <section
          id="app"
          className={`mt-[clamp(88px,10vw,150px)] scroll-mt-16 bg-ui-surface pb-[clamp(64px,7vw,104px)] pt-[clamp(56px,6vw,88px)] ${SIDE}`}
        >
          <div className="flex flex-wrap items-start gap-x-[clamp(32px,4vw,64px)] gap-y-11">
            <div className="min-w-0 flex-[1_1_300px]">
              <h2 className="text-[clamp(38px,4.4vw,64px)] font-bold leading-none tracking-[-0.045em]">
                There isn’t much to learn.
              </h2>
              <p className="mt-[22px] max-w-[27ch]">
                Most days the dashboard is the only screen you need. Plan shows how it got to that
                number.
              </p>
              <p className="mt-[14px] text-[14px] text-ui-muted">Example screens and figures.</p>
            </div>

            <div className={SCREEN}>
              <div className="text-[15px] font-medium tracking-[0.2em]">NOOR</div>
              <p className="mb-2 mt-[22px] text-[13px] text-ui-muted">Updated Aug 29</p>
              <div className="flex gap-3 rounded-ui-lg bg-[#EDF4F0] px-4 py-[14px]">
                <span
                  aria-hidden="true"
                  className="mt-[11px] h-2 w-2 flex-none rounded-full bg-ui-accent"
                />
                <span className="font-display text-[24px] leading-[1.25]">
                  {exact(free)} free to spend until Sep&nbsp;11
                </span>
              </div>
              <div className={`mt-4 py-[14px] text-[15px] ${BLOCK}`}>
                <div className="font-display text-[20px]">Coming up</div>
                <BillRow name="Rent" date="Sep 1" amount={`${exact(RENT)} a month`} />
                <BillRow name="Electricity" date="Sep 3" amount={`${exact(ELECTRICITY)} a month`} />
                <BillRow
                  name="Phone and internet"
                  date="Sep 4"
                  amount={`${exact(PHONE_AND_INTERNET)} a month`}
                />
              </div>
              <div className={`mt-4 py-[14px] ${BLOCK}`}>
                <div className="font-display text-[20px]">Net worth</div>
                <div className="font-display text-[30px] leading-[1.2]">$5,880.00</div>
              </div>
            </div>

            <div className={`mt-[88px] text-[15px] max-[860px]:mt-0 ${SCREEN}`}>
              <div className="font-display text-[30px] leading-[1.2]">Plan</div>
              <p className="mb-[10px] mt-[14px] font-display text-[20px]">Until Sep 11</p>
              <div className={`py-3 ${BLOCK}`}>
                <span className="text-[13px] text-ui-muted">Going out</span>
                <PlanRow label="Upcoming recurring bills" amount={exact(RENT + BILLS)} />
                <PlanRow
                  label="Essential spending, including a share of taxes and insurance"
                  amount={exact(ESSENTIAL)}
                />
                <PlanRow label="Your usual other spending" amount={exact(OTHER)} />
                <PlanRow label="Safety floor" amount={exact(floor)} />
              </div>
              <div className={`mt-3 py-3 ${BLOCK}`}>
                <span className="text-[13px] text-ui-muted">Left over</span>
                <div className="mt-2 flex justify-between gap-3">
                  <span>Free to spend</span>
                  <span className="ui-amount font-semibold text-ui-accent">{exact(free)}</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="ask" className={`scroll-mt-16 py-[clamp(80px,9vw,136px)] ${SIDE}`}>
          <div role="group" aria-label="Questions to try" className="flex flex-wrap gap-[10px]">
            {questions.map((q, i) => {
              const on = i === question;
              return (
                <button
                  key={q.ask}
                  type="button"
                  onClick={() => setQuestion(i)}
                  aria-pressed={on}
                  className={`min-h-[52px] rounded-ui-lg border px-5 py-[10px] text-left text-[clamp(18px,1.7vw,24px)] tracking-[-0.01em] ${
                    on
                      ? 'border-ui-ink bg-ui-ink text-white'
                      : 'border-ui-chart3 bg-white text-ui-ink'
                  } ${FOCUS}`}
                >
                  {q.ask}
                </button>
              );
            })}
          </div>
          <p
            aria-live="polite"
            className="mt-[clamp(28px,3vw,44px)] min-h-[3.9em] max-w-[24em] text-[clamp(27px,3.7vw,54px)] font-medium leading-[1.2] tracking-[-0.03em] [text-wrap:pretty]"
          >
            {questions[question].answer}
          </p>
          <p className="mt-7 max-w-[46ch] text-[16px] text-ui-muted">
            Example answers. Noor AI works from your connected accounts and can get things wrong, so
            check anything important.
          </p>
        </section>

        <section
          id="cant"
          className={`scroll-mt-16 bg-black py-[clamp(64px,7vw,104px)] text-white ${SIDE}`}
        >
          <h2 className="mb-[clamp(28px,3vw,44px)] text-[20px] font-medium">What Noor can’t do</h2>
          {CANT.map((c) => (
            <div
              key={c.title}
              className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] items-baseline gap-x-12 py-4 max-[860px]:block"
            >
              <strong className={STATEMENT}>{c.title}</strong>
              <p className="mt-2 text-ui-inverseMuted">{c.text}</p>
            </div>
          ))}
        </section>

        <section
          className={`flex flex-wrap items-end justify-between gap-x-16 gap-y-9 py-[clamp(72px,8vw,120px)] ${SIDE}`}
        >
          <p className={STATEMENT}>Noor isn’t open yet.</p>
          <EarlyAccessLink />
        </section>
      </main>

      <footer
        className={`flex flex-wrap items-center justify-between gap-x-8 gap-y-1 border-t border-ui-line pb-8 pt-4 text-[14px] text-ui-muted ${SIDE}`}
      >
        <span>© 2026 Rindaman Inc. Made in Seoul and Berkeley.</span>
        <span className="flex gap-6 text-ui-ink">
          <Link href="/privacy?back=/landing" className={`flex min-h-[44px] items-center underline hover:text-ui-muted ${FOCUS}`}>
            Privacy
          </Link>
          <Link href="/terms?back=/landing" className={`flex min-h-[44px] items-center underline hover:text-ui-muted ${FOCUS}`}>
            Terms
          </Link>
        </span>
      </footer>
    </div>
  );
}
